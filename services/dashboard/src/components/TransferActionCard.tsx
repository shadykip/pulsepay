import React, { useState } from 'react';
import type { LucideIcon } from 'lucide-react';

interface TransferActionCardProps {
  title: string;
  endpointLabel: string;
  buttonLabel: string;
  defaultAmountKes: string;
  refPrefix: string;
  icon: LucideIcon;
  variant: 'emerald' | 'amber';
  onSubmit: (data: { phone: string; amountMinor: number; reference: string }) => Promise<void>;
}

export function TransferActionCard({
  title,
  endpointLabel,
  buttonLabel,
  defaultAmountKes,
  refPrefix,
  icon: Icon,
  variant,
  onSubmit,
}: TransferActionCardProps) {
  const [phone, setPhone] = useState('254712345678');
  const [amountKes, setAmountKes] = useState(defaultAmountKes);
  const [reference, setReference] = useState(() => `${refPrefix}-${Date.now().toString().slice(-6)}`);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await onSubmit({
        phone,
        amountMinor: Math.round(Number(amountKes) * 100),
        reference,
      });
      setReference(`${refPrefix}-${Date.now().toString().slice(-6)}`);
    } finally {
      setSubmitting(false);
    }
  };

  const buttonClasses =
    variant === 'emerald'
      ? 'bg-emerald-700 hover:bg-emerald-800 text-white'
      : 'bg-amber-600 hover:bg-amber-700 text-white';

  const iconClasses = variant === 'emerald' ? 'text-emerald-700' : 'text-amber-600';

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-xl bg-white border border-stone-200 p-5 space-y-4 shadow-2xs"
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Icon className={`h-4 w-4 ${iconClasses}`} />
          <h3 className="text-sm font-semibold text-stone-900">{title}</h3>
        </div>
        <span className="text-[11px] font-mono text-stone-400">{endpointLabel}</span>
      </div>

      <div className="grid grid-cols-3 gap-3">
        <div>
          <label className="block text-[11px] font-medium text-stone-600 mb-1">MSISDN</label>
          <input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            className="w-full rounded-lg bg-stone-50 border border-stone-300 px-3 py-2 text-xs font-mono text-stone-900 focus:outline-none focus:border-emerald-700 focus:bg-white"
            required
          />
        </div>
        <div>
          <label className="block text-[11px] font-medium text-stone-600 mb-1">Amount (KES)</label>
          <input
            type="number"
            min="1"
            value={amountKes}
            onChange={(e) => setAmountKes(e.target.value)}
            className="w-full rounded-lg bg-stone-50 border border-stone-300 px-3 py-2 text-xs font-mono text-stone-900 focus:outline-none focus:border-emerald-700 focus:bg-white"
            required
          />
        </div>
        <div>
          <label className="block text-[11px] font-medium text-stone-600 mb-1">Reference</label>
          <input
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            className="w-full rounded-lg bg-stone-50 border border-stone-300 px-3 py-2 text-xs font-mono text-stone-900 focus:outline-none focus:border-emerald-700 focus:bg-white"
            required
          />
        </div>
      </div>

      <button
        type="submit"
        disabled={submitting}
        className={`w-full rounded-lg font-semibold text-xs py-2.5 transition disabled:opacity-50 ${buttonClasses}`}
      >
        {submitting ? 'Processing…' : buttonLabel}
      </button>
    </form>
  );
}
