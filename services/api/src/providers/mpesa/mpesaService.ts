import crypto from 'node:crypto';
import { pool } from '../../db/postgres.js';
import { redis } from '../../db/redis.js';
import { DarajaClient } from './darajaClient.js';
import { paymentsTotal, idempotentReplaysTotal } from '../../metrics.js';

const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

export interface CreateMpesaStkInput {
  merchantId: string;
  idempotencyKey: string;
  externalReference: string;
  amountMinor: number;
  phoneNumber: string;
}

export interface DarajaStkCallbackBody {
  Body: {
    stkCallback: {
      MerchantRequestID: string;
      CheckoutRequestID: string;
      ResultCode: number;
      ResultDesc: string;
      CallbackMetadata?: {
        Item: Array<{ Name: string; Value?: string | number }>;
      };
    };
  };
}

export class MpesaService {
  private readonly daraja = new DarajaClient();

  public normalizeMsisdn(raw: string): string {
    const digits = raw.replace(/\D/g, '');
    if (digits.startsWith('254') && digits.length === 12) return digits;
    if (digits.startsWith('0') && digits.length === 10) return `254${digits.slice(1)}`;
    if ((digits.startsWith('7') || digits.startsWith('1')) && digits.length === 9) {
      return `254${digits}`;
    }
    throw new Error('Invalid Kenyan MSISDN format. Expected 2547XXXXXXXX, 07XXXXXXXX, or 01XXXXXXXX');
  }

  public async initiateStkPayment(input: CreateMpesaStkInput) {
    const normalizedPhone = this.normalizeMsisdn(input.phoneNumber);
    const amountKes = Math.ceil(input.amountMinor / 100);
    if (amountKes < 1) {
      throw new Error('Minimum M-Pesa STK amount is 100 minor units (KES 1.00)');
    }

    const requestHash = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          provider: 'MPESA_STK',
          merchantId: input.merchantId,
          externalReference: input.externalReference,
          amountMinor: input.amountMinor,
          phoneNumber: normalizedPhone,
        })
      )
      .digest('hex');

    const lockKey = `lock:idem:${input.merchantId}:${input.idempotencyKey}`;
    const lockToken = crypto.randomUUID();
    const acquired = await redis.set(lockKey, lockToken, 'PX', 10000, 'NX');
    if (!acquired) {
      return { statusCode: 409, body: { error: 'Concurrent request in progress for idempotency key' } };
    }

    try {
      const existing = await pool.query(
        `SELECT request_hash, status, response_code, response_body
         FROM idempotency_keys
         WHERE merchant_id = $1 AND idempotency_key = $2`,
        [input.merchantId, input.idempotencyKey]
      );

      if (existing.rows.length > 0) {
        const row = existing.rows[0];
        if (row.request_hash !== requestHash) {
          return { statusCode: 422, body: { error: 'Idempotency key reused with different payload' } };
        }
        if (row.status === 'IN_PROGRESS') {
          return { statusCode: 409, body: { error: 'Request currently processing' } };
        }
        idempotentReplaysTotal.inc();
        return {
          statusCode: row.response_code ?? 202,
          replayed: true,
          body: row.response_body,
        };
      }

      // 1. Trigger STK Push on Safaricom Daraja
      const stkRes = await this.daraja.initiateStkPush({
        phoneNumber: normalizedPhone,
        amountKes,
        accountReference: input.externalReference,
        transactionDesc: 'PulsePay',
      });

      // 2. Persist PENDING payment_intent + COMPLETED idempotency snapshot
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const intentId = crypto.randomUUID();

        const insertIntent = await client.query(
          `INSERT INTO payment_intents (
             id, merchant_id, external_reference, amount_minor, currency,
             status, provider, provider_checkout_id, customer_msisdn
           )
           VALUES ($1, $2, $3, $4, 'KES', 'PENDING', 'MPESA_STK', $5, $6)
           RETURNING *`,
          [
            intentId,
            input.merchantId,
            input.externalReference,
            input.amountMinor,
            stkRes.CheckoutRequestID,
            normalizedPhone,
          ]
        );

        const intent = insertIntent.rows[0];
        const responseBody = {
          id: intent.id,
          merchant_id: intent.merchant_id,
          external_reference: intent.external_reference,
          amount_minor: Number(intent.amount_minor),
          currency: intent.currency,
          provider: intent.provider,
          provider_checkout_id: intent.provider_checkout_id,
          customer_message: stkRes.CustomerMessage,
          status: intent.status,
          created_at: intent.created_at,
        };

        await client.query(
          `INSERT INTO idempotency_keys (
             merchant_id, idempotency_key, request_hash, status, response_code, response_body
           )
           VALUES ($1, $2, $3, 'COMPLETED', 202, $4::jsonb)`,
          [input.merchantId, input.idempotencyKey, requestHash, JSON.stringify(responseBody)]
        );

        await client.query('COMMIT');

        return {
          statusCode: 202,
          replayed: false,
          body: responseBody,
        };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    } finally {
      await redis.eval(RELEASE_LOCK_LUA, 1, lockKey, lockToken);
    }
  }

  public async processStkCallback(payload: DarajaStkCallbackBody) {
    const cb = payload.Body.stkCallback;
    const checkoutId = cb.CheckoutRequestID;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const intentRes = await client.query(
        `SELECT * FROM payment_intents
         WHERE provider_checkout_id = $1
         FOR UPDATE`,
        [checkoutId]
      );

      if (intentRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return { acknowledged: true, action: 'unknown_checkout_id' };
      }

      const intent = intentRes.rows[0];
      if (intent.status !== 'PENDING') {
        await client.query('COMMIT');
        return { acknowledged: true, action: 'already_processed', status: intent.status };
      }

      if (cb.ResultCode !== 0) {
        await client.query(
          `UPDATE payment_intents SET status = 'FAILED', updated_at = NOW() WHERE id = $1`,
          [intent.id]
        );
        await client.query('COMMIT');
        return { acknowledged: true, action: 'marked_failed', resultDesc: cb.ResultDesc };
      }

      const items = cb.CallbackMetadata?.Item ?? [];
      const receiptItem = items.find((i) => i.Name === 'MpesaReceiptNumber');
      const mpesaReceipt = receiptItem?.Value ? String(receiptItem.Value) : `MPESA-${Date.now()}`;

      // 1. Mark payment_intent SETTLED
      await client.query(
        `UPDATE payment_intents
         SET status = 'SETTLED', provider_receipt = $2, updated_at = NOW()
         WHERE id = $1`,
        [intent.id, mpesaReceipt]
      );

      // 2. Fetch platform CLEARING account & merchant MERCHANT_PAYABLE account
      const clearingRes = await client.query(
        `SELECT id FROM ledger_accounts
         WHERE merchant_id IS NULL AND account_type = 'CLEARING' AND currency = 'KES'
         LIMIT 1`
      );
      const merchantAcctRes = await client.query(
        `INSERT INTO ledger_accounts (merchant_id, account_type, currency)
         VALUES ($1, 'MERCHANT_PAYABLE', 'KES')
         ON CONFLICT (merchant_id, account_type, currency) DO UPDATE SET currency = EXCLUDED.currency
         RETURNING id`,
        [intent.merchant_id]
      );

      await client.query(
        `INSERT INTO ledger_entries (payment_intent_id, account_id, direction, amount_minor)
         VALUES
           ($1, $2, 'DEBIT', $4),
           ($1, $3, 'CREDIT', $4)`,
        [intent.id, clearingRes.rows[0].id, merchantAcctRes.rows[0].id, intent.amount_minor]
      );

      // 3. Write Transactional Outbox event (partition_key = merchant_id, topic = 'payments.settled')
      const eventId = crypto.randomUUID();
      const eventPayload = {
        event_id: eventId,
        event_type: 'payment.settled',
        occurred_at: new Date().toISOString(),
        data: {
          payment_intent_id: intent.id,
          merchant_id: intent.merchant_id,
          external_reference: intent.external_reference,
          amount_minor: Number(intent.amount_minor),
          currency: 'KES',
          provider: 'MPESA_STK',
          mpesa_receipt: mpesaReceipt,
          customer_msisdn: intent.customer_msisdn,
          status: 'SETTLED',
        },
      };

      await client.query(
        `INSERT INTO outbox_events (id, aggregate_type, aggregate_id, partition_key, topic, payload, status)
         VALUES ($1, 'PAYMENT_INTENT', $2, $3, 'payments.settled', $4::jsonb, 'PENDING')`,
        [eventId, intent.id, intent.merchant_id, JSON.stringify(eventPayload)]
      );

      await client.query('COMMIT');
      paymentsTotal.inc({ currency: 'KES' });

      return {
        acknowledged: true,
        action: 'settled',
        payment_intent_id: intent.id,
        mpesa_receipt: mpesaReceipt,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}
