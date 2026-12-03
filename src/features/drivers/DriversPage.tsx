import { Link, useNavigate } from 'react-router'
import { useBackend } from '../../app/backend/backendContext.ts'
import { Can } from '../../app/guards.tsx'
import { DataTable } from '../../components/ui/DataTable.tsx'
import { PageHeader } from '../../components/ui/PageHeader.tsx'
import { EmptyState } from '../../components/ui/StateViews.tsx'
import { StatusBadge } from '../../components/ui/StatusBadge.tsx'
import { Tabs } from '../../components/ui/Tabs.tsx'
import { useAsync } from '../../hooks/useAsync.ts'
import type { Outcome } from '../../lib/compliance.ts'
import { formatDate } from '../../utils/datetime.ts'
import { humanize } from '../../utils/format.ts'
import { LinkButton, LoadState, ReadOnlyNote, ResetDemoData } from '../records/shared.tsx'
import { OUTCOME_TONES } from '../records/tones.ts'
import { ELIGIBILITY_LABELS, fullName } from './rules.ts'
import { driverStatusTone } from './tones.ts'
import type { DriverStatus } from '../../types/database.ts'

const COLUMNS = ['Code', 'Name', 'Status', 'Eligibility', 'LTO license valid until']

const ELIGIBILITY_TONE = Object.fromEntries(
  (Object.keys(ELIGIBILITY_LABELS) as Outcome[]).map((key) => [ELIGIBILITY_LABELS[key], OUTCOME_TONES[key]]),
)

export function DriversPage() {
  const repository = useBackend().records?.drivers
  const navigate = useNavigate()
  const { data, error, loading, reload } = useAsync('driver-directory', () => repository!.list())

  const rows = (data ?? []).map((driver) => ({
    id: driver.id,
    cells: [driver.driver_code, fullName(driver), humanize(driver.status), ELIGIBILITY_LABELS[driver.eligibility], driver.license_valid_until ? formatDate(driver.license_valid_until) : 'Missing'],
  }))

  const review = (data ?? []).filter((driver) => driver.needsReview)

  return (
    <>
      <PageHeader
        title="Driver Information"
        description="Driver records, LTO licensing and eligibility for dispatch."
        breadcrumbs={[{ label: 'Dashboard', to: '/dashboard' }, { label: 'Driver Information' }]}
        action={(
          <div className="flex flex-wrap gap-2">
            <Can permission="drivers.manage">
              <ResetDemoData onDone={reload} />
              <LinkButton to="/drivers/new">Add driver</LinkButton>
            </Can>
          </div>
        )}
      />
      <Tabs label="Driver Information views" tabs={[
        { to: '/drivers', label: 'Directory', active: true },
        { to: '/queues/drivers', label: 'Qualified drivers', active: false },
        { to: '/queues/compliance', label: 'Compliance expiry', active: false },
      ]} />
      <ReadOnlyNote />
      <LoadState loading={loading} error={error} hasData={!!data} onRetry={reload} />

      {!error && review.length > 0 && (
        <div role="alert" className="mb-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
          <p className="font-semibold">{review.length} driver{review.length === 1 ? '' : 's'} on an open trip need{review.length === 1 ? 's' : ''} administrative review</p>
          <p>
            {review.map((driver, index) => (
              <span key={driver.id}>{index > 0 && ', '}<Link to={`/drivers/${driver.id}`} className="rounded font-medium underline">{driver.driver_code} · {fullName(driver)}</Link></span>
            ))}
          </p>
        </div>
      )}

      {data && !error && (
        <section className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card">
          <h2 className="border-b border-slate-200 px-4 py-3 text-sm font-semibold">{data.length} driver{data.length === 1 ? '' : 's'}</h2>
          {data.length === 0 ? <EmptyState message="No drivers are recorded yet." /> : (
            <DataTable
              caption="Drivers" columns={COLUMNS} rows={rows} total={rows.length}
              filters={['Status', 'Eligibility']}
              onSelect={(row) => void navigate(`/drivers/${row.id}`)}
              renderCell={(column, value) => {
                if (column === 'Eligibility') return <StatusBadge tone={ELIGIBILITY_TONE[value]} label={value} />
                if (column === 'Status') return <StatusBadge tone={driverStatusTone(value.toLowerCase() as DriverStatus)} label={value} />
                return value
              }}
            />
          )}
        </section>
      )}
    </>
  )
}
