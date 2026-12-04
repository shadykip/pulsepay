import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MpesaService, DarajaStkCallbackBody } from '../providers/mpesa/mpesaService.js';

const stkInitiateSchema = z.object({
  merchant_id: z.string().uuid(),
  external_reference: z.string().min(1).max(64),
  amount_minor: z.number().int().positive(),
  phone_number: z.string().min(9).max(15),
});

export async function mpesaRoutes(app: FastifyInstance) {
  const mpesaService = new MpesaService();

  app.post('/v1/payments/mpesa/stk', async (request, reply) => {
    const idempotencyKey = request.headers['idempotency-key'];
    if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim()) {
      return reply.status(400).send({ error: 'Missing required Idempotency-Key header' });
    }

    const parsed = stkInitiateSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid request body', details: parsed.error.flatten() });
    }

    try {
      const result = await mpesaService.initiateStkPayment({
        merchantId: parsed.data.merchant_id,
        idempotencyKey: idempotencyKey.trim(),
        externalReference: parsed.data.external_reference,
        amountMinor: parsed.data.amount_minor,
        phoneNumber: parsed.data.phone_number,
      });

      if (result.replayed) {
        reply.header('X-Idempotent-Replay', 'true');
      }
      return reply.status(result.statusCode).send(result.body);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'M-Pesa STK initiation failed';
      return reply.status(422).send({ error: message });
    }
  });

  // Asynchronous Safaricom Daraja STK Callback Webhook
  app.post('/v1/providers/mpesa/callback', async (request, reply) => {
    const body = request.body as DarajaStkCallbackBody;
    if (!body?.Body?.stkCallback?.CheckoutRequestID) {
      return reply.status(400).send({ ResultCode: 1, ResultDesc: 'Malformed Daraja callback' });
    }

    await mpesaService.processStkCallback(body);
    // Safaricom expects HTTP 200 with ResultCode: 0 to stop retrying
    return reply.status(200).send({ ResultCode: 0, ResultDesc: 'Accepted' });
  });
}
