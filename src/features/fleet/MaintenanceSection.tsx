import { useState } from 'react'
import { useBackend } from '../../app/backend/backendContext.ts'
import { Button } from '../../components/ui/Button.tsx'
import { Card } from '../../components/ui/Card.tsx'
import { SelectField, TextAreaField, TextField } from '../../components/ui/Field.tsx'
import { manilaDate } from '../../utils/datetime.ts'
import { humanize } from '../../utils/format.ts'
import { FormError } from '../records/shared.tsx'
import { toNumber, toOptionalNumber, useRecordForm } from '../records/useRecordForm.ts'
import { OdometerHistory, ServiceHistory } from './HistoryLists.tsx'
import type { MaintenanceInput, Vehicle } from './types.ts'

const CATEGORIES: readonly MaintenanceInput['service_category'][] = ['preventive', 'repair', 'inspection']
const EMPTY = { service_type: '', service_category: 'preventive' as MaintenanceInput['service_category'], performed_on: '', odometer: '', due: '', evidence: '', notes: '' }

function MaintenanceForm({ vehicleId, onSaved, onCancel }: { vehicleId: string; onSaved: () => void; onCancel: () => void }) {
  const repository = useBackend().records!.vehicles
  const [value, setValue] = useState(EMPTY)
  const [today] = useState(() => manilaDate(new Date()))
  const change = (next: Partial<typeof EMPTY>) => setValue((current) => ({ ...current, ...next }))
  const { errors, message, busy, submit } = useRecordForm(async () => {
    await repository.addMaintenance(vehicleId, {
      service_type: value.service_type, service_category: value.service_category, performed_on: value.performed_on,
      odometer_km: toNumber(value.odometer), next_service_due_km: toOptionalNumber(value.due), evidence: value.evidence, notes: value.notes,
    })
    onSaved()
  })

  return (
    <form noValidate aria-label="New maintenance record" onSubmit={(event) => void submit(event)} className="mb-4 space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
      <FormError message={message} />
      <div className="grid items-start gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <TextField label="Service performed" error={errors.service_type} value={value.service_type} onChange={(e) => change({ service_type: e.target.value })} />
        <SelectField label="Category" value={value.service_category} options={CATEGORIES.map((c) => ({ value: c, label: humanize(c) }))}
          onChange={(e) => change({ service_category: CATEGORIES.find((c) => c === e.target.value) ?? 'preventive' })} />
        <TextField label="Service date" type="date" max={today} error={errors.performed_on} value={value.performed_on} onChange={(e) => change({ performed_on: e.target.value })} />
        <TextField label="Odometer at service (km)" type="number" min="0" step="0.1" error={errors.odometer_km} value={value.odometer} onChange={(e) => change({ odometer: e.target.value })} />
        <TextField label="Next service due (km)" hint="Only if the service record states it" type="number" min="0" step="0.1" error={errors.next_service_due_km} value={value.due} onChange={(e) => change({ due: e.target.value })} />
        <TextField label="Service evidence" hint="Reference to the work order or receipt" error={errors.evidence} value={value.evidence} onChange={(e) => change({ evidence: e.target.value })} />
      </div>
      <TextAreaField label="Notes" value={value.notes} onChange={(e) => change({ notes: e.target.value })} />
      <p className="text-xs text-slate-500">Records cannot be edited or removed after saving.</p>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={busy}>Save record</Button>
      </div>
    </form>
  )
}

/** Add-only service history and odometer log, for roles that receive the full record. */
export function MaintenanceSection({ vehicle, onChange }: { vehicle: Vehicle; onChange: () => void }) {
  const [adding, setAdding] = useState(false)

  return (
    <div className="mt-4 grid gap-4 xl:grid-cols-2">
      <Card title="Maintenance history" action={!adding && <Button variant="secondary" onClick={() => setAdding(true)}>Add record</Button>}>
        {adding && <MaintenanceForm vehicleId={vehicle.id} onCancel={() => setAdding(false)} onSaved={() => { setAdding(false); onChange() }} />}
        <ServiceHistory records={vehicle.maintenance} extra={(r) => (
          <p className="text-xs text-slate-500">Evidence: {r.verification_evidence ?? 'none'}{r.notes && ` · ${r.notes}`}</p>
        )} />
      </Card>
      <Card title="Odometer log" description="Written when the reading is raised">
        <OdometerHistory logs={vehicle.odometer_logs} />
      </Card>
    </div>
  )
}
