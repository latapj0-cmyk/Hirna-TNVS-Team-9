import { useBackend } from '../../../app/backend/backendContext.ts'
import { EmptyState, ErrorState, Loading } from '../../../components/ui/StateViews.tsx'
import { StatusBadge, type Tone } from '../../../components/ui/StatusBadge.tsx'
import { useAsync } from '../../../hooks/useAsync.ts'
import { formatNumber } from '../../../utils/format.ts'
import type { Milestone } from '../maintenance.ts'

const STATUSES: Record<Milestone['status'], { tone: Tone; label: string }> = {
  overdue: { tone: 'bad', label: 'Overdue' },
  upcoming: { tone: 'warn', label: 'Upcoming' },
  insufficient_data: { tone: 'neutral', label: 'Insufficient data' },
}

function detail(item: Milestone): string {
  const current = `Current ${formatNumber(item.vehicle.current_odometer_km)} km`
  if (item.status === 'insufficient_data') return `${current} · ${item.reason}`
  const remaining = item.remainingKm < 0
    ? `${formatNumber(-item.remainingKm)} km past due`
    : `${formatNumber(item.remainingKm)} km remaining`
  const basis = item.basis === 'recorded_due' ? 'recorded due reading' : 'configured interval'
  return `${current} · next due ${formatNumber(item.nextDueKm)} km (${basis}) · ${remaining}`
}

export function MaintenanceMilestones({ refreshToken }: { refreshToken: number }) {
  const { loadMaintenanceMilestones } = useBackend().data
  const { data, error, loading, reload } = useAsync('maintenance', loadMaintenanceMilestones, refreshToken)

  return (
    <div className="min-w-0">
      <h3 className="text-sm font-semibold text-slate-700">Preventive-maintenance milestones</h3>
      {loading && !data && <Loading />}
      {error && <ErrorState message={error} onRetry={reload} />}
      {data && data.length === 0 && <EmptyState message="No vehicles recorded." />}
      {data && data.length > 0 && (
        <ul className="max-h-72 divide-y divide-slate-100 overflow-y-auto pr-1" tabIndex={0} aria-label="Maintenance milestones by vehicle">
          {data.map((item) => (
            <li key={item.vehicle.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <div>
                <p>{item.vehicle.vehicle_code} · {item.vehicle.plate_number}</p>
                <p className="text-xs text-slate-500">{detail(item)}</p>
              </div>
              <StatusBadge {...STATUSES[item.status]} />
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-xs text-slate-500">
        Rule: next due is the reading recorded at the last verified preventive service, otherwise the verified last service odometer plus the verified interval. Unverified data is ignored. Overdue when the current odometer reaches it. Source: vehicles and maintenance records. Limitation: distance only (no time-based schedule), and the odometer is only as current as the last recorded reading.
      </p>
    </div>
  )
}
