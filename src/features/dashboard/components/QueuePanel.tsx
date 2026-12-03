import { useRef, useState } from 'react'
import { useBackend } from '../../../app/backend/backendContext.ts'
import { Button } from '../../../components/ui/Button.tsx'
import { DataTable } from '../../../components/ui/DataTable.tsx'
import { Icon } from '../../../components/ui/Icon.tsx'
import { EmptyState, ErrorState, Loading } from '../../../components/ui/StateViews.tsx'
import { StatusBadge } from '../../../components/ui/StatusBadge.tsx'
import { useAsync } from '../../../hooks/useAsync.ts'
import type { Queue } from '../queues.ts'
import { cellTone } from '../tones.ts'
import { RecordInspector } from './RecordInspector.tsx'

const renderCell = (column: string, value: string) =>
  column === 'Status' || column === 'State' ? <StatusBadge tone={cellTone(value)} label={value} /> : value

/** One read-only queue: searchable table (65%) beside a record summary (35%). */
export function QueuePanel({ queue }: { queue: Queue }) {
  const { queues } = useBackend().data
  const { data, error, loading, reload } = useAsync(queue.key, queues[queue.key])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const inspector = useRef<HTMLDivElement>(null)
  const selected = data?.rows.find((row) => row.id === selectedId)

  return (
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,65fr)_minmax(0,35fr)]">
      <section aria-label={queue.title} className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold">{queue.title}</h2>
            <p className="text-xs text-slate-500">Read-only · {queue.hint}</p>
          </div>
          <Button variant="secondary" onClick={reload} disabled={loading}>
            <Icon name="refresh" />
            Refresh
          </Button>
        </header>
        {loading && !data && <div className="px-4"><Loading /></div>}
        {error && <div className="px-4"><ErrorState message={error} onRetry={reload} /></div>}
        {data && data.rows.length === 0 && <EmptyState message={queue.empty} />}
        {data && data.rows.length > 0 && (
          <DataTable
            caption={queue.title}
            columns={data.columns}
            rows={data.rows}
            total={data.total}
            selectedId={selectedId}
            renderCell={renderCell}
            onSelect={(row) => {
              setSelectedId(row.id)
              // Below the two-column breakpoint the summary sits under the table.
              if (!window.matchMedia('(min-width: 80rem)').matches) inspector.current?.scrollIntoView({ block: 'nearest' })
            }}
          />
        )}
      </section>
      <RecordInspector ref={inspector} columns={data?.columns ?? []} row={selected} onClear={() => setSelectedId(null)} />
    </div>
  )
}
