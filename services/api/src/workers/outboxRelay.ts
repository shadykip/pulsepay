import { Kafka, Partitioners } from 'kafkajs';
import { config } from '../config.js';
import { withTransaction } from '../db/postgres.js';

const kafka = new Kafka({
  clientId: 'pulsepay-outbox-relay',
  brokers: config.kafkaBrokers,
});

const producer = kafka.producer({
  createPartitioner: Partitioners.DefaultPartitioner,
  idempotent: true, // Prevents duplicate messages on network retry
});

let isRunning = false;
let timer: NodeJS.Timeout | null = null;

export async function flushOutboxBatch(batchSize = 50): Promise<number> {
  return withTransaction(async (client) => {
    const res = await client.query(
      `SELECT id, aggregate_id, partition_key, topic, payload
       FROM outbox_events
       WHERE status = 'PENDING'
       ORDER BY created_at ASC
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [batchSize]
    );

    if (res.rows.length === 0) {
      return 0;
    }

    // Group messages by topic for batched Kafka producer sends
    const byTopic = new Map<string, Array<{ key: string; value: string; headers: Record<string, string> }>>();

    for (const row of res.rows) {
      const messages = byTopic.get(row.topic) || [];
      messages.push({
        key: row.partition_key, // Routes all events for a merchant to the same Kafka partition
        value: JSON.stringify(row.payload),
        headers: {
          'x-outbox-id': row.id,
          'x-aggregate-id': row.aggregate_id,
        },
      });
      byTopic.set(row.topic, messages);
    }

    for (const [topic, messages] of byTopic.entries()) {
      await producer.send({
        topic,
        acks: -1,
        messages,
      });
    }

    const ids = res.rows.map((r) => r.id);
    await client.query(
      `UPDATE outbox_events
       SET status = 'PUBLISHED', published_at = NOW()
       WHERE id = ANY($1::uuid[])`,
      [ids]
    );

    return res.rows.length;
  });
}

export async function startOutboxRelay(pollIntervalMs = 500): Promise<void> {
  await producer.connect();
  isRunning = true;
  console.log('[OutboxRelay] Connected to Kafka and polling outbox_events...');

  const poll = async () => {
    if (!isRunning) return;
    try {
      let processed = 0;
      do {
        processed = await flushOutboxBatch(50);
        if (processed > 0) {
          console.log(`[OutboxRelay] Published ${processed} event(s) to Kafka`);
        }
      } while (processed === 50 && isRunning); // Drain backlog immediately if full batch
    } catch (err) {
      console.error('[OutboxRelay] Batch error:', err);
    } finally {
      if (isRunning) {
        timer = setTimeout(poll, pollIntervalMs);
      }
    }
  };

  poll();
}

export async function stopOutboxRelay(): Promise<void> {
  isRunning = false;
  if (timer) clearTimeout(timer);
  await producer.disconnect();
}
