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
import { useRecordForm } from '../records/useRecordForm.ts'
import { DRIVER_DOCUMENT_TYPES, DRIVER_STATUSES } from './rules.ts'
import type { DriverInput, DriverView } from './types.ts'

const BLANK: DriverInput = {
  driver_code: '', first_name: '', middle_name: null, last_name: '', mobile_number: null, email: null, lto_license_number: null,
  lto_dl_codes: [], license_valid_until: null, ltfrb_accreditation_number: null, status: 'pending', notes: null, documents: [],
}

type TextKey = 'driver_code' | 'first_name' | 'middle_name' | 'last_name' | 'mobile_number' | 'email' | 'lto_license_number' | 'license_valid_until' | 'ltfrb_accreditation_number'

function DriverForm({ view }: { view: DriverView | null }) {
  const driver = view?.full ?? null
  const repository = useBackend().records!.drivers
  const navigate = useNavigate()
  const [value, setValue] = useState<DriverInput>(driver ?? BLANK)
  const [codes, setCodes] = useState((driver?.lto_dl_codes ?? []).join(', '))
  const change = (next: Partial<DriverInput>) => setValue((current) => ({ ...current, ...next }))
  const { errors, message, busy, submit } = useRecordForm(async () => {
    const input = { ...value, lto_dl_codes: codes.split(','), documents: filledDocuments(value.documents) }
    const id = driver ? driver.id : await repository.create(input)
    if (driver) await repository.update(id, input)
    await navigate(`/drivers/${id}`)
  })
  const text = (key: TextKey, label: string, type = 'text', locked?: string) => (
    <TextField label={label} type={type} disabled={!!locked} hint={locked} error={errors[key]} value={value[key] ?? ''} onChange={(e) => change({ [key]: e.target.value })} />
  )
  const title = driver ? `Edit ${driver.driver_code}` : 'Add driver'

  return (
    <>
      <PageHeader title={title} description="Fictional demo records only. Do not enter real personal data."
        breadcrumbs={[{ label: 'Dashboard', to: '/dashboard' }, { label: 'Driver Information', to: '/drivers' }, { label: title }]} />
      <form noValidate onSubmit={(event) => void submit(event)} className="space-y-4">
        <FormError message={message} />
        {view?.onActiveTrip && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            This driver is on an open trip. Saving does not end or change it. A driver who no longer meets every requirement is flagged for administrative review.
          </p>
        )}
        <Card title="Identity">
          <div className="grid items-start gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {text('driver_code', 'Driver code (required)', 'text', view?.hasTripHistory ? 'Fixed: trip records refer to this driver' : undefined)}
            {text('first_name', 'First name (required)')}
            {text('middle_name', 'Middle name')}
            {text('last_name', 'Last name (required)')}
            {text('mobile_number', 'Mobile number', 'tel')}
            {text('email', 'Email', 'email')}
          </div>
        </Card>
        <Card title="Licensing and status">
          <div className="grid items-start gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <SelectField label="Driver status" error={errors.status} value={value.status}
              options={DRIVER_STATUSES.map((status) => ({ value: status, label: humanize(status) }))}
              onChange={(e) => change({ status: DRIVER_STATUSES.find((status) => status === e.target.value) ?? 'pending' })} />
            {text('lto_license_number', 'LTO license number')}
            {text('license_valid_until', 'LTO license valid until', 'date')}
            <TextField label="LTO DL codes" hint="Separate with commas" value={codes} onChange={(e) => setCodes(e.target.value)} />
            {text('ltfrb_accreditation_number', 'LTFRB accreditation number')}
          </div>
        </Card>
        <Card title="Documents" description="Eligibility counts only verified, unexpired records. Whether police clearance is required is not yet decided.">
          <FormError message={errors.documents ?? null} />
          <DocumentFields types={DRIVER_DOCUMENT_TYPES} value={value.documents} errors={errors} onChange={(documents) => change({ documents })} />
        </Card>
        <Card title="Administrative notes">
          <TextAreaField label="Notes" value={value.notes ?? ''} onChange={(e) => change({ notes: e.target.value })} />
        </Card>
        <div className="flex flex-wrap justify-end gap-2">
          <LinkButton to={driver ? `/drivers/${driver.id}` : '/drivers'} variant="secondary">Cancel</LinkButton>
          <Button type="submit" disabled={busy}>{busy ? 'Saving…' : driver ? 'Save changes' : 'Add driver'}</Button>
        </div>
      </form>
    </>
  )
}

export function DriverFormPage() {
  const { id } = useParams()
  const repository = useBackend().records?.drivers
  const { data, error, loading, reload } = useAsync(`driver-form-${id ?? 'new'}`, async () => (id ? repository!.get(id) : 'new' as const))

  if (error || data === undefined) return <LoadState loading={loading} error={error} hasData={false} onRetry={reload} />
  if (data === null) return <NotFound what="Driver" to="/drivers" />
  return <DriverForm key={id ?? 'new'} view={data === 'new' ? null : data} />
}
