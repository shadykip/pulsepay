import { RefreshCw, ShieldCheck, AlertTriangle, ExternalLink } from 'lucide-react';
import type { TrialSummary } from '../types/pulsepay';

interface TopbarProps {
  activeSection: string;
  loading: boolean;
  trial: TrialSummary | null;
  onRefresh: () => void;
}

const SECTION_META: Record<string, { title: string; subtitle: string }> = {
  overview: {
    title: 'Settlement & Disbursement Console',
    subtitle: 'Real-time double-entry ledger, M-Pesa Daraja orchestration, and webhook delivery ops',
  },
  transfers: {
    title: 'M-Pesa Pay-In & B2C Disbursements',
    subtitle: 'Idempotent STK Push collections and overdraft-protected B2C payouts',
  },
  ledger: {
    title: 'Immutable Double-Entry Ledger',
    subtitle: 'Append-only journal postings across CLEARING, MERCHANT_PAYABLE, and PLATFORM_REVENUE',
  },
  webhooks: {
    title: 'Webhook Dispatch & DLQ Audit',
    subtitle: 'Partition-ordered Go Kafka consumer deliveries and BullMQ dead-letter replay',
  },
};

export function Topbar({ activeSection, loading, trial, onRefresh }: TopbarProps) {
  const meta = SECTION_META[activeSection] ?? SECTION_META.overview;

  return (
    <header className="fixed top-0 left-68 right-0 h-16 bg-white/95 backdrop-blur-xs border-b border-stone-200 px-6 lg:px-8 flex items-center justify-between z-20">
      <div className="min-w-0">
        <div className="flex items-center gap-2.5">
          <h2 className="text-base font-bold tracking-tight text-stone-900 truncate">
            {meta.title}
          </h2>
          <span className="hidden sm:inline-flex items-center rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-800">
            Daraja Sandbox
          </span>
        </div>
        <p className="text-[11px] text-stone-500 truncate hidden md:block">{meta.subtitle}</p>
      </div>

      <div className="flex items-center gap-2.5 shrink-0">
        <div
          className={`hidden sm:inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold ${
            trial?.balanced
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          {trial?.balanced ? (
            <>
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-700" />
              <span>Ledger Balanced</span>
            </>
          ) : (
            <>
              <AlertTriangle className="h-3.5 w-3.5 text-rose-700" />
              <span>Ledger Check</span>
            </>
          )}
        </div>

        <a
          href="http://localhost:3001"
          target="_blank"
          rel="noreferrer"
          className="hidden lg:inline-flex items-center gap-1.5 rounded-lg bg-stone-100 hover:bg-stone-200/80 border border-stone-200 px-3 py-1.5 text-xs font-semibold text-stone-700 transition"
        >
          <span>Grafana</span>
          <ExternalLink className="h-3 w-3 text-emerald-700" />
        </a>

        <button
          onClick={onRefresh}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 px-3.5 py-1.5 text-xs font-semibold text-white shadow-2xs transition"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Sync</span>
        </button>
      </div>
    </header>
  );
}
