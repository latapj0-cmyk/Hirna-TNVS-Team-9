import { Link } from 'react-router'
import { useBackend } from '../../../app/backend/backendContext.ts'
import { Button } from '../../../components/ui/Button.tsx'
import { Icon } from '../../../components/ui/Icon.tsx'
import { useAsync } from '../../../hooks/useAsync.ts'
import { formatNumber } from '../../../utils/format.ts'
import { QUEUE_ICONS } from '../queueIcons.ts'
import type { Queue } from '../queues.ts'

export function KpiCard({ queue, refreshToken }: { queue: Queue; refreshToken: number }) {
  const { metrics } = useBackend().data
  const { data, error, loading, reload } = useAsync(queue.key, metrics[queue.key], refreshToken)

  return (
    <div className="flex flex-col rounded-xl border border-slate-200 bg-white shadow-card transition-colors hover:border-slate-300">
      <Link to={`/queues/${queue.key}`} className="group flex flex-1 flex-col rounded-xl p-4">
        <span className="flex items-start justify-between gap-2">
          <span className="text-sm font-medium text-slate-600">{queue.kpiLabel}</span>
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
            <Icon name={QUEUE_ICONS[queue.key]} />
          </span>
        </span>
        <span className="mt-1 text-3xl font-semibold tracking-tight" aria-busy={loading}>{data === undefined ? '—' : formatNumber(data)}</span>
        <span className="mt-1 text-xs text-slate-500">{loading ? 'Loading…' : data === 0 ? queue.empty : queue.hint}</span>
        <span className="mt-auto flex items-center gap-1 pt-3 text-xs font-semibold text-blue-700 group-hover:underline">
          Open queue <Icon name="chevron" className="size-3" />
        </span>
      </Link>
      {error && (
        <div role="alert" className="rounded-b-xl border-t border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-800">
          <p className="break-words">Could not load: {error}</p>
          <Button variant="secondary" className="mt-1" onClick={reload}>Retry</Button>
        </div>
      )}
    </div>
  )
}
