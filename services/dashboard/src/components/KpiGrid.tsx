import { ArrowDownLeft, Layers, Send } from 'lucide-react';
import { formatKes, type BalanceItem, type DeliveryRow, type TrialSummary } from '../types/pulsepay';

interface KpiGridProps {
  balances: BalanceItem[];
  trial: TrialSummary | null;
  deliveries: DeliveryRow[];
}

export function KpiGrid({ balances, trial, deliveries }: KpiGridProps) {
  const payable = balances.find((b) => b.account_type === 'MERCHANT_PAYABLE')?.balance_minor ?? 0;
  const revenue =
    trial?.breakdown.find((b) => b.account_type === 'PLATFORM_REVENUE')
      ?.net_credit_minus_debit_minor ?? 0;
  const failedCount = deliveries.filter((d) => d.status === 'FAILED' || d.status === 'DLQ').length;

  const cards = [
    {
      label: 'Merchant Payable Balance',
      value: formatKes(payable),
      hint: 'Derived from immutable ledger_entries',
      icon: ArrowDownLeft,
      accent: 'text-emerald-700 bg-emerald-50',
    },
    {
      label: 'Platform Fee Revenue',
      value: formatKes(revenue),
      hint: 'Accrued via PLATFORM_FEE_BPS splits',
      icon: Layers,
      accent: 'text-amber-700 bg-amber-50',
    },
    {
      label: 'Tracked Webhook Deliveries',
      value: String(deliveries.length),
      hint: `${failedCount} requiring attention`,
      icon: Send,
      accent: 'text-stone-700 bg-stone-100',
    },
  ];

  return (
    <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
      {cards.map(({ label, value, hint, icon: Icon, accent }) => (
        <div key={label} className="rounded-xl bg-white border border-stone-200 p-5 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-medium text-stone-500">
            <span>{label}</span>
            <span className={`p-1.5 rounded-lg ${accent}`}>
              <Icon className="h-4 w-4" />
            </span>
          </div>
          <p className="text-2xl font-bold text-stone-900 mt-2.5 font-mono">{value}</p>
          <p className="text-[11px] text-stone-500 mt-1">{hint}</p>
        </div>
      ))}
    </section>
  );
}
