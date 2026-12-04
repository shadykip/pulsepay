import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { pool } from '../../db/postgres.js';
import { redis } from '../../db/redis.js';
import { DarajaClient } from './darajaClient.js';
import { paymentsTotal, idempotentReplaysTotal } from '../../metrics.js';
import { mpesaReconciliationQueue } from '../../workers/mpesaReconciliationWorker.js';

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

  public calculateFeeSplit(amountMinor: number): {
    grossMinor: number;
    feeMinor: number;
    netMerchantMinor: number;
    feeBps: number;
  } {
    const rawBps = Number(process.env.PLATFORM_FEE_BPS ?? '0');
    const feeBps = Number.isFinite(rawBps) && rawBps > 0 ? Math.min(Math.floor(rawBps), 5000) : 0;
    const feeMinor = feeBps > 0 ? Math.floor((amountMinor * feeBps) / 10000) : 0;
    const netMerchantMinor = amountMinor - feeMinor;
    return { grossMinor: amountMinor, feeMinor, netMerchantMinor, feeBps };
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

      const stkRes = await this.daraja.initiateStkPush({
        phoneNumber: normalizedPhone,
        amountKes,
        accountReference: input.externalReference,
        transactionDesc: 'PulsePay',
      });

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

        // Schedule delayed Daraja STK Query fallback in case callback drops
        const queryDelayMs = Number(process.env.MPESA_STK_QUERY_DELAY_MS ?? '45000');
        await mpesaReconciliationQueue.add(
          'query-stk-status',
          {
            payment_intent_id: intent.id,
            checkout_request_id: intent.provider_checkout_id,
          },
          {
            jobId: `stk-query-${intent.id}`,
            delay: Number.isFinite(queryDelayMs) && queryDelayMs >= 0 ? queryDelayMs : 45000,
            attempts: 3,
            backoff: { type: 'exponential', delay: 5000 },
            removeOnComplete: 100,
            removeOnFail: 100,
          }
        );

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

  private async settleLockedIntent(
    client: PoolClient,
    intent: any,
    mpesaReceipt: string,
    settlementSource: 'DARAJA_CALLBACK' | 'STK_QUERY_FALLBACK'
  ) {
    if (intent.status !== 'PENDING') {
      return { acknowledged: true, action: 'already_processed', status: intent.status };
    }

    const grossMinor = Number(intent.amount_minor);
    const { feeMinor, netMerchantMinor } = this.calculateFeeSplit(grossMinor);

    await client.query(
      `UPDATE payment_intents
       SET status = 'SETTLED', provider_receipt = $2, updated_at = NOW()
       WHERE id = $1`,
      [intent.id, mpesaReceipt]
    );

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

    // 1. DEBIT global CLEARING for full gross amount
    await client.query(
      `INSERT INTO ledger_entries (payment_intent_id, account_id, direction, amount_minor)
       VALUES ($1, $2, 'DEBIT', $3)`,
      [intent.id, clearingRes.rows[0].id, grossMinor]
    );

    // 2. CREDIT MERCHANT_PAYABLE for net amount after any platform fee
    if (netMerchantMinor > 0) {
      await client.query(
        `INSERT INTO ledger_entries (payment_intent_id, account_id, direction, amount_minor)
         VALUES ($1, $2, 'CREDIT', $3)`,
        [intent.id, merchantAcctRes.rows[0].id, netMerchantMinor]
      );
    }

    // 3. CREDIT PLATFORM_REVENUE if platform fee > 0
    if (feeMinor > 0) {
      let platformAcctRes = await client.query(
        `SELECT id FROM ledger_accounts
         WHERE merchant_id IS NULL AND account_type = 'PLATFORM_REVENUE' AND currency = 'KES'
         LIMIT 1`
      );
      if (platformAcctRes.rows.length === 0) {
        platformAcctRes = await client.query(
          `INSERT INTO ledger_accounts (merchant_id, account_type, currency)
           VALUES (NULL, 'PLATFORM_REVENUE', 'KES')
           RETURNING id`
        );
      }

      await client.query(
        `INSERT INTO ledger_entries (payment_intent_id, account_id, direction, amount_minor)
         VALUES ($1, $2, 'CREDIT', $3)`,
        [intent.id, platformAcctRes.rows[0].id, feeMinor]
      );
    }

    const eventId = crypto.randomUUID();
    const eventPayload = {
      event_id: eventId,
      event_type: 'payment.settled',
      occurred_at: new Date().toISOString(),
      data: {
        payment_intent_id: intent.id,
        merchant_id: intent.merchant_id,
        external_reference: intent.external_reference,
        amount_minor: grossMinor,
        fee_minor: feeMinor,
        net_merchant_minor: netMerchantMinor,
        currency: 'KES',
        provider: 'MPESA_STK',
        settlement_source: settlementSource,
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

    return {
      acknowledged: true,
      action: 'settled',
      settlement_source: settlementSource,
      payment_intent_id: intent.id,
      mpesa_receipt: mpesaReceipt,
      fee_minor: feeMinor,
      net_merchant_minor: netMerchantMinor,
    };
  }

  public async settleIntentById(
    paymentIntentId: string,
    mpesaReceipt: string,
    settlementSource: 'DARAJA_CALLBACK' | 'STK_QUERY_FALLBACK'
  ) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const intentRes = await client.query(
        `SELECT * FROM payment_intents WHERE id = $1 FOR UPDATE`,
        [paymentIntentId]
      );
      if (intentRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return { acknowledged: true, action: 'not_found' };
      }
      const result = await this.settleLockedIntent(
        client,
        intentRes.rows[0],
        mpesaReceipt,
        settlementSource
      );
      await client.query('COMMIT');
      if (result.action === 'settled') {
        paymentsTotal.inc({ currency: 'KES' });
      }
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async failIntentById(paymentIntentId: string, reason: string) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const intentRes = await client.query(
        `SELECT * FROM payment_intents WHERE id = $1 FOR UPDATE`,
        [paymentIntentId]
      );
      if (intentRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return { acknowledged: true, action: 'not_found' };
      }
      const intent = intentRes.rows[0];
      if (intent.status !== 'PENDING') {
        await client.query('COMMIT');
        return { acknowledged: true, action: 'already_processed', status: intent.status };
      }
      await client.query(
        `UPDATE payment_intents SET status = 'FAILED', updated_at = NOW() WHERE id = $1`,
        [intent.id]
      );
      await client.query('COMMIT');
      return { acknowledged: true, action: 'marked_failed', resultDesc: reason };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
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

      const result = await this.settleLockedIntent(
        client,
        intent,
        mpesaReceipt,
        'DARAJA_CALLBACK'
      );

      await client.query('COMMIT');
      if (result.action === 'settled') {
        paymentsTotal.inc({ currency: 'KES' });
      }
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}
