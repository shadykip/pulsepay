import { RotateCcw } from 'lucide-react';
import type { DeliveryRow } from '../types/pulsepay';

interface WebhookAuditTableProps {
  deliveries: DeliveryRow[];
  onReplay: (deliveryId: string) => Promise<void>;
}

export function WebhookAuditTable({ deliveries, onReplay }: WebhookAuditTableProps) {
  return (
    <section className="rounded-xl bg-white border border-stone-200 overflow-hidden shadow-2xs">
      <div className="px-5 py-4 border-b border-stone-200 flex items-center justify-between">
        <h3 className="text-sm font-semibold text-stone-900">Webhook Dispatch &amp; DLQ Audit</h3>
        <span className="text-xs text-stone-500">Go Kafka Consumer + BullMQ Retries</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-stone-50 text-stone-500 uppercase text-[11px] border-b border-stone-200">
            <tr>
              <th className="px-4 py-3">Delivery ID</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Attempts</th>
              <th className="px-4 py-3">HTTP</th>
              <th className="px-4 py-3">Last Error</th>
              <th className="px-4 py-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100 font-mono">
            {deliveries.slice(0, 15).map((d) => (
              <tr key={d.id} className="hover:bg-stone-50/80">
                <td className="px-4 py-2.5 text-stone-700">{d.id.slice(0, 13)}…</td>
                <td className="px-4 py-2.5">
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                      d.status === 'DELIVERED'
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-rose-50 text-rose-700 border border-rose-200'
                    }`}
                  >
                    {d.status}
                  </span>
                </td>
                <td className="px-4 py-2.5 text-stone-700">{d.attempt_count}</td>
                <td className="px-4 py-2.5 text-stone-700">{d.response_status ?? '—'}</td>
                <td className="px-4 py-2.5 text-stone-500 truncate max-w-xs">{d.last_error ?? '—'}</td>
                <td className="px-4 py-2.5 text-right">
                  {d.status !== 'DELIVERED' && (
                    <button
                      onClick={() => onReplay(d.id)}
                      className="inline-flex items-center gap-1 rounded-md bg-amber-50 hover:bg-amber-100 border border-amber-200 px-2.5 py-1 text-[11px] font-semibold text-amber-800 font-sans transition"
                    >
                      <RotateCcw className="h-3 w-3" /> Replay
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
