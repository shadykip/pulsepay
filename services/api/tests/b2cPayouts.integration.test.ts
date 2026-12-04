import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { buildApp } from '../src/app.js';

describe('M-Pesa B2C Payouts, Overdraft Protection & Compensating Reversals', () => {
  const app = buildApp();
  const merchantId = '11111111-1111-4111-8111-111111111111';

  beforeAll(async () => {
    process.env.MPESA_MOCK_MODE = 'true';
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('disburses an idempotent B2C payout, settles on callback, and reverses funds on failed B2C result', async () => {
    // 1. Fund merchant with KES 500.00 (50,000 minor) so balance is guaranteed sufficient
    const fundRes = await app.inject({
      method: 'POST',
      url: '/v1/payments',
      headers: { 'idempotency-key': `fund-b2c-${Date.now()}` },
      payload: {
        merchant_id: merchantId,
        external_reference: `FUND-B2C-${Date.now()}`,
        amount_minor: 50000,
        currency: 'KES',
      },
    });
    expect(fundRes.statusCode).toBe(201);

    const balBeforeRes = await app.inject({
      method: 'GET',
      url: `/v1/merchants/${merchantId}/balance`,
    });
    const balanceBefore = balBeforeRes.json().balances[0].balance_minor;

    // 2. Reject overdraft exceeding available balance with 422 INSUFFICIENT_FUNDS
    const overdraftRes = await app.inject({
      method: 'POST',
      url: '/v1/payouts/mpesa/b2c',
      headers: { 'idempotency-key': `overdraft-${Date.now()}` },
      payload: {
        merchant_id: merchantId,
        external_reference: `B2C-OVER-${Date.now()}`,
        amount_minor: balanceBefore + 100000,
        phone_number: '0712345678',
      },
    });
    expect(overdraftRes.statusCode).toBe(422);
    expect(overdraftRes.json().error).toBe('INSUFFICIENT_FUNDS');

    // 3. Initiate valid B2C payout for KES 150.00 (15,000 minor) -> encumbers immediately
    const payoutIdem = `b2c-ok-${Date.now()}`;
    const payoutPayload = {
      merchant_id: merchantId,
      external_reference: `B2C-PAY-${Date.now()}`,
      amount_minor: 15000,
      phone_number: '0712345678',
      command_id: 'BusinessPayment',
    };

    const payoutRes = await app.inject({
      method: 'POST',
      url: '/v1/payouts/mpesa/b2c',
      headers: { 'idempotency-key': payoutIdem },
      payload: payoutPayload,
    });
    expect(payoutRes.statusCode).toBe(202);
    const payout = payoutRes.json();
    expect(payout.status).toBe('PENDING');

    // Replay returns 202 with X-Idempotent-Replay: true without double-debiting
    const replayRes = await app.inject({
      method: 'POST',
      url: '/v1/payouts/mpesa/b2c',
      headers: { 'idempotency-key': payoutIdem },
      payload: payoutPayload,
    });
    expect(replayRes.statusCode).toBe(202);
    expect(replayRes.headers['x-idempotent-replay']).toBe('true');

    const balEncumberedRes = await app.inject({
      method: 'GET',
      url: `/v1/merchants/${merchantId}/balance`,
    });
    expect(balEncumberedRes.json().balances[0].balance_minor).toBe(balanceBefore - 15000);

    // 4. Settle via Daraja B2C ResultURL callback
    const receipt = `B2C${Date.now().toString().slice(-7)}`;
    const resultCb = await app.inject({
      method: 'POST',
      url: '/v1/providers/mpesa/b2c/result',
      payload: {
        Result: {
          ResultType: 0,
          ResultCode: 0,
          ResultDesc: 'The service request is processed successfully.',
          OriginatorConversationID: payout.originator_conversation_id,
          ConversationID: payout.conversation_id,
          TransactionID: receipt,
        },
      },
    });
    expect(resultCb.statusCode).toBe(200);

    const settledGet = await app.inject({
      method: 'GET',
      url: `/v1/payouts/${payout.id}`,
    });
    expect(settledGet.json().status).toBe('SETTLED');
    expect(settledGet.json().provider_receipt).toBe(receipt);

    // 5. Initiate second B2C payout for 10,000 minor & fail on Daraja callback -> compensating reversal restores balance
    const failPayoutRes = await app.inject({
      method: 'POST',
      url: '/v1/payouts/mpesa/b2c',
      headers: { 'idempotency-key': `b2c-fail-${Date.now()}` },
      payload: {
        merchant_id: merchantId,
        external_reference: `B2C-FAIL-${Date.now()}`,
        amount_minor: 10000,
        phone_number: '0712345678',
      },
    });
    const failPayout = failPayoutRes.json();

    const failCb = await app.inject({
      method: 'POST',
      url: '/v1/providers/mpesa/b2c/result',
      payload: {
        Result: {
          ResultType: 0,
          ResultCode: 2001,
          ResultDesc: 'The initiator information is invalid.',
          OriginatorConversationID: failPayout.originator_conversation_id,
          ConversationID: failPayout.conversation_id,
        },
      },
    });
    expect(failCb.statusCode).toBe(200);

    // Final balance reflects only the settled 15,000 payout; the failed 10,000 payout was reversed
    const balFinalRes = await app.inject({
      method: 'GET',
      url: `/v1/merchants/${merchantId}/balance`,
    });
    expect(balFinalRes.json().balances[0].balance_minor).toBe(balanceBefore - 15000);

    // Global double-entry trial balance remains strictly balanced
    const summaryRes = await app.inject({
      method: 'GET',
      url: '/v1/admin/ledger/summary',
    });
    expect(summaryRes.json().balanced).toBe(true);
  });
});
