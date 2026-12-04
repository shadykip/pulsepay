import {
  AlertTriangle,
  ArrowLeftRight,
  BookOpen,
  ExternalLink,
  LayoutDashboard,
  Radio,
  ShieldCheck,
} from 'lucide-react';
import { formatKes, type TrialSummary } from '../types/pulsepay';

interface SidebarProps {
  merchantId: string;
  onMerchantChange: (id: string) => void;
  trial: TrialSummary | null;
  activeSection: string;
  onSelectSection: (section: string) => void;
}

const NAV_ITEMS = [
  { id: 'overview', label: 'Operations Overview', icon: LayoutDashboard, href: '#overview' },
  { id: 'transfers', label: 'M-Pesa Pay-In & B2C', icon: ArrowLeftRight, href: '#transfers' },
  { id: 'ledger', label: 'Double-Entry Ledger', icon: BookOpen, href: '#ledger' },
  { id: 'webhooks', label: 'Webhooks & DLQ', icon: Radio, href: '#webhooks' },
];

export function Sidebar({
  merchantId,
  onMerchantChange,
  trial,
  activeSection,
  onSelectSection,
}: SidebarProps) {
  return (
    <aside className="fixed top-0 left-0 bottom-0 w-68 bg-white border-r border-stone-200 flex flex-col justify-between z-30">
      {/* Brand Masthead (aligns cleanly with 64px topbar height) */}
      <div>
        <div className="h-16 px-5 border-b border-stone-200 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-xl bg-gradient-to-br from-emerald-700 to-emerald-900 text-white flex items-center justify-center shadow-xs ring-1 ring-emerald-900/10">
              <svg
                viewBox="0 0 24 24"
                className="h-5 w-5 fill-none stroke-current"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M3 12h4l3-7 4 14 3-7h4" />
              </svg>
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <span className="font-extrabold text-base tracking-tight text-stone-900">
                  PulsePay
                </span>
                <span className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.2 text-[9px] font-bold uppercase tracking-wider text-emerald-800">
                  Core
                </span>
              </div>
              <p className="text-[11px] font-medium text-stone-500">
                Treasury &amp; Settlement Engine
              </p>
            </div>
          </div>
        </div>

        <div className="p-4 space-y-5 overflow-y-auto">
          {/* Primary Section Navigation */}
          <nav className="space-y-1">
            <p className="px-2.5 text-[10px] font-bold uppercase tracking-wider text-stone-400 mb-1.5">
              Console Modules
            </p>
            {NAV_ITEMS.map(({ id, label, icon: Icon, href }) => {
              const active = activeSection === id;
              return (
                <a
                  key={id}
                  href={href}
                  onClick={() => onSelectSection(id)}
                  className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-semibold transition ${
                    active
                      ? 'bg-emerald-50 text-emerald-900 border border-emerald-200/80 shadow-2xs'
                      : 'text-stone-600 hover:bg-stone-100 hover:text-stone-900 border border-transparent'
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 shrink-0 ${
                      active ? 'text-emerald-700' : 'text-stone-400'
                    }`}
                  />
                  <span>{label}</span>
                </a>
              );
            })}
          </nav>

          {/* Active Merchant Context */}
          <div className="space-y-1.5 pt-2 border-t border-stone-100">
            <label className="px-1 text-[10px] font-bold uppercase tracking-wider text-stone-400">
              Active Merchant UUID
            </label>
            <input
              value={merchantId}
              onChange={(e) => onMerchantChange(e.target.value)}
              className="w-full rounded-lg bg-stone-50 border border-stone-300 px-2.5 py-2 text-[11px] font-mono text-stone-800 focus:outline-none focus:border-emerald-700 focus:bg-white"
            />
          </div>

          {/* Global Trial Balance Snapshot */}
          <div className="rounded-xl bg-stone-50 border border-stone-200 p-3.5 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-stone-700">Global Trial Balance</span>
              {trial?.balanced ? (
                <span className="inline-flex items-center gap-1 text-emerald-700 font-bold text-[11px]">
                  <ShieldCheck className="h-3.5 w-3.5" /> Exact
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-rose-700 font-bold text-[11px]">
                  <AlertTriangle className="h-3.5 w-3.5" /> Alert
                </span>
              )}
            </div>
            <div className="flex justify-between text-[11px] font-mono text-stone-600">
              <span>Debits</span>
              <span className="font-semibold text-stone-800">
                {formatKes(trial?.global_debits_minor ?? 0)}
              </span>
            </div>
            <div className="flex justify-between text-[11px] font-mono text-stone-600">
              <span>Credits</span>
              <span className="font-semibold text-stone-800">
                {formatKes(trial?.global_credits_minor ?? 0)}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Observability Links */}
      <div className="p-4 border-t border-stone-200 bg-stone-50/70 space-y-2">
        <a
          href="http://localhost:3001"
          target="_blank"
          rel="noreferrer"
          className="flex items-center justify-between w-full rounded-lg bg-white hover:bg-emerald-50 border border-stone-200 hover:border-emerald-200 px-3 py-2 text-xs font-semibold text-stone-800 transition"
        >
          <span>Grafana Dashboard</span>
          <ExternalLink className="h-3.5 w-3.5 text-emerald-700" />
        </a>
        <a
          href="http://localhost:9090"
          target="_blank"
          rel="noreferrer"
          className="flex items-center justify-between w-full rounded-lg bg-white hover:bg-stone-100 border border-stone-200 px-3 py-2 text-xs font-medium text-stone-600 transition"
        >
          <span>Prometheus Metrics</span>
          <ExternalLink className="h-3.5 w-3.5 text-stone-400" />
        </a>
        <p className="text-[10px] text-center text-stone-400 pt-1">
          PulsePay v1.4.0 &bull; Double-Entry Engine
        </p>
      </div>
    </aside>
  );
}
