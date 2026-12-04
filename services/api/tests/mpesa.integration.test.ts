import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db/postgres.js';
import { redis } from '../src/db/redis.js';

describe('M-Pesa Daraja STK Push & Callback Integration', () => {
  const app = buildApp();
  const merchantId = '11111111-1111-4111-8111-111111111111';

  beforeAll(async () => {
    process.env.MPESA_MOCK_MODE = 'true';
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('initiates an STK push as PENDING and settles double-entry ledger on Daraja callback idempotently', async () => {
    const extRef = `TEST-MPESA-${Date.now()}`;
    const idemKey = `idem-mpesa-${Date.now()}`;

    // 1. Initiate STK Push
    const stkRes = await app.inject({
      method: 'POST',
      url: '/v1/payments/mpesa/stk',
      headers: {
        'idempotency-key': idemKey,
        'content-type': 'application/json',
      },
      payload: {
        merchant_id: merchantId,
        external_reference: extRef,
        amount_minor: 25000,
        phone_number: '0712345678',
      },
    });

    expect(stkRes.statusCode).toBe(202);
    const stkBody = stkRes.json();
    expect(stkBody.status).toBe('PENDING');
    expect(stkBody.provider).toBe('MPESA_STK');
    expect(stkBody.provider_checkout_id).toBeTruthy();

    // 2. Replay same idempotency key -> 202 with X-Idempotent-Replay: true
    const replayRes = await app.inject({
      method: 'POST',
      url: '/v1/payments/mpesa/stk',
      headers: {
        'idempotency-key': idemKey,
        'content-type': 'application/json',
      },
      payload: {
        merchant_id: merchantId,
        external_reference: extRef,
        amount_minor: 25000,
        phone_number: '0712345678',
      },
    });

    expect(replayRes.statusCode).toBe(202);
    expect(replayRes.headers['x-idempotent-replay']).toBe('true');

    // 3. Simulate Safaricom Daraja Callback
    const callbackPayload = {
      Body: {
        stkCallback: {
          MerchantRequestID: 'mr-test-123',
          CheckoutRequestID: stkBody.provider_checkout_id,
          ResultCode: 0,
          ResultDesc: 'The service request is processed successfully.',
          CallbackMetadata: {
            Item: [
              { Name: 'Amount', Value: 250 },
              { Name: 'MpesaReceiptNumber', Value: `QWE${Date.now().toString().slice(-7)}` },
              { Name: 'PhoneNumber', Value: 254712345678 },
            ],
          },
        },
      },
    };

    const cbRes1 = await app.inject({
      method: 'POST',
      url: '/v1/providers/mpesa/callback',
      payload: callbackPayload,
    });
    expect(cbRes1.statusCode).toBe(200);
    expect(cbRes1.json()).toEqual({ ResultCode: 0, ResultDesc: 'Accepted' });

    // 4. Duplicate Daraja Callback must be safely ignored (no duplicate ledger postings)
    const cbRes2 = await app.inject({
      method: 'POST',
      url: '/v1/providers/mpesa/callback',
      payload: callbackPayload,
    });
    expect(cbRes2.statusCode).toBe(200);

    // 5. Verify SETTLED intent + exactly 2 balanced ledger entries
    const intentRow = await pool.query(
      `SELECT status, provider_receipt FROM payment_intents WHERE id = $1`,
      [stkBody.id]
    );
    expect(intentRow.rows[0].status).toBe('SETTLED');
    expect(intentRow.rows[0].provider_receipt).toContain('QWE');

    const ledgerRows = await pool.query(
      `SELECT direction, amount_minor FROM ledger_entries WHERE payment_intent_id = $1 ORDER BY direction ASC`,
      [stkBody.id]
    );
    expect(ledgerRows.rows).toHaveLength(2);
    expect(ledgerRows.rows[0]).toEqual({ direction: 'CREDIT', amount_minor: '25000' });
    expect(ledgerRows.rows[1]).toEqual({ direction: 'DEBIT', amount_minor: '25000' });
  });
});
