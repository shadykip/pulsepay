import { formatKes, type LedgerEntry } from '../types/pulsepay';

interface LedgerTableProps {
  entries: LedgerEntry[];
}

export function LedgerTable({ entries }: LedgerTableProps) {
  return (
    <section className="rounded-xl bg-white border border-stone-200 overflow-hidden shadow-2xs">
      <div className="px-5 py-4 border-b border-stone-200 flex items-center justify-between">
        <h3 className="text-sm font-semibold text-stone-900">Immutable Double-Entry Ledger Statement</h3>
        <span className="text-xs text-stone-500">Latest 20 journal postings</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-stone-50 text-stone-500 uppercase text-[11px] border-b border-stone-200">
            <tr>
              <th className="px-4 py-3">Timestamp</th>
              <th className="px-4 py-3">Type</th>
              <th className="px-4 py-3">Reference</th>
              <th className="px-4 py-3">Provider / Receipt</th>
              <th className="px-4 py-3">Account</th>
              <th className="px-4 py-3">Direction</th>
              <th className="px-4 py-3 text-right">Amount</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100 font-mono">
            {entries.map((entry) => (
              <tr key={entry.entry_id} className="hover:bg-stone-50/80">
                <td className="px-4 py-2.5 text-stone-500">
                  {new Date(entry.created_at).toLocaleTimeString()}
                </td>
                <td className="px-4 py-2.5 text-stone-800">{entry.entry_type}</td>
                <td className="px-4 py-2.5 text-stone-700">{entry.external_reference ?? '—'}</td>
                <td className="px-4 py-2.5 text-stone-500">
                  {entry.provider ?? 'DIRECT'}
                  {entry.provider_receipt ? ` (${entry.provider_receipt})` : ''}
                </td>
                <td className="px-4 py-2.5 text-stone-700">{entry.account_type}</td>
                <td className="px-4 py-2.5">
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                      entry.direction === 'CREDIT'
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-amber-50 text-amber-800 border border-amber-200'
                    }`}
                  >
                    {entry.direction}
                  </span>
                </td>
                <td className="px-4 py-2.5 text-right font-semibold text-stone-900">
                  {formatKes(entry.amount_minor)}
                </td>
              </tr>
            ))}
            {entries.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-6 text-center text-stone-400 font-sans">
                  No ledger entries recorded yet for this merchant.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
