import { useState } from 'react'
import { useBackend } from '../../../app/backend/backendContext.ts'
import { Card } from '../../../components/ui/Card.tsx'
import { TextField } from '../../../components/ui/Field.tsx'
import { EmptyState, ErrorState, Loading } from '../../../components/ui/StateViews.tsx'
import { useAsync } from '../../../hooks/useAsync.ts'
import { addDays, formatDate, manilaDate } from '../../../utils/datetime.ts'
import { formatNumber, formatPhp } from '../../../utils/format.ts'
import { BarChart } from './BarChart.tsx'

const MAX_DAYS = 366

export function TrendCard({ refreshToken }: { refreshToken: number }) {
  const { loadTrend, loadDispatchSummary } = useBackend().data
  const [to, setTo] = useState(() => manilaDate(new Date()))
  const [from, setFrom] = useState(() => addDays(manilaDate(new Date()), -29))
  const valid = from !== '' && to !== '' && from <= to && addDays(from, MAX_DAYS) > to
  const { data, error, loading, reload } = useAsync(
    `${from}:${to}`,
    () => (valid ? loadTrend(from, to) : Promise.resolve([])),
    refreshToken,
  )

  // Only where the records are local: completed trips that cannot be placed on a day.
  const { data: summary } = useAsync('trend-undated', async () => (loadDispatchSummary ? await loadDispatchSummary() : null), refreshToken)
  const local = loadDispatchSummary !== undefined
  const undated = summary?.undated ?? 0

  const rides = data?.reduce((sum, point) => sum + point.rides, 0) ?? 0
  const revenue = (data?.reduce((sum, point) => sum + Math.round((point.revenue ?? 0) * 100), 0) ?? 0) / 100

  return (
    <Card title={local ? 'Completed rides' : 'Completed rides and gross revenue'} description="Daily totals for the selected period, Asia/Manila">
      <div className="mb-4 flex flex-wrap gap-3">
        <TextField label="From" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        <TextField label="To" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
      </div>
      {!valid && <EmptyState message="Choose a start date on or before the end date, spanning at most one year." />}
      {valid && loading && !data && <Loading />}
      {valid && error && <ErrorState message={error} onRetry={reload} />}
      {valid && data && rides === 0 && <EmptyState message="No completed trips in this period." />}
      {valid && data && rides > 0 && (
        <div className="space-y-4">
          <div className={`grid gap-6 ${local ? '' : 'lg:grid-cols-2'}`}>
          <BarChart title="Completed rides" summary={`${formatNumber(rides)} total`} bars={data.map((p) => ({ label: formatDate(p.date), value: p.rides, display: `${p.rides} rides` }))} />
          {!local && <BarChart title="Gross revenue (₱)" summary={`${formatPhp(revenue)} total`} bars={data.map((p) => ({ label: formatDate(p.date), value: p.revenue ?? 0, display: formatPhp(p.revenue ?? 0) }))} />}
          </div>
          <details className="text-sm">
            <summary className="cursor-pointer rounded font-medium text-blue-700">View as table</summary>
            <div className="max-h-64 overflow-auto">
              <table className="mt-2 w-full text-left tabular-nums [&_td]:py-1.5 [&_td]:pr-3 [&_th]:py-1.5 [&_th]:pr-3 [&_th]:text-xs [&_th]:text-slate-600">
                <thead><tr><th scope="col">Date</th><th scope="col">Rides</th>{!local && <th scope="col">Gross revenue</th>}</tr></thead>
                <tbody>
                  {data.map((p) => (
                    <tr key={p.date} className="border-t border-slate-100"><td>{formatDate(p.date)}</td><td>{p.rides}</td>{!local && <td>{formatPhp(p.revenue ?? 0)}</td>}</tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </div>
      )}
      {undated > 0 && (
        <p className="mt-4 text-xs text-amber-800">
          {undated === 1 ? '1 completed trip has' : `${formatNumber(undated)} completed trips have`} no recorded completion date and {undated === 1 ? 'is' : 'are'} not charted, whatever period is chosen.
        </p>
      )}
      <p className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-500">
        {local
          ? 'Source: demo trips saved in this browser, by Manila completion date. Gross revenue is not shown: settlements in demo mode are simulated.'
          : 'Source: trips by Manila completion date. Rides count every completed trip; gross revenue sums the final fare of settled trips only, so trips awaiting payment add no revenue yet.'}
      </p>
    </Card>
  )
}
