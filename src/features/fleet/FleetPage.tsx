import { useNavigate } from 'react-router'
import { useBackend } from '../../app/backend/backendContext.ts'
import { Can } from '../../app/guards.tsx'
import { DataTable } from '../../components/ui/DataTable.tsx'
import { PageHeader } from '../../components/ui/PageHeader.tsx'
import { EmptyState } from '../../components/ui/StateViews.tsx'
import { StatusBadge, type Tone } from '../../components/ui/StatusBadge.tsx'
import { Tabs } from '../../components/ui/Tabs.tsx'
import { useAsync } from '../../hooks/useAsync.ts'
import { humanize } from '../../utils/format.ts'
import { LinkButton, LoadState, ReadOnlyNote, ResetDemoData } from '../records/shared.tsx'
import { OUTCOME_TONES } from '../records/tones.ts'
import { AVAILABILITY_LABELS, COMPLIANCE_LABELS, MILESTONE_LABELS, VEHICLE_STATUSES } from './rules.ts'
import { AVAILABILITY_TONES, MILESTONE_TONES, STATUS_TONES } from './tones.ts'

const COLUMNS = ['Code', 'Plate', 'Vehicle', 'Category', 'Status', 'Availability', 'Compliance', 'Maintenance']

const byLabel = <Key extends string>(labels: Record<Key, string>, tones: Record<Key, Tone>): Record<string, Tone> =>
  Object.fromEntries((Object.keys(labels) as Key[]).map((key) => [labels[key], tones[key]]))

const TONES: Record<string, Record<string, Tone>> = {
  Status: Object.fromEntries(VEHICLE_STATUSES.map((status) => [humanize(status), STATUS_TONES[status]])),
  Availability: byLabel(AVAILABILITY_LABELS, AVAILABILITY_TONES),
  Compliance: byLabel(COMPLIANCE_LABELS, OUTCOME_TONES),
  Maintenance: byLabel(MILESTONE_LABELS, MILESTONE_TONES),
}

export function FleetPage() {
  const repository = useBackend().records?.vehicles
  const navigate = useNavigate()
  const { data, error, loading, reload } = useAsync('vehicle-directory', () => repository!.list())

  const rows = (data ?? []).map((v) => ({
    id: v.id,
    cells: [v.vehicle_code, v.plate_number, `${v.make} ${v.model}`, `${humanize(v.vehicle_class)} · ${v.service_tier}`, humanize(v.status),
      AVAILABILITY_LABELS[v.availability], COMPLIANCE_LABELS[v.compliance], MILESTONE_LABELS[v.milestone]],
  }))

  return (
    <>
      <PageHeader
        title="Fleet Management"
        description="Every vehicle, its operational status, documents and maintenance."
        breadcrumbs={[{ label: 'Dashboard', to: '/dashboard' }, { label: 'Fleet Management' }]}
        action={(
          <div className="flex flex-wrap gap-2">
            <Can permission="fleet.manage">
              <ResetDemoData onDone={reload} />
              <LinkButton to="/fleet/new">Register vehicle</LinkButton>
            </Can>
          </div>
        )}
      />
      <Tabs label="Fleet Management views" tabs={[
        { to: '/fleet', label: 'Directory', active: true },
        { to: '/queues/vehicles', label: 'Available vehicles', active: false },
      ]} />
      <ReadOnlyNote />
      <LoadState loading={loading} error={error} hasData={!!data} onRetry={reload} />

      {data && !error && (
        <section className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card">
          <h2 className="border-b border-slate-200 px-4 py-3 text-sm font-semibold">{data.length} vehicle{data.length === 1 ? '' : 's'}</h2>
          {data.length === 0 ? <EmptyState message="No vehicles are registered yet." /> : (
            <DataTable
              caption="Vehicles" columns={COLUMNS} rows={rows} total={rows.length}
              filters={['Status', 'Compliance']}
              onSelect={(row) => void navigate(`/fleet/${row.id}`)}
              renderCell={(column, value) => (TONES[column] ? <StatusBadge tone={TONES[column][value] ?? 'neutral'} label={value} /> : value)}
            />
          )}
        </section>
      )}
    </>
  )
}
