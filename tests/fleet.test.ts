import assert from 'node:assert/strict'
import { test } from 'node:test'
import { filterRows } from '../src/components/ui/tableLogic.ts'
import { availability, COMPLIANCE_LABELS, EDITABLE_STATUSES, VEHICLE_DOCUMENT_TYPES } from '../src/features/fleet/rules.ts'
import type { MaintenanceInput, VehicleInput, VehicleRepository } from '../src/features/fleet/types.ts'
import { refuses, setup, vehicleInput } from './support/records.ts'

const COMPLETE = VEHICLE_DOCUMENT_TYPES.map((document_type) => ({ document_type, document_number: 'X', issued_at: null, valid_until: '2027-12-31', is_verified: true }))
const service = (change: Partial<MaintenanceInput> = {}): MaintenanceInput => ({
  service_type: 'Sample service', service_category: 'preventive', performed_on: '2026-12-01', odometer_km: 24_000,
  next_service_due_km: 29_000, evidence: 'DEMO-EV-2', notes: null, ...change,
})

/** The stored record of a seeded vehicle, as the edit form would submit it. */
async function stored(vehicles: VehicleRepository, id: string): Promise<VehicleInput> {
  return structuredClone((await vehicles.get(id))!.full!)
}

test('the directory lists every vehicle with a status, compliance and maintenance summary', async () => {
  const { vehicles } = setup()
  const list = await vehicles.list()
  assert.equal(list.length, 9)
  assert.deepEqual(list.map((v) => v.availability), [
    'dispatch_ready', 'dispatch_ready', 'held_compliance', 'on_trip', 'on_trip', 'on_trip', 'grounded', 'maintenance', 'inactive',
  ])
  assert.equal(list[2].compliance, 'insufficient_information') // no MVIR
  assert.equal(list[4].milestone, 'upcoming')
  assert.equal(list[3].milestone, 'insufficient_data')
})

test('dispatch-ready needs an available status, no open trip and compliant documents', () => {
  assert.equal(availability('available', 'met', false), 'dispatch_ready')
  assert.equal(availability('available', 'met', true), 'on_trip')
  assert.equal(availability('assigned', 'met', false), 'on_trip')
  for (const compliance of ['not_met', 'insufficient_information', 'pending_verification'] as const) {
    assert.equal(availability('available', compliance, false), 'held_compliance')
  }
  for (const status of ['grounded', 'maintenance', 'inactive'] as const) assert.equal(availability(status, 'met', false), status)
})

test('missing, expired and unverified documents are flagged', async () => {
  const { vehicles } = setup()
  const id = await vehicles.create(vehicleInput())
  assert.equal((await vehicles.get(id))?.compliance, 'insufficient_information')
  await vehicles.update(id, vehicleInput({ documents: COMPLETE }))
  assert.equal((await vehicles.get(id))?.availability, 'dispatch_ready')
  await vehicles.update(id, vehicleInput({ documents: COMPLETE.map((d, i) => (i ? d : { ...d, is_verified: false })) }))
  assert.equal((await vehicles.get(id))?.compliance, 'pending_verification')
  await vehicles.update(id, vehicleInput({ documents: COMPLETE.map((d, i) => (i ? d : { ...d, valid_until: '2026-01-01' })) }))
  const view = await vehicles.get(id)
  assert.equal(COMPLIANCE_LABELS[view!.compliance], 'Expired')
  assert.equal(view?.availability, 'held_compliance')
})

test('register, update and delete a vehicle, with validation', async () => {
  const { vehicles, open } = setup()
  const id = await vehicles.create(vehicleInput({ plate_number: ' demo  500 ' }))
  assert.equal((await open().vehicles.get(id))?.plate_number, 'DEMO 500')
  await assert.rejects(vehicles.create(vehicleInput({ vehicle_code: 'OTHER', plate_number: 'demo-500' })), refuses('invalid', 'plate_number'))
  await assert.rejects(vehicles.create(vehicleInput({ vehicle_code: 'demo-v001', plate_number: 'X 1' })), refuses('invalid', 'vehicle_code'))
  await assert.rejects(
    vehicles.create(vehicleInput({ vehicle_code: '', plate_number: '', make: '', seating_capacity: 0, model_year: 1980, current_odometer_km: Number.NaN })),
    (error: unknown) => ['vehicle_code', 'plate_number', 'make', 'seating_capacity', 'model_year', 'current_odometer_km'].every((field) => refuses('invalid', field)(error)),
  )
  await vehicles.update(id, vehicleInput({ model: 'MPV' }))
  assert.equal((await open().vehicles.get(id))?.model, 'MPV')
  await vehicles.remove(id)
  assert.equal(await open().vehicles.get(id), null)
})

test('the odometer only moves forward, and each increase is logged', async () => {
  const { vehicles } = setup()
  const input = await stored(vehicles, 'demo-vehicle-1')
  await assert.rejects(vehicles.update('demo-vehicle-1', { ...input, current_odometer_km: 100 }), refuses('invalid', 'current_odometer_km'))
  await vehicles.update('demo-vehicle-1', { ...input, current_odometer_km: 25_000 })
  await vehicles.update('demo-vehicle-1', { ...input, current_odometer_km: 25_000 })
  const logs = (await vehicles.get('demo-vehicle-1'))!.full!.odometer_logs
  assert.deepEqual(logs.map((log) => [log.previous_km, log.new_km]), [[24_600, 25_000]])
})

test('an ordinary edit cannot release a grounded vehicle or change a trip-held status', async () => {
  const { vehicles } = setup()
  for (const [id, status] of [['demo-vehicle-7', 'grounded'], ['demo-vehicle-4', 'assigned'], ['demo-vehicle-5', 'on_trip']] as const) {
    const input = await stored(vehicles, id)
    for (const next of ['available', 'maintenance', 'inactive'] as const) {
      await assert.rejects(vehicles.update(id, { ...input, status: next }), refuses('invalid', 'status'))
    }
    // Other fields can still be edited without touching the status.
    await vehicles.update(id, { ...input, notes: 'Checked' })
    assert.equal((await vehicles.get(id))?.status, status)
  }
  assert.notEqual((await vehicles.get('demo-vehicle-7'))?.availability, 'dispatch_ready')
})

test('grounded and trip statuses cannot be set by hand', async () => {
  const { vehicles } = setup()
  const input = await stored(vehicles, 'demo-vehicle-1')
  for (const status of ['grounded', 'assigned', 'on_trip'] as const) {
    assert.ok(!EDITABLE_STATUSES.includes(status))
    await assert.rejects(vehicles.update('demo-vehicle-1', { ...input, status }), refuses('invalid', 'status'))
    await assert.rejects(vehicles.create(vehicleInput({ status })), refuses('invalid', 'status'))
  }
  await vehicles.update('demo-vehicle-1', { ...input, status: 'maintenance' })
  assert.equal((await vehicles.get('demo-vehicle-1'))?.availability, 'maintenance')
})

test('maintenance records need evidence and a past date, and drive the milestone', async () => {
  const { vehicles } = setup()
  assert.equal((await vehicles.get('demo-vehicle-4'))?.milestone, 'insufficient_data')
  await assert.rejects(vehicles.addMaintenance('demo-vehicle-4', service({ evidence: ' ' })), refuses('invalid', 'evidence'))
  await assert.rejects(vehicles.addMaintenance('demo-vehicle-4', service({ performed_on: '2026-12-04' })), refuses('invalid', 'performed_on'))
  await assert.rejects(vehicles.addMaintenance('demo-vehicle-4', service({ next_service_due_km: 1 })), refuses('invalid', 'next_service_due_km'))
  await vehicles.addMaintenance('demo-vehicle-4', service({ odometer_km: 10_000, next_service_due_km: 15_000 }))
  const view = await vehicles.get('demo-vehicle-4')
  assert.equal(view?.milestone, 'overdue')
  assert.equal(view?.full?.maintenance.length, 1)
  // Adding history never changes the operational status.
  await vehicles.addMaintenance('demo-vehicle-7', service())
  assert.equal((await vehicles.get('demo-vehicle-7'))?.status, 'grounded')
})

test('deletion is blocked for trips, grounding and history', async () => {
  const { vehicles } = setup()
  for (const id of ['demo-vehicle-4', 'demo-vehicle-7', 'demo-vehicle-5']) {
    await assert.rejects(vehicles.remove(id), refuses('blocked'))
    assert.ok(await vehicles.get(id))
  }
  await vehicles.remove('demo-vehicle-9')
  assert.equal((await vehicles.list()).length, 8)
})

test('search and filters narrow the directory rows', async () => {
  const { vehicles } = setup()
  const rows = (await vehicles.list()).map((v) => ({ id: v.id, cells: [v.plate_number, v.status, COMPLIANCE_LABELS[v.compliance]] }))
  assert.deepEqual(filterRows(rows, 'demo 007', -1, '').map((r) => r.id), ['demo-vehicle-7'])
  assert.deepEqual(filterRows(filterRows(rows, '', 1, 'available'), '', 2, 'Insufficient information').map((r) => r.id), ['demo-vehicle-3'])
})

test('only the administrator can change vehicles; other readers get the operational view', async () => {
  const { vehicles, session, values } = setup()
  await vehicles.list()
  const before = [...values.values()]
  for (const role of ['operational_dispatcher', 'fleet_auditor', 'store_keeper', null] as const) {
    session.role = role
    await assert.rejects(vehicles.create(vehicleInput()), refuses('forbidden'))
    await assert.rejects(vehicles.update('demo-vehicle-1', vehicleInput()), refuses('forbidden'))
    await assert.rejects(vehicles.addMaintenance('demo-vehicle-1', service()), refuses('forbidden'))
    await assert.rejects(vehicles.remove('demo-vehicle-9'), refuses('forbidden'))
  }
  session.role = 'operational_dispatcher'
  const view = await vehicles.get('demo-vehicle-5')
  assert.equal(view?.full, null)
  const text = JSON.stringify([view, await vehicles.list()])
  for (const hidden of ['ownership_type', 'document_number', 'DEMO-EVIDENCE', 'notes', 'DEMO-LTO_OR']) assert.ok(!text.includes(hidden), hidden)
  session.role = 'store_keeper'
  await assert.rejects(vehicles.list(), refuses('forbidden'))
  assert.deepEqual([...values.values()], before)
})
