import { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, CheckCircle2, Smartphone } from 'lucide-react';
import { pulsepayClient } from './api/pulsepayClient';
import { KpiGrid } from './components/KpiGrid';
import { LedgerTable } from './components/LedgerTable';
import { Sidebar } from './components/Sidebar';
import { Topbar } from './components/Topbar';
import { TransferActionCard } from './components/TransferActionCard';
import { WebhookAuditTable } from './components/WebhookAuditTable';
import type { BalanceItem, DeliveryRow, LedgerEntry, TrialSummary } from './types/pulsepay';

const DEFAULT_MERCHANT_ID = '11111111-1111-4111-8111-111111111111';

interface PendingStk {
  checkoutId: string;
  amountKes: number;
  phone: string;
}

export default function App() {
  const [merchantId, setMerchantId] = useState(DEFAULT_MERCHANT_ID);
  const [activeSection, setActiveSection] = useState('overview');
  const [balances, setBalances] = useState<BalanceItem[]>([]);
  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [trial, setTrial] = useState<TrialSummary | null>(null);
  const [deliveries, setDeliveries] = useState<DeliveryRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [pendingStk, setPendingStk] = useState<PendingStk | null>(null);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  const notify = (type: 'ok' | 'err', msg: string) => {
    setToast({ type, msg });
    setTimeout(() => setToast(null), 6000);
  };

  const refreshAll = useCallback(async () => {
    setLoading(true);
    try {
      const state = await pulsepayClient.fetchDashboardState(merchantId);
      setBalances(state.balances);
      setEntries(state.entries);
      setTrial(state.trial);
      setDeliveries(state.deliveries);
    } catch (err: any) {
      notify('err', `API unreachable: ${err?.message ?? 'network error'}`);
    } finally {
      setLoading(false);
    }
  }, [merchantId]);

  useEffect(() => {
    refreshAll();
    const timer = setInterval(refreshAll, 10000);
    return () => clearInterval(timer);
  }, [refreshAll]);

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      <Sidebar
        merchantId={merchantId}
        onMerchantChange={setMerchantId}
        trial={trial}
        activeSection={activeSection}
        onSelectSection={setActiveSection}
      />

      <Topbar
        activeSection={activeSection}
        loading={loading}
        trial={trial}
        onRefresh={refreshAll}
      />

      {/* Scrollable Viewport Offset by Fixed Sidebar (w-68) & Fixed Topbar (h-16) */}
      <main className="pl-68 pt-16">
        <div className="p-6 lg:p-8 space-y-6 w-full mx-auto">
          {toast && (
            <div
              className={`rounded-xl border px-4 py-3 text-xs font-medium flex items-center justify-between gap-3 shadow-2xs ${toast.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-rose-50 border-rose-200 text-rose-900'
                }`}
            >
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{toast.msg}</span>
              </div>
              {pendingStk && toast.type === 'ok' && (
                <button
                  onClick={async () => {
                    try {
                      await pulsepayClient.simulateStkCallback(
                        pendingStk.checkoutId,
                        pendingStk.amountKes,
                        pendingStk.phone
                      );
                      setPendingStk(null);
                      notify('ok', `Callback settled KES ${pendingStk.amountKes} into ledger`);
                      await refreshAll();
                    } catch (err: any) {
                      notify('err', err.message);
                    }
                  }}
                  className="shrink-0 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white px-3 py-1.5 text-[11px] font-semibold transition"
                >
                  Simulate M-Pesa PIN Entry
                </button>
              )}
            </div>
          )}

          <div id="overview" className="scroll-mt-22">
            <KpiGrid balances={balances} trial={trial} deliveries={deliveries} />
          </div>

          <section id="transfers" className="grid grid-cols-1 lg:grid-cols-2 gap-4 scroll-mt-22">
            <TransferActionCard
              title="Initiate M-Pesa STK Push (Pay-In)"
              endpointLabel="POST /v1/payments/mpesa/stk"
              buttonLabel="Send STK Prompt"
              defaultAmountKes="250"
              refPrefix="INV"
              icon={Smartphone}
              variant="emerald"
              onSubmit={async ({ phone, amountMinor, reference }) => {
                try {
                  const res = await pulsepayClient.initiateStkPush({
                    merchant_id: merchantId,
                    external_reference: reference,
                    amount_minor: amountMinor,
                    phone_number: phone,
                  });
                  const checkoutId = res.provider_checkout_id ?? res.checkout_request_id ?? res.id;
                  setPendingStk({ checkoutId, amountKes: amountMinor / 100, phone });
                  notify('ok', `STK Push initiated (${checkoutId}) — awaiting M-Pesa callback`);
                  await refreshAll();
                } catch (err: any) {
                  notify('err', err.message);
                }
              }}
            />

            <TransferActionCard
              title="Initiate M-Pesa B2C Payout"
              endpointLabel="POST /v1/payouts/mpesa/b2c"
              buttonLabel="Disburse B2C Funds"
              defaultAmountKes="100"
              refPrefix="PAYOUT"
              icon={ArrowUpRight}
              variant="amber"
              onSubmit={async ({ phone, amountMinor, reference }) => {
                try {
                  const res = await pulsepayClient.initiateB2cPayout({
                    merchant_id: merchantId,
                    external_reference: reference,
                    amount_minor: amountMinor,
                    phone_number: phone,
                  });
                  notify('ok', `B2C Payout queued (${res.conversation_id})`);
                  await refreshAll();
                } catch (err: any) {
                  notify('err', err.message);
                }
              }}
            />
          </section>

          <div id="ledger" className="scroll-mt-22">
            <LedgerTable entries={entries} />
          </div>

          <div id="webhooks" className="scroll-mt-22">
            <WebhookAuditTable
              deliveries={deliveries}
              onReplay={async (id) => {
                try {
                  await pulsepayClient.replayDlqDelivery(id);
                  notify('ok', `Re-queued delivery ${id.slice(0, 8)} for dispatch`);
                  await refreshAll();
                } catch (err: any) {
                  notify('err', err.message);
                }
              }}
            />
          </div>
        </div>
      </main>
    </div>
  );
}
