import { type FastifyInstance } from "fastify";
import { z } from "zod";
import { processPaymentIntent } from "../services/paymentService.js";
import { pool } from "../db/postgres.js";

const createPaymentSchema = z.object({
  merchant_id: z.string().uuid(),
  external_reference: z.string().min(3).max(128),
  amount_minor: z.number().int().positive(),
  currency: z.string().length(3).toUpperCase().default("KES"),
});

export async function paymentRoutes(app: FastifyInstance) {
  app.post("/v1/payments", async (request, reply) => {
    const idempotencyKey = request.headers["idempotency-key"];
    if (
      !idempotencyKey ||
      typeof idempotencyKey !== "string" ||
      idempotencyKey.trim().length < 4
    ) {
      return reply.status(400).send({
        error: "MISSING_IDEMPOTENCY_KEY",
        message:
          'Header "Idempotency-Key" (min 4 chars) is required for all payment mutations.',
      });
    }

    const parsed = createPaymentSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: "VALIDATION_ERROR",
        details: parsed.error.flatten(),
      });
    }

    const result = await processPaymentIntent({
      merchantId: parsed.data.merchant_id,
      idempotencyKey: idempotencyKey.trim(),
      externalReference: parsed.data.external_reference,
      amountMinor: parsed.data.amount_minor,
      currency: parsed.data.currency,
    });

    if (result.idempotentReplay) {
      reply.header("X-Idempotent-Replay", "true");
    }

    return reply.status(result.statusCode).send(result.body);
  });

  // Read endpoint to inspect a merchant's derived ledger balance from immutable journal entries
  app.get("/v1/merchants/:merchantId/balance", async (request, reply) => {
    const { merchantId } = request.params as { merchantId: string };
    const res = await pool.query(
      `SELECT
         la.currency,
         COALESCE(SUM(CASE WHEN le.direction = 'CREDIT' THEN le.amount_minor ELSE -le.amount_minor END), 0) AS balance_minor
       FROM ledger_accounts la
       LEFT JOIN ledger_entries le ON le.account_id = la.id
       WHERE la.merchant_id = $1 AND la.account_type = 'MERCHANT_PAYABLE'
       GROUP BY la.currency`,
      [merchantId],
    );

    if (res.rows.length === 0) {
      return reply.status(404).send({ error: "MERCHANT_NOT_FOUND" });
    }

    return reply.send({
      merchant_id: merchantId,
      balances: res.rows.map((r) => ({
        currency: r.currency,
        balance_minor: Number(r.balance_minor),
      })),
    });
  });
}
