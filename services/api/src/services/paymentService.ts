import crypto from 'crypto';
import { pool, withTransaction } from '../db/postgres.js';
import { acquireLock, releaseLock } from '../db/redis.js';
import { paymentsTotal, idempotentReplaysTotal } from '../metrics.js';

export interface CreatePaymentInput {
  merchantId: string;
  idempotencyKey: string;
  externalReference: string;
  amountMinor: number;
  currency: string;
}

export interface ServiceResult {
  statusCode: number;
  body: Record<string, unknown>;
  idempotentReplay?: boolean;
}

const CLEARING_ACCOUNT_ID = '00000000-0000-0000-0000-000000000001';

function hashPayload(input: CreatePaymentInput): string {
  const canonical = JSON.stringify({
    merchantId: input.merchantId,
    externalReference: input.externalReference,
    amountMinor: input.amountMinor,
    currency: input.currency,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export async function processPaymentIntent(input: CreatePaymentInput): Promise<ServiceResult> {
  const requestHash = hashPayload(input);
  const lockKey = `lock:idem:${input.merchantId}:${input.idempotencyKey}`;

  // 1. Fast-path check: Did this idempotency key already complete?
  const existing = await pool.query(
    `SELECT request_hash, status, response_code, response_body
     FROM idempotency_keys
     WHERE merchant_id = $1 AND idempotency_key = $2`,
    [input.merchantId, input.idempotencyKey]
  );

  if (existing.rows.length > 0) {
    const row = existing.rows[0];
    if (row.request_hash !== requestHash) {
      return {
        statusCode: 422,
        body: { error: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH', message: 'Idempotency key reused with different payload.' },
      };
    }
    if (row.status === 'COMPLETED') {
      idempotentReplaysTotal.inc();
      return { statusCode: row.response_code, body: row.response_body, idempotentReplay: true };
    }
  }

  // 2. Acquire Redis distributed lock to serialize concurrent duplicate requests
  const lockToken = await acquireLock(lockKey, 10_000);
  if (!lockToken) {
    return {
      statusCode: 409,
      body: { error: 'CONCURRENT_REQUEST', message: 'A payment with this Idempotency-Key is currently processing.' },
    };
  }

  try {
    return await withTransaction(async (client) => {
      // Double-check inside transaction after acquiring lock
      const lockedCheck = await client.query(
        `SELECT request_hash, status, response_code, response_body
         FROM idempotency_keys
         WHERE merchant_id = $1 AND idempotency_key = $2
         FOR UPDATE`,
        [input.merchantId, input.idempotencyKey]
      );

      if (lockedCheck.rows.length > 0) {
        const row = lockedCheck.rows[0];
        if (row.request_hash !== requestHash) {
          return {
            statusCode: 422,
            body: { error: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH', message: 'Idempotency key reused with different payload.' },
          };
        }
        if (row.status === 'COMPLETED') {
          idempotentReplaysTotal.inc();
      return { statusCode: row.response_code, body: row.response_body, idempotentReplay: true };
        }
      }

      // 3. Verify merchant & locate their MERCHANT_PAYABLE ledger account
      const accountRes = await client.query(
        `SELECT la.id AS payable_account_id, m.is_active
         FROM merchants m
         JOIN ledger_accounts la ON la.merchant_id = m.id
         WHERE m.id = $1 AND la.account_type = 'MERCHANT_PAYABLE' AND la.currency = $2`,
        [input.merchantId, input.currency]
      );

      if (accountRes.rows.length === 0 || !accountRes.rows[0].is_active) {
        return {
          statusCode: 404,
          body: { error: 'MERCHANT_OR_ACCOUNT_NOT_FOUND', message: 'Active merchant payable account not found for currency.' },
        };
      }

      const payableAccountId: string = accountRes.rows[0].payable_account_id;

      // 4. Create Payment Intent (settled immediately in this core ledger simulation)
      const paymentRes = await client.query(
        `INSERT INTO payment_intents (merchant_id, external_reference, amount_minor, currency, status)
         VALUES ($1, $2, $3, $4, 'SETTLED')
         RETURNING id, merchant_id, external_reference, amount_minor, currency, status, created_at`,
        [input.merchantId, input.externalReference, input.amountMinor, input.currency]
      );
      const payment = paymentRes.rows[0];

      // 5. Write balanced Double-Entry Ledger records (DEBIT Clearing, CREDIT Merchant Payable)
      await client.query(
        `INSERT INTO ledger_entries (payment_intent_id, account_id, direction, amount_minor)
         VALUES
           ($1, $2, 'DEBIT', $4),
           ($1, $3, 'CREDIT', $4)`,
        [payment.id, CLEARING_ACCOUNT_ID, payableAccountId, input.amountMinor]
      );

      const responseBody = {
        id: payment.id,
        merchant_id: payment.merchant_id,
        external_reference: payment.external_reference,
        amount_minor: Number(payment.amount_minor),
        currency: payment.currency,
        status: payment.status,
        created_at: payment.created_at,
      };

      // 6. Write Transactional Outbox event in the SAME database transaction
      await client.query(
        `INSERT INTO outbox_events (aggregate_type, aggregate_id, partition_key, topic, payload)
         VALUES ('PAYMENT_INTENT', $1, $2, 'payments.settled', $3)`,
        [
          payment.id,
          input.merchantId,
          JSON.stringify({
            event_type: 'payment.settled',
            event_id: crypto.randomUUID(),
            occurred_at: new Date().toISOString(),
            data: responseBody,
          }),
        ]
      );

      // 7. Persist completed Idempotency record
      await client.query(
        `INSERT INTO idempotency_keys (merchant_id, idempotency_key, request_hash, status, response_code, response_body)
         VALUES ($1, $2, $3, 'COMPLETED', 201, $4)`,
        [input.merchantId, input.idempotencyKey, requestHash, JSON.stringify(responseBody)]
      );

      paymentsTotal.inc({ currency: input.currency });
      return { statusCode: 201, body: responseBody };
    });
  } finally {
    await releaseLock(lockKey, lockToken);
  }
}
