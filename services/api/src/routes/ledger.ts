import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool } from '../db/postgres.js';

const MerchantParamsSchema = z.object({
  merchantId: z.string().uuid(),
});

const StatementQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export async function ledgerRoutes(app: FastifyInstance) {
  // 1. Paginated Merchant Immutable Ledger Statement
  app.get('/v1/merchants/:merchantId/ledger', async (request, reply) => {
    const paramsParsed = MerchantParamsSchema.safeParse(request.params);
    const queryParsed = StatementQuerySchema.safeParse(request.query);
    if (!paramsParsed.success || !queryParsed.success) {
      return reply.status(400).send({ error: 'Invalid merchantId or pagination parameters' });
    }

    const { merchantId } = paramsParsed.data;
    const { limit, offset } = queryParsed.data;

    const entriesRes = await pool.query(
      `SELECT
         le.id AS entry_id,
         le.payment_intent_id,
         pi.external_reference,
         pi.provider,
         pi.provider_receipt,
         la.account_type,
         la.currency,
         le.direction,
         le.amount_minor,
         le.created_at
       FROM ledger_entries le
       JOIN ledger_accounts la ON la.id = le.account_id
       JOIN payment_intents pi ON pi.id = le.payment_intent_id
       WHERE la.merchant_id = $1
       ORDER BY le.created_at DESC
       LIMIT $2 OFFSET $3`,
      [merchantId, limit, offset]
    );

    return reply.send({
      merchant_id: merchantId,
      limit,
      offset,
      entries: entriesRes.rows.map((r) => ({
        ...r,
        amount_minor: Number(r.amount_minor),
      })),
    });
  });

  // 2. Global Double-Entry Trial Balance & Platform Revenue Summary
  app.get('/v1/admin/ledger/summary', async (_request, reply) => {
    const summaryRes = await pool.query(
      `SELECT
         la.account_type,
         la.currency,
         COALESCE(SUM(CASE WHEN le.direction = 'DEBIT' THEN le.amount_minor ELSE 0 END), 0)::BIGINT AS total_debits_minor,
         COALESCE(SUM(CASE WHEN le.direction = 'CREDIT' THEN le.amount_minor ELSE 0 END), 0)::BIGINT AS total_credits_minor
       FROM ledger_accounts la
       LEFT JOIN ledger_entries le ON le.account_id = la.id
       GROUP BY la.account_type, la.currency
       ORDER BY la.currency, la.account_type`
    );

    let globalDebits = 0;
    let globalCredits = 0;
    const breakdown = summaryRes.rows.map((r) => {
      const debits = Number(r.total_debits_minor);
      const credits = Number(r.total_credits_minor);
      globalDebits += debits;
      globalCredits += credits;
      return {
        account_type: r.account_type,
        currency: r.currency,
        total_debits_minor: debits,
        total_credits_minor: credits,
        net_credit_minus_debit_minor: credits - debits,
      };
    });

    return reply.send({
      balanced: globalDebits === globalCredits,
      global_debits_minor: globalDebits,
      global_credits_minor: globalCredits,
      breakdown,
    });
  });
}
