import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { buildApp } from '../src/app.js';
import { reconcileStkIntent } from '../src/workers/mpesaReconciliationWorker.js';
import { pool } from '../src/db/postgres.js';

describe('Ledger Balance Derivation, Fee Splits & Daraja STK Query Reconciliation', () => {
  const app = buildApp();
  const merchantId = '11111111-1111-4111-8111-111111111111';

  beforeAll(async () => {
    process.env.MPESA_MOCK_MODE = 'true';
    process.env.MPESA_STK_QUERY_DELAY_MS = '60000';
    await app.ready();
  });

  afterAll(async () => {
    delete process.env.PLATFORM_FEE_BPS;
    delete process.env.MPESA_MOCK_QUERY_RESULT_CODE;
    await app.close();
  });

  it('settles via Daraja STK Query fallback with 1.5% platform fee split and updates derived balance', async () => {
    const beforeBalRes = await app.inject({
      method: 'GET',
      url: `/v1/merchants/${merchantId}/balance`,
    });
    expect(beforeBalRes.statusCode).toBe(200);
    const startingBalance = beforeBalRes.json().balances[0].balance_minor;

    process.env.PLATFORM_FEE_BPS = '150';
    process.env.MPESA_MOCK_QUERY_RESULT_CODE = '0';

    const extRef = `TEST-RECON-${Date.now()}`;
    const stkRes = await app.inject({
      method: 'POST',
      url: '/v1/payments/mpesa/stk',
      headers: {
        'idempotency-key': `idem-recon-${Date.now()}`,
        'content-type': 'application/json',
      },
      payload: {
        merchant_id: merchantId,
        external_reference: extRef,
        amount_minor: 100000,
        phone_number: '0712345678',
      },
    });

    expect(stkRes.statusCode).toBe(202);
    const intent = stkRes.json();
    expect(intent.status).toBe('PENDING');

    const reconResult = await reconcileStkIntent(intent.id, intent.provider_checkout_id);
    expect(reconResult.action).toBe('settled');
    expect((reconResult as any).fee_minor).toBe(1500);
    expect((reconResult as any).net_merchant_minor).toBe(98500);

    const entries = await pool.query(
      `SELECT la.account_type, le.direction, le.amount_minor
       FROM ledger_entries le
       JOIN ledger_accounts la ON la.id = le.account_id
       WHERE le.payment_intent_id = $1
       ORDER BY la.account_type ASC`,
      [intent.id]
    );
    expect(entries.rows).toEqual([
      { account_type: 'CLEARING', direction: 'DEBIT', amount_minor: '100000' },
      { account_type: 'MERCHANT_PAYABLE', direction: 'CREDIT', amount_minor: '98500' },
      { account_type: 'PLATFORM_REVENUE', direction: 'CREDIT', amount_minor: '1500' },
    ]);

    const afterBalRes = await app.inject({
      method: 'GET',
      url: `/v1/merchants/${merchantId}/balance`,
    });
    expect(afterBalRes.statusCode).toBe(200);
    const endingBalance = afterBalRes.json().balances[0].balance_minor;
    expect(endingBalance - startingBalance).toBe(98500);

    const ledgerRes = await app.inject({
      method: 'GET',
      url: `/v1/merchants/${merchantId}/ledger?limit=5`,
    });
    expect(ledgerRes.statusCode).toBe(200);
    expect(ledgerRes.json().entries[0].payment_intent_id).toBe(intent.id);

    const summaryRes = await app.inject({
      method: 'GET',
      url: '/v1/admin/ledger/summary',
    });
    expect(summaryRes.statusCode).toBe(200);
    expect(summaryRes.json().balanced).toBe(true);
  });
});
