import { Link } from 'react-router'
import { useBackend } from '../../../app/backend/backendContext.ts'
import { Card } from '../../../components/ui/Card.tsx'
import { ErrorState, Loading } from '../../../components/ui/StateViews.tsx'
import { useAsync } from '../../../hooks/useAsync.ts'
import { formatNumber } from '../../../utils/format.ts'

const LINK = 'rounded text-xs font-semibold text-blue-700 hover:underline'

function Counts({ title, items }: { title: string; items: [string, number | null][] }) {
  return (
    <div>
      <h3 className="mb-2 text-xs font-semibold text-slate-600">{title}</h3>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {items.flatMap(([label, count]) => count === null ? [] : [(
          <div key={label} className="rounded-lg border border-slate-200 p-3">
            <dt className="text-xs font-medium text-slate-500">{label}</dt>
            <dd className="text-2xl font-semibold text-slate-900">{formatNumber(count)}</dd>
          </div>
        )])}
      </dl>
    </div>
  )
}

/** Booking and trip counts from the saved records, defined as on the dispatch board. */
export function DispatchMonitoring({ refreshToken }: { refreshToken: number }) {
  const load = useBackend().data.loadDispatchSummary!
  const { data, error, loading, reload } = useAsync('dispatch-summary', load, refreshToken)

  return (
    <Card
      title="Dispatch monitoring" description="Counted from the demo records saved in this browser, any date"
      action={<span className="flex gap-3"><Link to="/dispatch" className={LINK}>Dispatch board</Link><Link to="/dispatch/history" className={LINK}>Trip history</Link></span>}
    >
      {loading && !data && !error && <Loading />}
      {error && <ErrorState message={error} onRetry={reload} />}
      {data && !error && (
        <div className="space-y-4">
          <Counts title="Now" items={[
            ['Unassigned bookings', data.unassigned], ['Ready to assign', data.ready], ['On payment hold', data.held],
            ['Active trips', data.active], ['Needs review', data.needsReview],
          ]} />
          <Counts title="Closed trips" items={[['Completed trips', data.completed], ['Cancelled trips', data.cancelled], ['No-show trips', data.noShow]]} />
        </div>
      )}
    </Card>
  )
}
