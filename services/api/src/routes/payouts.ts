import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PayoutService, type DarajaB2cResultBody } from '../services/payoutService.js';
import { pool } from '../db/postgres.js';

const InitiateB2cSchema = z.object({
  merchant_id: z.string().uuid(),
  external_reference: z.string().min(3).max(128),
  amount_minor: z.number().int().positive(),
  phone_number: z.string().min(9).max(15),
  command_id: z
    .enum(['BusinessPayment', 'SalaryPayment', 'PromotionPayment'])
    .default('BusinessPayment'),
  remarks: z.string().min(1).max(100).optional(),
});

export async function payoutRoutes(app: FastifyInstance) {
  const payoutService = new PayoutService();

  app.post('/v1/payouts/mpesa/b2c', async (request, reply) => {
    const idempotencyKey = request.headers['idempotency-key'];
    if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.trim().length < 4) {
      return reply.status(400).send({
        error: 'MISSING_IDEMPOTENCY_KEY',
        message: 'Header "Idempotency-Key" (min 4 chars) is required for payout mutations.',
      });
    }

    const parsed = InitiateB2cSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'VALIDATION_ERROR',
        details: parsed.error.flatten(),
      });
    }

    try {
      const result = await payoutService.initiateB2cPayout({
        merchantId: parsed.data.merchant_id,
        idempotencyKey: idempotencyKey.trim(),
        externalReference: parsed.data.external_reference,
        amountMinor: parsed.data.amount_minor,
        phoneNumber: parsed.data.phone_number,
        commandId: parsed.data.command_id,
        remarks: parsed.data.remarks,
      });

      if (result.replayed) {
        reply.header('X-Idempotent-Replay', 'true');
      }

      return reply.status(result.statusCode).send(result.body);
    } catch (err: any) {
      request.log.error(err, 'Failed to initiate M-Pesa B2C payout');
      return reply.status(502).send({
        error: 'B2C_INITIATION_FAILED',
        message: err?.message ?? 'Safaricom Daraja B2C request failed',
      });
    }
  });

  app.post('/v1/providers/mpesa/b2c/result', async (request, reply) => {
    const body = request.body as DarajaB2cResultBody;
    if (!body?.Result?.OriginatorConversationID && !body?.Result?.ConversationID) {
      return reply.status(400).send({ error: 'Invalid Daraja B2C Result payload' });
    }

    const outcome = await payoutService.processB2cResultCallback(body);
    request.log.info({ outcome }, 'Processed Daraja B2C result callback');
    return reply.status(200).send({ ResultCode: 0, ResultDesc: 'Accepted' });
  });

  app.post('/v1/providers/mpesa/b2c/timeout', async (request, reply) => {
    const body = request.body as {
      Result?: { OriginatorConversationID?: string; ConversationID?: string; ResultDesc?: string };
    };
    const origId = body?.Result?.OriginatorConversationID;
    const convId = body?.Result?.ConversationID;

    if (origId || convId) {
      const lookup = await pool.query(
        `SELECT id FROM payouts WHERE originator_conversation_id = $1 OR conversation_id = $2 LIMIT 1`,
        [origId ?? '', convId ?? '']
      );
      if (lookup.rows.length > 0) {
        await payoutService.reverseFailedPayout(
          lookup.rows[0].id,
          body?.Result?.ResultDesc ?? 'Daraja B2C Queue Timeout'
        );
      }
    }

    return reply.status(200).send({ ResultCode: 0, ResultDesc: 'Accepted' });
  });

  app.get('/v1/payouts/:payoutId', async (request, reply) => {
    const { payoutId } = request.params as { payoutId: string };
    const parsed = z.string().uuid().safeParse(payoutId);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid payoutId UUID' });
    }

    const res = await pool.query(`SELECT * FROM payouts WHERE id = $1`, [parsed.data]);
    if (res.rows.length === 0) {
      return reply.status(404).send({ error: 'PAYOUT_NOT_FOUND' });
    }

    const p = res.rows[0];
    return reply.send({
      ...p,
      amount_minor: Number(p.amount_minor),
    });
  });
}
