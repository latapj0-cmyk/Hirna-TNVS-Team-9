import { Link } from 'react-router'
import { useBackend } from '../../../app/backend/backendContext.ts'
import { Can } from '../../../app/guards.tsx'
import { Card } from '../../../components/ui/Card.tsx'
import { EmptyState, ErrorState, Loading } from '../../../components/ui/StateViews.tsx'
import { StatusBadge, type Tone } from '../../../components/ui/StatusBadge.tsx'
import { useAsync } from '../../../hooks/useAsync.ts'
import { formatNumber } from '../../../utils/format.ts'
import { MIN_ISSUE_RECORDS, STOCK_LOOKBACK_DAYS, STOCK_WARNING_DAYS, type StockRisk } from '../logic.ts'
import { MaintenanceMilestones } from './MaintenanceMilestones.tsx'

const LEVELS: Record<StockRisk['level'], { tone: Tone; label: string }> = {
  at_threshold: { tone: 'bad', label: 'At or below threshold' },
  at_risk: { tone: 'warn', label: 'At risk' },
  insufficient_data: { tone: 'neutral', label: 'Insufficient data' },
  ok: { tone: 'good', label: 'No warning' },
}

function StockOutRisk({ refreshToken }: { refreshToken: number }) {
  const { loadStockRisks } = useBackend().data
  const { data, error, loading, reload } = useAsync('stock-risk', loadStockRisks, refreshToken)
  const flagged = data?.filter((risk) => risk.level !== 'ok') ?? []

  return (
    <div className="min-w-0">
      <h3 className="text-sm font-semibold text-slate-700">Spare-part stock-out risk</h3>
      {loading && !data && <Loading />}
      {error && <ErrorState message={error} onRetry={reload} />}
      {data && data.length === 0 && <EmptyState message="No inventory items recorded." />}
      {data && data.length > 0 && flagged.length === 0 && <EmptyState message="No items meet the warning rule." />}
      <ul className="divide-y divide-slate-100">
        {flagged.slice(0, 8).map((risk) => (
          <li key={risk.item.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <div>
              <p>{risk.item.sku} · {risk.item.name}</p>
              <p className="text-xs text-slate-500">
                {formatNumber(risk.item.quantity_on_hand)} on hand, threshold {formatNumber(risk.item.reorder_threshold)}; {formatNumber(risk.issuedQuantity)} issued in {risk.issueRecords} records
                {risk.level === 'at_risk' && `; about ${risk.daysToThreshold} days to threshold`}
              </p>
            </div>
            <StatusBadge {...LEVELS[risk.level]} />
          </li>
        ))}
      </ul>
      {flagged.length > 8 && <p className="text-xs text-slate-500">Showing 8 of {flagged.length} flagged items.</p>}
      <Link to="/queues/low-stock" className="mt-2 inline-block rounded text-sm font-medium text-blue-700 hover:underline">Open low-stock queue →</Link>
      <p className="mt-2 text-xs text-slate-500">
        Rule: warn when stock is at or below its threshold, or when the average daily requisition issue over the last {STOCK_LOOKBACK_DAYS} days would reach it within {STOCK_WARNING_DAYS} days. Needs {MIN_ISSUE_RECORDS}+ issue records. Source: inventory items and stock movements. Limitation: ignores seasonality, returns and incoming deliveries, and understates usage when history is shorter than {STOCK_LOOKBACK_DAYS} days; this is not a forecast model.
      </p>
    </div>
  )
}

export function InsightsCard({ refreshToken }: { refreshToken: number }) {
  return (
    <Card title="Predictive insights (rule-based)" description="Explainable rules over recorded data, with their limitations">
      <div className="grid gap-6 lg:grid-cols-[repeat(auto-fit,minmax(20rem,1fr))]">
        <Can permission="inventory.manage"><StockOutRisk refreshToken={refreshToken} /></Can>
        <Can permission="fleet.read"><MaintenanceMilestones refreshToken={refreshToken} /></Can>
      </div>
    </Card>
  )
}
