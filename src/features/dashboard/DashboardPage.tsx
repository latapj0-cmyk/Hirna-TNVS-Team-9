import { useState } from 'react'
import { useProfile } from '../../app/authContext.ts'
import { useBackend } from '../../app/backend/backendContext.ts'
import { Can } from '../../app/guards.tsx'
import { Button } from '../../components/ui/Button.tsx'
import { Card } from '../../components/ui/Card.tsx'
import { Icon } from '../../components/ui/Icon.tsx'
import { PageHeader } from '../../components/ui/PageHeader.tsx'
import { StatusBadge } from '../../components/ui/StatusBadge.tsx'
import { canAny, canViewDispatch } from '../../lib/permissions/permissions.ts'
import { formatDateTime } from '../../utils/datetime.ts'
import { DispatchMonitoring } from './components/DispatchMonitoring.tsx'
import { InsightsCard } from './components/InsightsCard.tsx'
import { IntegrationHealth } from './components/IntegrationHealth.tsx'
import { KpiCard } from './components/KpiCard.tsx'
import { TrendCard } from './components/TrendCard.tsx'
import { dashboardGaps } from './coverage.ts'
import { queuesFor } from './queues.ts'

export function DashboardPage() {
  const { role } = useProfile()
  const [refresh, setRefresh] = useState(() => ({ token: 0, at: new Date() }))
  const backend = useBackend()
  const records = backend.records !== null
  const gaps = dashboardGaps(role, records)

  return (
    <>
      <PageHeader
        title={role === 'administrator' ? 'Administrator Dashboard' : 'Operations Dashboard'}
        description="Operational queues, exceptions and trends for your role."
        status={`Last refresh requested ${formatDateTime(refresh.at)} (Asia/Manila)`}
        action={(
          <Button onClick={() => setRefresh((r) => ({ token: r.token + 1, at: new Date() }))}>
            <Icon name="refresh" />
            Refresh
          </Button>
        )}
      />

      <section aria-labelledby="overview-heading">
        <h2 id="overview-heading" className="mb-2 text-xs font-semibold tracking-wider text-slate-500 uppercase">Operational overview</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {queuesFor(role, records).map((queue) => <KpiCard key={queue.key} queue={queue} refreshToken={refresh.token} />)}
        </div>
      </section>

      <div className="mt-5 space-y-4">
        {backend.data.loadDispatchSummary && canViewDispatch(role) && <DispatchMonitoring refreshToken={refresh.token} />}
        {canAny(role, ['reports.read', 'dispatch.manage']) && <TrendCard refreshToken={refresh.token} />}
        {canAny(role, ['inventory.manage', 'fleet.read']) && <InsightsCard refreshToken={refresh.token} />}
        <Can permission="integrations.read"><IntegrationHealth refreshToken={refresh.token} /></Can>

        {gaps.length > 0 && (
          <Card title="Not yet on this dashboard" description="No data source is connected for these, so no figures are shown." action={<StatusBadge tone="neutral" label="Planned" />}>
            <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
              {gaps.map((gap) => (
                <div key={gap.area}>
                  <dt className="text-sm font-medium text-slate-700">{gap.area}</dt>
                  <dd className="text-xs text-slate-500">{gap.detail}</dd>
                </div>
              ))}
            </dl>
          </Card>
        )}
      </div>
    </>
  )
}
