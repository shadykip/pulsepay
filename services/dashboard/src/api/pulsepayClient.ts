import type { BalanceItem, DeliveryRow, LedgerEntry, TrialSummary } from '../types/pulsepay';

const API_BASE = import.meta.env.VITE_API_URL ?? '/api';

async function parseJson<T>(res: Response): Promise<T> {
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.message ?? data.error ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export const pulsepayClient = {
  async fetchDashboardState(merchantId: string): Promise<{
    balances: BalanceItem[];
    entries: LedgerEntry[];
    trial: TrialSummary;
    deliveries: DeliveryRow[];
  }> {
    const [balRes, ledRes, sumRes, delRes] = await Promise.all([
      fetch(`${API_BASE}/v1/merchants/${merchantId}/balance`),
      fetch(`${API_BASE}/v1/merchants/${merchantId}/ledger?limit=20`),
      fetch(`${API_BASE}/v1/admin/ledger/summary`),
      fetch(`${API_BASE}/v1/admin/deliveries`),
    ]);

    const [balData, ledData, trial, delData] = await Promise.all([
      parseJson<{ balances: BalanceItem[] }>(balRes),
      parseJson<{ entries: LedgerEntry[] }>(ledRes),
      parseJson<TrialSummary>(sumRes),
      parseJson<{ deliveries: DeliveryRow[] }>(delRes),
    ]);

    return {
      balances: balData.balances ?? [],
      entries: ledData.entries ?? [],
      trial,
      deliveries: delData.deliveries ?? [],
    };
  },

  async initiateStkPush(payload: {
    merchant_id: string;
    external_reference: string;
    amount_minor: number;
    phone_number: string;
  }) {
    const res = await fetch(`${API_BASE}/v1/payments/mpesa/stk`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': `ui-stk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      },
      body: JSON.stringify(payload),
    });
    return parseJson<{
      id: string;
      provider_checkout_id?: string;
      checkout_request_id?: string;
      status: string;
    }>(res);
  },

  async simulateStkCallback(checkoutRequestId: string, amountKes: number, phone: string) {
    const receipt = `SIM${Date.now().toString().slice(-7)}`;
    const res = await fetch(`${API_BASE}/v1/providers/mpesa/callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        Body: {
          stkCallback: {
            MerchantRequestID: `mr-${Date.now()}`,
            CheckoutRequestID: checkoutRequestId,
            ResultCode: 0,
            ResultDesc: 'The service request is processed successfully.',
            CallbackMetadata: {
              Item: [
                { Name: 'Amount', Value: amountKes },
                { Name: 'MpesaReceiptNumber', Value: receipt },
                { Name: 'PhoneNumber', Value: Number(phone) },
              ],
            },
          },
        },
      }),
    });
    return parseJson<{ ResultCode: number; ResultDesc: string }>(res);
  },

  async initiateB2cPayout(payload: {
    merchant_id: string;
    external_reference: string;
    amount_minor: number;
    phone_number: string;
  }) {
    const res = await fetch(`${API_BASE}/v1/payouts/mpesa/b2c`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': `ui-b2c-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      },
      body: JSON.stringify({ ...payload, command_id: 'BusinessPayment' }),
    });
    return parseJson<{ conversation_id: string }>(res);
  },

  async replayDlqDelivery(deliveryId: string) {
    const res = await fetch(`${API_BASE}/v1/admin/dlq/${deliveryId}/replay`, {
      method: 'POST',
    });
    return parseJson<{ status: string }>(res);
  },
};
