import crypto from 'crypto';
import { Worker, Queue, Job } from 'bullmq';
import { Kafka, Partitioners } from 'kafkajs';
import { config } from '../config.js';
import { pool } from '../db/postgres.js';
import { redis } from '../db/redis.js';

export interface RetryJobData {
  event_id: string;
  payment_intent_id: string;
  merchant_id: string;
  webhook_url: string;
  webhook_secret: string;
  payload: unknown;
}

const kafka = new Kafka({ clientId: 'pulsepay-dlq-producer', brokers: config.kafkaBrokers });
const dlqProducer = kafka.producer({ createPartitioner: Partitioners.DefaultPartitioner });

export const webhookRetryQueue = new Queue<RetryJobData>('webhook-retries', {
  connection: redis,
});

function signPayload(secret: string, timestampSec: number, rawBody: string): string {
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${timestampSec}.${rawBody}`)
    .digest('hex');
  return `t=${timestampSec},v1=${sig}`;
}

let worker: Worker<RetryJobData> | null = null;

export async function startWebhookRetryWorker(): Promise<void> {
  await dlqProducer.connect();

  worker = new Worker<RetryJobData>(
    'webhook-retries',
    async (job: Job<RetryJobData>) => {
      const { event_id, webhook_url, webhook_secret, payload } = job.data;
      const rawBody = typeof payload === 'string' ? payload : JSON.stringify(payload);
      const ts = Math.floor(Date.now() / 1000);
      const signature = signPayload(webhook_secret, ts, rawBody);

      const attemptNumber = job.attemptsMade + 2;

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);

      try {
        const res = await fetch(webhook_url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'PulsePay-Retry-Worker/1.0',
            'X-PulsePay-Event-Id': event_id,
            'X-PulsePay-Signature': signature,
            'X-PulsePay-Attempt': String(attemptNumber),
          },
          body: rawBody,
          signal: controller.signal,
        });

        if (!res.ok) {
          await pool.query(
            `UPDATE webhook_deliveries
             SET attempt_count = $2, last_http_status = $3, last_error = $4, updated_at = NOW()
             WHERE event_id = $1`,
            [event_id, attemptNumber, res.status, `HTTP ${res.status}`]
          );
          throw new Error(`Merchant endpoint returned HTTP ${res.status}`);
        }

        await pool.query(
          `UPDATE webhook_deliveries
           SET status = 'DELIVERED', attempt_count = $2, last_http_status = $3, last_error = NULL, delivered_at = NOW(), updated_at = NOW()
           WHERE event_id = $1`,
          [event_id, attemptNumber, res.status]
        );

        console.log(`[BullMQ] RECOVERED event=${event_id} on attempt=${attemptNumber}`);
      } catch (err: any) {
        await pool.query(
          `UPDATE webhook_deliveries
           SET attempt_count = $2, last_error = $3, updated_at = NOW()
           WHERE event_id = $1`,
          [event_id, attemptNumber, err?.message || 'Network error']
        );
        throw err;
      } finally {
        clearTimeout(timeout);
      }
    },
    {
      connection: redis,
      concurrency: 10,
    }
  );

  worker.on('failed', async (job, err) => {
    if (!job) return;
    const maxAttempts = job.opts.attempts ?? 4;
    if (job.attemptsMade >= maxAttempts) {
      const { event_id, merchant_id, payment_intent_id, webhook_url, payload } = job.data;
      console.error(`[BullMQ] EXHAUSTED retries for event=${event_id} -> routing to webhooks.dlq`);

      await pool.query(
        `UPDATE webhook_deliveries SET status = 'DLQ', last_error = $2, updated_at = NOW() WHERE event_id = $1`,
        [event_id, err.message]
      );

      await dlqProducer.send({
        topic: 'webhooks.dlq',
        acks: -1,
        messages: [
          {
            key: merchant_id,
            value: JSON.stringify({
              dlq_reason: err.message,
              failed_at: new Date().toISOString(),
              event_id,
              payment_intent_id,
              merchant_id,
              webhook_url,
              original_payload: payload,
            }),
          },
        ],
      });
    }
  });

  console.log('[BullMQ] Webhook retry worker listening on queue "webhook-retries"');
}

export async function stopWebhookRetryWorker(): Promise<void> {
  if (worker) await worker.close();
  await webhookRetryQueue.close();
  await dlqProducer.disconnect();
}
