import { useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { useBackend } from '../../app/backend/backendContext.ts'
import { Button } from '../../components/ui/Button.tsx'
import { Card } from '../../components/ui/Card.tsx'
import { SelectField, TextAreaField, TextField } from '../../components/ui/Field.tsx'
import { PageHeader } from '../../components/ui/PageHeader.tsx'
import { useAsync } from '../../hooks/useAsync.ts'
import { humanize } from '../../utils/format.ts'
import { filledDocuments } from '../records/documentForm.ts'
import { DocumentFields } from '../records/documents.tsx'
import { FormError, LinkButton, LoadState, NotFound } from '../records/shared.tsx'
import { toNumber, toOptionalNumber, useRecordForm } from '../records/useRecordForm.ts'
import { EDITABLE_STATUSES, OWNERSHIP_TYPES, statusLock, VEHICLE_DOCUMENT_TYPES } from './rules.ts'
import type { VehicleInput, VehicleView } from './types.ts'

const BLANK: VehicleInput = {
  vehicle_code: '', plate_number: '', make: '', model: '', model_year: null, vehicle_class: '', service_tier: '', seating_capacity: 0,
  ownership_type: 'operator_owned', status: 'available', current_odometer_km: 0, notes: null, documents: [],
}

type TextKey = 'vehicle_code' | 'plate_number' | 'make' | 'model' | 'vehicle_class' | 'service_tier'

function VehicleForm({ view }: { view: VehicleView | null }) {
  const repository = useBackend().records!.vehicles
  const navigate = useNavigate()
  const vehicle = view?.full ?? null
  const [value, setValue] = useState<VehicleInput>(vehicle ?? BLANK)
  // Numbers stay as text while typing so a blank field is reported, not turned into zero.
  const [numbers, setNumbers] = useState({
    year: vehicle?.model_year?.toString() ?? '', seats: vehicle?.seating_capacity.toString() ?? '', km: vehicle?.current_odometer_km.toString() ?? '',
  })
  const change = (next: Partial<VehicleInput>) => setValue((current) => ({ ...current, ...next }))
  const { errors, message, busy, submit } = useRecordForm(async () => {
    const input: VehicleInput = {
      ...value, model_year: toOptionalNumber(numbers.year), seating_capacity: toNumber(numbers.seats),
      current_odometer_km: toNumber(numbers.km), documents: filledDocuments(value.documents),
    }
    const id = view ? view.id : await repository.create(input)
    if (view) await repository.update(id, input)
    await navigate(`/fleet/${id}`)
  })
  const text = (key: TextKey, label: string, hint?: string) => (
    <TextField label={label} hint={hint} error={errors[key]} value={value[key]} onChange={(e) => change({ [key]: e.target.value })} />
  )
  const number = (key: keyof typeof numbers, label: string, error: string | undefined, step = '1') => (
    <TextField label={label} type="number" min="0" step={step} error={error} value={numbers[key]} onChange={(e) => setNumbers((current) => ({ ...current, [key]: e.target.value }))} />
  )
  const lock = view && statusLock(view.status, view.onActiveTrip)
  const statuses = lock ? [value.status] : EDITABLE_STATUSES
  const title = view ? `Edit ${view.vehicle_code}` : 'Register vehicle'

  return (
    <>
      <PageHeader title={title} description="Fictional demo records only. Do not enter real vehicle data."
        breadcrumbs={[{ label: 'Dashboard', to: '/dashboard' }, { label: 'Fleet Management', to: '/fleet' }, { label: title }]} />
      <form noValidate onSubmit={(event) => void submit(event)} className="space-y-4">
        <FormError message={message} />
        <Card title="Vehicle">
          <div className="grid items-start gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {text('vehicle_code', 'Vehicle code (required)')}
            {text('plate_number', 'Plate number (required)')}
            {text('make', 'Make (required)')}
            {text('model', 'Model (required)')}
            {number('year', 'Model year', errors.model_year)}
            {text('vehicle_class', 'Vehicle class (required)')}
            {text('service_tier', 'Service tier (required)')}
            {number('seats', 'Seating capacity (required)', errors.seating_capacity)}
            <SelectField label="Ownership" error={errors.ownership_type} value={value.ownership_type}
              options={OWNERSHIP_TYPES.map((type) => ({ value: type, label: humanize(type) }))}
              onChange={(e) => change({ ownership_type: OWNERSHIP_TYPES.find((type) => type === e.target.value) ?? 'operator_owned' })} />
          </div>
        </Card>
        <Card title="Operation">
          <div className="grid items-start gap-3 sm:grid-cols-2">
            <SelectField label="Operational status" disabled={!!lock} hint={lock ?? undefined} error={errors.status} value={value.status}
              options={statuses.map((status) => ({ value: status, label: humanize(status) }))}
              onChange={(e) => change({ status: EDITABLE_STATUSES.find((status) => status === e.target.value) ?? value.status })} />
            {number('km', 'Odometer reading (km, required)', errors.current_odometer_km, '0.1')}
          </div>
        </Card>
        <Card title="Documents" description="Dispatch readiness needs all five, verified and unexpired.">
          <FormError message={errors.documents ?? null} />
          <DocumentFields types={VEHICLE_DOCUMENT_TYPES} value={value.documents} errors={errors} onChange={(documents) => change({ documents })} />
        </Card>
        <Card title="Administrative notes">
          <TextAreaField label="Notes" value={value.notes ?? ''} onChange={(e) => change({ notes: e.target.value })} />
        </Card>
        <div className="flex flex-wrap justify-end gap-2">
          <LinkButton to={view ? `/fleet/${view.id}` : '/fleet'} variant="secondary">Cancel</LinkButton>
          <Button type="submit" disabled={busy}>{busy ? 'Saving…' : view ? 'Save changes' : 'Register vehicle'}</Button>
        </div>
      </form>
    </>
  )
}

export function VehicleFormPage() {
  const { id } = useParams()
  const repository = useBackend().records?.vehicles
  const { data, error, loading, reload } = useAsync(`vehicle-form-${id ?? 'new'}`, async () => (id ? repository!.get(id) : 'new' as const))

  if (error || data === undefined) return <LoadState loading={loading} error={error} hasData={false} onRetry={reload} />
  if (data === null) return <NotFound what="Vehicle" to="/fleet" />
  return <VehicleForm key={id ?? 'new'} view={data === 'new' ? null : data} />
}
