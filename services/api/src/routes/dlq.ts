import type { FastifyInstance } from 'fastify';
import { pool } from '../db/postgres.js';
import { webhookRetryQueue } from '../workers/webhookRetryWorker.js';

export async function dlqRoutes(app: FastifyInstance) {
  app.get('/v1/admin/deliveries', async (_request, reply) => {
    const res = await pool.query(
      `SELECT id, event_id, payment_intent_id, merchant_id, webhook_url, status, attempt_count, last_http_status, last_error, delivered_at, updated_at
       FROM webhook_deliveries
       ORDER BY created_at DESC
       LIMIT 50`
    );
    return reply.send({ deliveries: res.rows });
  });

  app.post('/v1/admin/dlq/:eventId/replay', async (request, reply) => {
    const { eventId } = request.params as { eventId: string };

    const res = await pool.query(
      `SELECT wd.event_id, wd.payment_intent_id, wd.merchant_id, wd.payload, m.webhook_url, m.webhook_secret
       FROM webhook_deliveries wd
       JOIN merchants m ON m.id = wd.merchant_id
       WHERE wd.event_id = $1`,
      [eventId]
    );

    if (res.rows.length === 0) {
      return reply.status(404).send({ error: 'DELIVERY_NOT_FOUND' });
    }

    const row = res.rows[0];
    await pool.query(
      `UPDATE webhook_deliveries SET status = 'RETRYING', last_error = NULL, updated_at = NOW() WHERE event_id = $1`,
      [eventId]
    );

    await webhookRetryQueue.add(
      'deliver-webhook',
      {
        event_id: row.event_id,
        payment_intent_id: row.payment_intent_id,
        merchant_id: row.merchant_id,
        webhook_url: row.webhook_url,
        webhook_secret: row.webhook_secret,
        payload: row.payload,
      },
      {
        jobId: `replay-${eventId}-${Date.now()}`,
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
      }
    );

    return reply.status(202).send({ status: 'REPLAY_QUEUED', event_id: eventId });
  });
}
