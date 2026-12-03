// Limited, read-only fleet screens for stock and maintenance planning. They receive no documents,
// evidence, notes or driver data, and offer no actions.
import { useNavigate, useParams } from 'react-router'
import { useBackend } from '../../app/backend/backendContext.ts'
import { Card } from '../../components/ui/Card.tsx'
import { DataTable } from '../../components/ui/DataTable.tsx'
import { PageHeader } from '../../components/ui/PageHeader.tsx'
import { EmptyState } from '../../components/ui/StateViews.tsx'
import { StatusBadge } from '../../components/ui/StatusBadge.tsx'
import { useAsync } from '../../hooks/useAsync.ts'
import { formatNumber, humanize } from '../../utils/format.ts'
import { Details, LoadState, NotFound } from '../records/shared.tsx'
import { ServiceHistory } from './HistoryLists.tsx'
import { MILESTONE_LABELS, VEHICLE_STATUSES } from './rules.ts'
import { MILESTONE_TONES, STATUS_TONES } from './tones.ts'

const NOTE = 'Limited view for stock and maintenance planning: vehicle identification and service history only.'
const COLUMNS = ['Code', 'Plate', 'Vehicle', 'Class', 'Status', 'Odometer (km)', 'Maintenance']
const TRAIL = [{ label: 'Dashboard', to: '/dashboard' }]
const MILESTONES = Object.keys(MILESTONE_LABELS) as (keyof typeof MILESTONE_LABELS)[]

export function ServiceFleetPage() {
  const repository = useBackend().records?.vehicles
  const navigate = useNavigate()
  const { data, error, loading, reload } = useAsync('vehicle-service-list', () => repository!.serviceList())

  const rows = (data ?? []).map((v) => ({
    id: v.id,
    cells: [v.vehicle_code, v.plate_number, `${v.make} ${v.model}`, humanize(v.vehicle_class), humanize(v.status),
      formatNumber(v.current_odometer_km), MILESTONE_LABELS[v.milestone]],
  }))

  return (
    <>
      <PageHeader title="Fleet Management" description={NOTE} breadcrumbs={[...TRAIL, { label: 'Fleet Management' }]} />
      <LoadState loading={loading} error={error} hasData={!!data} onRetry={reload} />
      {data && !error && (
        <section className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card">
          <h2 className="border-b border-slate-200 px-4 py-3 text-sm font-semibold">{data.length} vehicle{data.length === 1 ? '' : 's'}</h2>
          {data.length === 0 ? <EmptyState message="No vehicles are registered yet." /> : (
            <DataTable
              caption="Vehicles" columns={COLUMNS} rows={rows} total={rows.length} filters={['Status', 'Maintenance']}
              onSelect={(row) => void navigate(`/fleet/${row.id}`)}
              renderCell={(column, value) => {
                const status = column === 'Status' && VEHICLE_STATUSES.find((candidate) => humanize(candidate) === value)
                if (status) return <StatusBadge tone={STATUS_TONES[status]} label={value} />
                const milestone = column === 'Maintenance' && MILESTONES.find((key) => MILESTONE_LABELS[key] === value)
                if (milestone) return <StatusBadge tone={MILESTONE_TONES[milestone]} label={value} />
                return value
              }}
            />
          )}
        </section>
      )}
    </>
  )
}

export function ServiceVehiclePage() {
  const { id = '' } = useParams()
  const repository = useBackend().records?.vehicles
  const { data, error, loading, reload } = useAsync(`vehicle-service-${id}`, () => repository!.serviceGet(id))

  if (error || data === undefined) return <LoadState loading={loading} error={error} hasData={false} onRetry={reload} />
  if (data === null) return <NotFound what="Vehicle" to="/fleet" />

  return (
    <>
      <PageHeader title={data.plate_number} description={NOTE}
        breadcrumbs={[...TRAIL, { label: 'Fleet Management', to: '/fleet' }, { label: data.vehicle_code }]} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <StatusBadge tone={STATUS_TONES[data.status]} label={humanize(data.status)} />
        <StatusBadge tone={MILESTONE_TONES[data.milestone]} label={MILESTONE_LABELS[data.milestone]} />
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Vehicle identification">
          <Details items={[
            ['Vehicle code', data.vehicle_code],
            ['Plate number', data.plate_number],
            ['Make and model', `${data.make} ${data.model}`],
            ['Model year', data.model_year === null ? null : String(data.model_year)],
            ['Vehicle class', humanize(data.vehicle_class)],
            ['Odometer', `${formatNumber(data.current_odometer_km)} km`],
          ]} />
        </Card>
        <Card title="Service history">
          <ServiceHistory records={data.history} />
        </Card>
      </div>
    </>
  )
}
