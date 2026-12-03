// Read-only service and odometer history. Callers add anything beyond the common fields.
import type { ReactNode } from 'react'
import { formatDate, manilaDate } from '../../utils/datetime.ts'
import { formatNumber, humanize } from '../../utils/format.ts'
import type { MaintenanceRecord, OdometerLog } from './types.ts'

type Entry = Pick<MaintenanceRecord, 'id' | 'service_type' | 'service_category' | 'performed_at' | 'odometer_km' | 'next_service_due_km'>

export function ServiceHistory<Row extends Entry>({ records, extra }: { records: Row[]; extra?: (record: Row) => ReactNode }) {
  if (records.length === 0) return <p className="text-sm text-slate-500">No maintenance records.</p>
  return (
    <ul className="divide-y divide-slate-100">
      {[...records].sort((a, b) => b.performed_at.localeCompare(a.performed_at)).map((r) => (
        <li key={r.id} className="py-2 first:pt-0 last:pb-0">
          <p className="text-sm font-medium">{r.service_type}</p>
          <p className="text-xs text-slate-500">
            {formatDate(manilaDate(r.performed_at))} · {humanize(r.service_category ?? 'unclassified')} · {formatNumber(r.odometer_km)} km
            {r.next_service_due_km !== null && ` · next due ${formatNumber(r.next_service_due_km)} km`}
          </p>
          {extra?.(r)}
        </li>
      ))}
    </ul>
  )
}

/** Newest first. */
export function OdometerHistory({ logs }: { logs: OdometerLog[] }) {
  if (logs.length === 0) return <p className="text-sm text-slate-500">No changes recorded.</p>
  return (
    <ul className="divide-y divide-slate-100 text-sm">
      {[...logs].reverse().map((log) => (
        <li key={log.id} className="py-2 first:pt-0 last:pb-0">
          {formatNumber(log.previous_km)} → {formatNumber(log.new_km)} km
          <span className="block text-xs text-slate-500">{formatDate(manilaDate(log.recorded_at))} · {log.source}</span>
        </li>
      ))}
    </ul>
  )
}
