import crypto from 'node:crypto';
import { pool, withTransaction } from '../db/postgres.js';
import { acquireLock, releaseLock } from '../db/redis.js';
import { DarajaClient } from '../providers/mpesa/darajaClient.js';
import { idempotentReplaysTotal, payoutsTotal } from '../metrics.js';

export interface CreateB2cPayoutInput {
  merchantId: string;
  idempotencyKey: string;
  externalReference: string;
  amountMinor: number;
  phoneNumber: string;
  commandId?: 'BusinessPayment' | 'SalaryPayment' | 'PromotionPayment';
  remarks?: string;
}

export interface DarajaB2cResultBody {
  Result: {
    ResultType: number;
    ResultCode: number;
    ResultDesc: string;
    OriginatorConversationID: string;
    ConversationID: string;
    TransactionID?: string;
    ResultParameters?: {
      ResultParameter: Array<{ Key: string; Value?: string | number }>;
    };
  };
}

const CLEARING_ACCOUNT_ID = '00000000-0000-0000-0000-000000000001';

export class PayoutService {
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

  public async initiateB2cPayout(input: CreateB2cPayoutInput) {
    const normalizedPhone = this.normalizeMsisdn(input.phoneNumber);
    const commandId = input.commandId ?? 'BusinessPayment';
    const amountKes = Math.ceil(input.amountMinor / 100);
    if (amountKes < 10 && process.env.MPESA_MOCK_MODE !== 'true') {
      throw new Error('Minimum live M-Pesa B2C amount is 1,000 minor units (KES 10.00)');
    }

    const requestHash = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          provider: 'MPESA_B2C',
          merchantId: input.merchantId,
          externalReference: input.externalReference,
          amountMinor: input.amountMinor,
          phoneNumber: normalizedPhone,
          commandId,
        })
      )
      .digest('hex');

    const lockKey = `lock:idem:${input.merchantId}:${input.idempotencyKey}`;
    const lockToken = await acquireLock(lockKey, 10_000);
    if (!lockToken) {
      return {
        statusCode: 409,
        body: { error: 'CONCURRENT_REQUEST', message: 'Concurrent payout in progress for Idempotency-Key' },
      };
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
          return {
            statusCode: 422,
            body: { error: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH', message: 'Idempotency key reused with different payload' },
          };
        }
        if (row.status === 'COMPLETED') {
          idempotentReplaysTotal.inc();
          return {
            statusCode: row.response_code ?? 202,
            replayed: true,
            body: row.response_body,
          };
        }
      }

      const payoutId = crypto.randomUUID();
      const originatorConversationId = `PP-B2C-${payoutId}`;

      // 1. Lock merchant's MERCHANT_PAYABLE account row & encumber balance atomically
      const reserved = await withTransaction(async (client) => {
        const acctRes = await client.query(
          `SELECT la.id AS payable_account_id, m.is_active
           FROM merchants m
           JOIN ledger_accounts la ON la.merchant_id = m.id
           WHERE m.id = $1 AND la.account_type = 'MERCHANT_PAYABLE' AND la.currency = 'KES'
           FOR UPDATE OF la`,
          [input.merchantId]
        );

        if (acctRes.rows.length === 0 || !acctRes.rows[0].is_active) {
          return {
            errorStatus: 404,
            errorBody: { error: 'MERCHANT_OR_ACCOUNT_NOT_FOUND', message: 'Active KES payable account not found' },
          };
        }

        const payableAccountId: string = acctRes.rows[0].payable_account_id;

        const balRes = await client.query(
          `SELECT COALESCE(SUM(
             CASE WHEN direction = 'CREDIT' THEN amount_minor ELSE -amount_minor END
           ), 0)::BIGINT AS available_minor
           FROM ledger_entries
           WHERE account_id = $1`,
          [payableAccountId]
        );

        const availableMinor = Number(balRes.rows[0].available_minor);
        if (availableMinor < input.amountMinor) {
          return {
            errorStatus: 422,
            errorBody: {
              error: 'INSUFFICIENT_FUNDS',
              message: `Available balance (${availableMinor} minor) is less than requested payout (${input.amountMinor} minor)`,
              available_balance_minor: availableMinor,
            },
          };
        }

        const payoutInsert = await client.query(
          `INSERT INTO payouts (
             id, merchant_id, external_reference, amount_minor, currency,
             provider, command_id, recipient_msisdn, originator_conversation_id, status
           )
           VALUES ($1, $2, $3, $4, 'KES', 'MPESA_B2C', $5, $6, $7, 'PENDING')
           RETURNING *`,
          [
            payoutId,
            input.merchantId,
            input.externalReference,
            input.amountMinor,
            commandId,
            normalizedPhone,
            originatorConversationId,
          ]
        );

        // Encumber merchant payable immediately: DEBIT MERCHANT_PAYABLE, CREDIT CLEARING
        await client.query(
          `INSERT INTO ledger_entries (payout_id, account_id, direction, amount_minor)
           VALUES
             ($1, $2, 'DEBIT', $4),
             ($1, $3, 'CREDIT', $4)`,
          [payoutId, payableAccountId, CLEARING_ACCOUNT_ID, input.amountMinor]
        );

        return { payout: payoutInsert.rows[0], payableAccountId };
      });

      if ('errorStatus' in reserved) {
        return { statusCode: reserved.errorStatus!, body: reserved.errorBody! };
      }

      // 2. Call Safaricom Daraja B2C outside DB lock; if rejected synchronously, post compensating reversal
      try {
        const darajaRes = await this.daraja.initiateB2cPayout({
          originatorConversationId,
          phoneNumber: normalizedPhone,
          amountKes,
          commandId,
          remarks: input.remarks ?? input.externalReference,
          occasion: input.externalReference,
        });

        const responseBody = await withTransaction(async (client) => {
          const updated = await client.query(
            `UPDATE payouts
             SET conversation_id = $2, updated_at = NOW()
             WHERE id = $1
             RETURNING *`,
            [payoutId, darajaRes.ConversationID]
          );
          const p = updated.rows[0];
          const body = {
            id: p.id,
            merchant_id: p.merchant_id,
            external_reference: p.external_reference,
            amount_minor: Number(p.amount_minor),
            currency: p.currency,
            provider: p.provider,
            command_id: p.command_id,
            recipient_msisdn: p.recipient_msisdn,
            originator_conversation_id: p.originator_conversation_id,
            conversation_id: p.conversation_id,
            status: p.status,
            created_at: p.created_at,
          };

          await client.query(
            `INSERT INTO idempotency_keys (
               merchant_id, idempotency_key, request_hash, status, response_code, response_body
             )
             VALUES ($1, $2, $3, 'COMPLETED', 202, $4::jsonb)`,
            [input.merchantId, input.idempotencyKey, requestHash, JSON.stringify(body)]
          );

          return body;
        });

        payoutsTotal.inc({ status: 'PENDING', currency: 'KES' });
        return { statusCode: 202, replayed: false, body: responseBody };
      } catch (darajaErr: any) {
        await this.reverseFailedPayout(
          payoutId,
          darajaErr?.message ?? 'Daraja synchronous B2C rejection'
        );
        throw darajaErr;
      }
    } finally {
      await releaseLock(lockKey, lockToken);
    }
  }

  public async reverseFailedPayout(payoutId: string, reason: string) {
    return withTransaction(async (client) => {
      const payoutRes = await client.query(
        `SELECT * FROM payouts WHERE id = $1 FOR UPDATE`,
        [payoutId]
      );
      if (payoutRes.rows.length === 0) {
        return { acknowledged: true, action: 'not_found' };
      }
      const payout = payoutRes.rows[0];
      if (payout.status !== 'PENDING') {
        return { acknowledged: true, action: 'already_processed', status: payout.status };
      }

      const acctRes = await client.query(
        `SELECT id FROM ledger_accounts
         WHERE merchant_id = $1 AND account_type = 'MERCHANT_PAYABLE' AND currency = 'KES'
         LIMIT 1`,
        [payout.merchant_id]
      );

      await client.query(
        `UPDATE payouts
         SET status = 'FAILED', failure_reason = $2, updated_at = NOW()
         WHERE id = $1`,
        [payout.id, reason]
      );

      // Compensating double-entry reversal: DEBIT CLEARING, CREDIT MERCHANT_PAYABLE
      await client.query(
        `INSERT INTO ledger_entries (payout_id, account_id, direction, amount_minor)
         VALUES
           ($1, $2, 'DEBIT', $4),
           ($1, $3, 'CREDIT', $4)`,
        [payout.id, CLEARING_ACCOUNT_ID, acctRes.rows[0].id, payout.amount_minor]
      );

      const eventId = crypto.randomUUID();
      await client.query(
        `INSERT INTO outbox_events (id, aggregate_type, aggregate_id, partition_key, topic, payload, status)
         VALUES ($1, 'PAYOUT', $2, $3, 'payments.settled', $4::jsonb, 'PENDING')`,
        [
          eventId,
          payout.id,
          payout.merchant_id,
          JSON.stringify({
            event_id: eventId,
            event_type: 'payout.failed',
            occurred_at: new Date().toISOString(),
            data: {
              payout_id: payout.id,
              merchant_id: payout.merchant_id,
              external_reference: payout.external_reference,
              amount_minor: Number(payout.amount_minor),
              currency: payout.currency,
              failure_reason: reason,
              status: 'FAILED',
            },
          }),
        ]
      );

      return { acknowledged: true, action: 'reversed_and_failed', payout_id: payout.id };
    });
  }

  public async processB2cResultCallback(payload: DarajaB2cResultBody) {
    const res = payload.Result;
    const payoutLookup = await pool.query(
      `SELECT id FROM payouts
       WHERE originator_conversation_id = $1 OR conversation_id = $2
       LIMIT 1`,
      [res.OriginatorConversationID, res.ConversationID]
    );

    if (payoutLookup.rows.length === 0) {
      return { acknowledged: true, action: 'unknown_conversation_id' };
    }

    const payoutId: string = payoutLookup.rows[0].id;
    if (res.ResultCode !== 0) {
      return this.reverseFailedPayout(payoutId, `ResultCode=${res.ResultCode}: ${res.ResultDesc}`);
    }

    const params = res.ResultParameters?.ResultParameter ?? [];
    const receiptParam = params.find((p) => p.Key === 'TransactionReceipt');
    const receipt =
      res.TransactionID ??
      (receiptParam?.Value ? String(receiptParam.Value) : `B2C-${Date.now()}`);

    return withTransaction(async (client) => {
      const lockedRes = await client.query(
        `SELECT * FROM payouts WHERE id = $1 FOR UPDATE`,
        [payoutId]
      );
      const payout = lockedRes.rows[0];
      if (payout.status !== 'PENDING') {
        return { acknowledged: true, action: 'already_processed', status: payout.status };
      }

      await client.query(
        `UPDATE payouts
         SET status = 'SETTLED', provider_receipt = $2, updated_at = NOW()
         WHERE id = $1`,
        [payout.id, receipt]
      );

      const eventId = crypto.randomUUID();
      await client.query(
        `INSERT INTO outbox_events (id, aggregate_type, aggregate_id, partition_key, topic, payload, status)
         VALUES ($1, 'PAYOUT', $2, $3, 'payments.settled', $4::jsonb, 'PENDING')`,
        [
          eventId,
          payout.id,
          payout.merchant_id,
          JSON.stringify({
            event_id: eventId,
            event_type: 'payout.settled',
            occurred_at: new Date().toISOString(),
            data: {
              payout_id: payout.id,
              merchant_id: payout.merchant_id,
              external_reference: payout.external_reference,
              amount_minor: Number(payout.amount_minor),
              currency: payout.currency,
              provider: 'MPESA_B2C',
              mpesa_receipt: receipt,
              recipient_msisdn: payout.recipient_msisdn,
              status: 'SETTLED',
            },
          }),
        ]
      );

      payoutsTotal.inc({ status: 'SETTLED', currency: payout.currency });
      return {
        acknowledged: true,
        action: 'settled',
        payout_id: payout.id,
        mpesa_receipt: receipt,
      };
    });
  }
}
