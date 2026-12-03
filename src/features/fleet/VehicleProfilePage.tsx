import { useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { useBackend } from '../../app/backend/backendContext.ts'
import { Button } from '../../components/ui/Button.tsx'
import { Card } from '../../components/ui/Card.tsx'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.tsx'
import { PageHeader } from '../../components/ui/PageHeader.tsx'
import { StatusBadge } from '../../components/ui/StatusBadge.tsx'
import { useAsync } from '../../hooks/useAsync.ts'
import { formatDateTime } from '../../utils/datetime.ts'
import { formatNumber, humanize } from '../../utils/format.ts'
import { DocumentTable } from '../records/documents.tsx'
import { CheckList, Details, FormError, LinkButton, LoadState, NotFound, ReadOnlyNote } from '../records/shared.tsx'
import { OUTCOME_TONES } from '../records/tones.ts'
import { OdometerHistory, ServiceHistory } from './HistoryLists.tsx'
import { MaintenanceSection } from './MaintenanceSection.tsx'
import { AVAILABILITY_LABELS, COMPLIANCE_LABELS, MILESTONE_LABELS, statusLock } from './rules.ts'
import { AVAILABILITY_TONES, MILESTONE_TONES, STATUS_TONES } from './tones.ts'

export function VehicleProfilePage() {
  const { id = '' } = useParams()
  const repository = useBackend().records?.vehicles
  const navigate = useNavigate()
  const { data, error, loading, reload } = useAsync(`vehicle-${id}`, () => repository!.get(id))
  const [asking, setAsking] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  if (error || data === undefined) return <LoadState loading={loading} error={error} hasData={false} onRetry={reload} />
  if (data === null) return <NotFound what="Vehicle" to="/fleet" />
  const full = data.full
  const lock = statusLock(data.status, data.onActiveTrip)

  function remove() {
    setAsking(false)
    void repository!.remove(id).then(
      () => void navigate('/fleet'),
      (cause: unknown) => setFailure(cause instanceof Error ? cause.message : 'The vehicle was not deleted.'),
    )
  }

  return (
    <>
      <PageHeader
        title={data.plate_number}
        description={`${data.vehicle_code} · ${data.make} ${data.model}`}
        breadcrumbs={[{ label: 'Dashboard', to: '/dashboard' }, { label: 'Fleet Management', to: '/fleet' }, { label: data.vehicle_code }]}
        action={full && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" className="!text-rose-700" onClick={() => { setFailure(null); setAsking(true) }}>Delete</Button>
            <LinkButton to={`/fleet/${id}/edit`}>Edit vehicle</LinkButton>
          </div>
        )}
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <StatusBadge tone={STATUS_TONES[data.status]} label={humanize(data.status)} />
        <StatusBadge tone={AVAILABILITY_TONES[data.availability]} label={AVAILABILITY_LABELS[data.availability]} />
        <StatusBadge tone={OUTCOME_TONES[data.compliance]} label={`Documents: ${COMPLIANCE_LABELS[data.compliance]}`} />
        <StatusBadge tone={MILESTONE_TONES[data.milestone]} label={MILESTONE_LABELS[data.milestone]} />
        {lock && <span className="text-xs text-slate-500">{lock}</span>}
      </div>
      <FormError message={failure} />
      <ReadOnlyNote />

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Registration and compliance documents">
          <CheckList checks={data.checks} />
        </Card>
        <Card title="Vehicle details">
          <Details items={[
            ['Vehicle code', data.vehicle_code],
            ['Plate number', data.plate_number],
            ['Make and model', `${data.make} ${data.model}`],
            ['Model year', data.model_year === null ? null : String(data.model_year)],
            ['Vehicle class', humanize(data.vehicle_class)],
            ['Service tier', data.service_tier],
            ['Seating capacity', String(data.seating_capacity)],
            ['Odometer', `${formatNumber(data.current_odometer_km)} km`],
            ...(full ? [
              ['Ownership', humanize(full.ownership_type)],
              ['Registered', formatDateTime(full.created_at)],
              ['Last updated', formatDateTime(full.updated_at)],
              ['Administrative notes', full.notes],
            ] satisfies [string, string | null][] : []),
          ]} />
        </Card>
      </div>
      {full && (
        <>
          <Card title="Documents" className="mt-4"><DocumentTable documents={full.documents} /></Card>
          <MaintenanceSection vehicle={full} onChange={reload} />
        </>
      )}

      {data.audit && (
        <>
          <Card title="Documents" description="Status and expiry. Document numbers and references are not shown." className="mt-4">
            <DocumentTable documents={data.audit.documents} statusOnly />
          </Card>
          <div className="mt-4 grid gap-4 xl:grid-cols-2">
            <Card title="Maintenance history">
              <ServiceHistory records={data.audit.maintenance} extra={(r) => (
                <p className="text-xs text-slate-500">{r.is_verified ? 'Verified' : 'Not verified'}</p>
              )} />
            </Card>
            <Card title="Odometer history" description="Written when the reading is raised">
              <OdometerHistory logs={data.audit.odometer_logs} />
            </Card>
          </div>
        </>
      )}

      {asking && (
        <ConfirmDialog title={`Delete ${data.vehicle_code}?`} confirmLabel="Delete vehicle" onCancel={() => setAsking(false)} onConfirm={remove}>
          <p>This removes the demo record for plate {data.plate_number}. Vehicles that are grounded, on a trip or have history cannot be deleted.</p>
        </ConfirmDialog>
      )}
    </>
  )
}
