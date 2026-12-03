// Rules added after the Task 3 review: trip history, licence numbers, undecided requirements, review
// flags and the four roles' access.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMockBackend, DEMO_SESSION_KEY } from '../src/app/backend/mock/mockBackend.ts'
import { BACKUP_KEY, isOpenTrip, RECORDS_KEY } from '../src/app/backend/mock/storage.ts'
import { modulesFor } from '../src/app/modules.ts'
import { driverEligibility, licenseKey } from '../src/features/drivers/rules.ts'
import type { DriverInput } from '../src/features/drivers/types.ts'
import type { DocumentRecord } from '../src/lib/compliance.ts'
import type { DocumentType, Team9Role } from '../src/types/database.ts'
import { driverInput, memory, refuses, setup, TODAY, vehicleInput } from './support/records.ts'

const doc = (document_type: DocumentType, valid_until = '2027-12-31', is_verified = true): DocumentRecord =>
  ({ document_type, document_number: 'X', issued_at: null, valid_until, is_verified })
const REQUIRED = [doc('ltfrb_driver_accreditation'), doc('nbi_clearance'), doc('drug_test')]
const qualified = { status: 'qualified' as const, license_valid_until: '2027-12-31' }
const trips = (values: Map<string, string>) => (JSON.parse(values.get(RECORDS_KEY)!) as { data: { trips: unknown[] } }).data.trips

test('a driver with only past trips cannot be deleted, and their trips and identifiers are kept', async () => {
  const { drivers, vehicles, values } = setup()
  const view = (await drivers.get('demo-driver-6'))!
  assert.deepEqual([view.hasTripHistory, view.onActiveTrip], [true, false])
  const before = trips(values)
  await assert.rejects(drivers.remove('demo-driver-6'), refuses('blocked'))
  await assert.rejects(drivers.update('demo-driver-6', { ...view.full!, driver_code: 'DEMO-D999' }), refuses('invalid', 'driver_code'))
  // Inactive is the way to retire the driver.
  await drivers.update('demo-driver-6', { ...view.full!, status: 'inactive' })
  assert.equal((await drivers.get('demo-driver-6'))?.status, 'inactive')
  assert.deepEqual(trips(values), before)
  // A vehicle with past trips is kept for the same reason.
  await assert.rejects(vehicles.remove('demo-vehicle-1'), refuses('blocked'))
  await assert.rejects(vehicles.remove('demo-vehicle-2'), refuses('blocked'))
})

test('a driver on an active trip cannot be deleted', async () => {
  const { drivers, values } = setup()
  await drivers.list()
  const before = values.get(RECORDS_KEY)
  await assert.rejects(drivers.remove('demo-driver-3'), refuses('blocked'))
  assert.equal(values.get(RECORDS_KEY), before)
})

test('closed trips do not count as open assignments', async () => {
  const { drivers, vehicles, store } = setup()
  assert.equal((await vehicles.get('demo-vehicle-1'))?.onActiveTrip, false)
  assert.equal((await vehicles.get('demo-vehicle-1'))?.availability, 'dispatch_ready')
  const records = JSON.parse(store.getItem(RECORDS_KEY)!) as { data: { trips: { status: string }[] } }
  assert.equal(records.data.trips.filter((t) => isOpenTrip(t as { status: 'completed' })).length, 3)
  assert.equal((await drivers.get('demo-driver-1'))?.onActiveTrip, false)
  records.data.trips[0].status = 'teleported'
  store.setItem(RECORDS_KEY, JSON.stringify(records))
  await assert.rejects(drivers.list(), refuses('corrupt'))
})

test('license numbers are unique, ignoring whitespace and letter case', async () => {
  const { drivers } = setup()
  assert.equal(licenseKey('  ab 12\t34 '), 'AB1234')
  for (const lto_license_number of ['DEMO-LIC-001', ' demo-lic-001 ', 'Demo - LIC - 001', 'demo-lic- 001']) {
    await assert.rejects(drivers.create(driverInput({ lto_license_number })), refuses('invalid', 'lto_license_number'))
  }
  await assert.rejects(drivers.update('demo-driver-2', { ...(await drivers.get('demo-driver-2'))!.full!, lto_license_number: 'demo-lic-001' }),
    (error: unknown) => refuses('invalid', 'lto_license_number')(error) && /DEMO-D001/.test((error as { fields: Record<string, string> }).fields.lto_license_number))
  // Keeping one's own number is fine, several drivers may have none, and no format is imposed.
  await drivers.update('demo-driver-1', { ...(await drivers.get('demo-driver-1'))!.full!, lto_license_number: 'demo-lic-001' })
  await drivers.create(driverInput({ driver_code: 'DEMO-A', lto_license_number: '  ' }))
  await drivers.create(driverInput({ driver_code: 'DEMO-B', lto_license_number: null }))
  await drivers.create(driverInput({ driver_code: 'DEMO-C', lto_license_number: 'any format at all' }))
})

test('NBI clearance is required; police clearance shows as pending and is not counted', () => {
  const result = (documents: DocumentRecord[]) => driverEligibility({ ...qualified, documents }, TODAY)
  const without = result(REQUIRED)
  assert.equal(without.result, 'met')
  assert.deepEqual(without.unresolved.map((c) => [c.label, c.outcome, c.badge]), [['Police clearance', 'pending_verification', 'Pending verification']])
  assert.match(without.unresolved[0].detail, /not confirmed.*no record/)
  assert.ok(!without.checks.some((c) => c.label === 'Police clearance'))
  // Whatever police record exists, the item stays pending and the result is unchanged.
  for (const police of [doc('police_clearance'), doc('police_clearance', '2020-01-01'), doc('police_clearance', '2027-01-01', false)]) {
    const next = result([...REQUIRED, police])
    assert.deepEqual([next.result, next.unresolved[0].outcome], ['met', 'pending_verification'])
  }
  const noNbi = result(REQUIRED.filter((d) => d.document_type !== 'nbi_clearance').concat(doc('police_clearance')))
  assert.equal(noNbi.result, 'insufficient_information')
})

const DISQUALIFYING: [string, Partial<DriverInput>][] = [
  ['suspending', { status: 'suspended' }],
  ['an expired drug test on', { documents: [...REQUIRED.slice(0, 2), doc('drug_test', '2026-12-02')] }],
  ['an expired license on', { license_valid_until: '2026-12-02' }],
]
for (const [name, change] of DISQUALIFYING) {
  test(`${name} a driver on a trip flags a review and leaves the trip alone`, async () => {
    const { drivers, values } = setup()
    const view = (await drivers.get('demo-driver-3'))!
    assert.deepEqual([view.eligibility, view.needsReview], ['met', false])
    const before = trips(values)
    await drivers.update('demo-driver-3', { ...view.full!, ...change })
    const after = (await drivers.get('demo-driver-3'))!
    assert.deepEqual([after.eligibility, after.needsReview, after.onActiveTrip], ['not_met', true, true])
    assert.deepEqual(trips(values), before)
    // The same condition without a trip is simply ineligible.
    await drivers.update('demo-driver-6', { ...(await drivers.get('demo-driver-6'))!.full!, ...change })
    assert.equal((await drivers.get('demo-driver-6'))?.needsReview, false)
  })
}

/** Every write the repositories offer, refused and without effect. */
async function refusesAllWrites(role: Team9Role) {
  const { drivers, vehicles, reset, session, values } = setup()
  await drivers.list()
  const before = [...values.entries()]
  session.role = role
  const service = { service_type: 'x', service_category: 'repair' as const, performed_on: TODAY, odometer_km: 1, next_service_due_km: null, evidence: 'x', notes: null }
  for (const attempt of [
    () => drivers.create(driverInput()), () => drivers.update('demo-driver-1', driverInput()), () => drivers.remove('demo-driver-30'),
    () => vehicles.create(vehicleInput()), () => vehicles.update('demo-vehicle-7', vehicleInput()),
    () => vehicles.addMaintenance('demo-vehicle-7', service), () => vehicles.remove('demo-vehicle-9'), () => reset(),
  ]) await assert.rejects(attempt(), refuses('forbidden'))
  assert.deepEqual([...values.entries()], before)
}

function signedIn(role: Team9Role) {
  const { store, values } = memory()
  values.set(DEMO_SESSION_KEY, { administrator: 'admin', operational_dispatcher: 'dispatcher', store_keeper: 'storekeeper', fleet_auditor: 'auditor' }[role] + '@demo.invalid')
  return createMockBackend(store)
}

test('Dispatcher: reads operational records, including mobile numbers, and changes nothing', async () => {
  await refusesAllWrites('operational_dispatcher')
  const { records, data } = signedIn('operational_dispatcher')
  const driver = (await records!.drivers.get('demo-driver-1'))!
  assert.ok('mobile_number' in driver)
  assert.equal(driver.full, null)
  assert.equal((await records!.vehicles.get('demo-vehicle-1'))?.full, null)
  await assert.rejects(records!.vehicles.serviceList(), refuses('forbidden'))
  assert.ok((await data.queues.drivers()).columns.includes('Mobile'))
  await assert.rejects(data.queues['low-stock'](), refuses('forbidden'))
})

test('Fleet Auditor: reads compliance information without driver contact details', async () => {
  await refusesAllWrites('fleet_auditor')
  const { records, data } = signedIn('fleet_auditor')
  const list = await records!.drivers.list()
  for (const driver of [...list, (await records!.drivers.get('demo-driver-1'))!]) {
    assert.ok(!('mobile_number' in driver) && !('email' in driver))
    assert.equal(driver.full, null)
  }
  const queue = await data.queues.drivers()
  assert.deepEqual(queue.columns, ['Code', 'Name', 'LTO license valid until'])
  for (const row of queue.rows) assert.equal(row.cells.length, 3)
  assert.ok((await records!.vehicles.get('demo-vehicle-1'))?.checks.length)
  // Dispatch is read-only for the auditor.
  for (const key of ['trips', 'bookings'] as const) assert.ok((await data.queues[key]()).columns.length)
  for (const key of ['low-stock', 'integrations'] as const) {
    await assert.rejects(data.queues[key](), refuses('forbidden'))
    await assert.rejects(data.metrics[key](), refuses('forbidden'))
  }
  await assert.rejects(records!.vehicles.serviceGet('demo-vehicle-1'), refuses('forbidden'))
})

test('Store Keeper: only vehicle identification and service history', async () => {
  await refusesAllWrites('store_keeper')
  const { records, data } = signedIn('store_keeper')
  const { drivers, vehicles } = records!
  await assert.rejects(drivers.list(), refuses('forbidden'))
  await assert.rejects(drivers.get('demo-driver-1'), refuses('forbidden'))
  await assert.rejects(vehicles.list(), refuses('forbidden'))
  await assert.rejects(vehicles.get('demo-vehicle-5'), refuses('forbidden'))
  for (const key of ['drivers', 'vehicles', 'compliance', 'trips'] as const) await assert.rejects(data.queues[key](), refuses('forbidden'))
  await assert.rejects(data.loadMaintenanceMilestones(), refuses('forbidden'))

  const list = await vehicles.serviceList()
  assert.equal(list.length, 9)
  const one = (await vehicles.serviceGet('demo-vehicle-5'))!
  assert.deepEqual(Object.keys(one).sort(), ['current_odometer_km', 'history', 'id', 'make', 'milestone', 'model', 'model_year', 'plate_number', 'status', 'vehicle_class', 'vehicle_code'])
  assert.deepEqual(Object.keys(one.history[0]).sort(), ['id', 'next_service_due_km', 'odometer_km', 'performed_at', 'service_category', 'service_type'])
  const text = JSON.stringify(list)
  for (const hidden of ['DEMO-EVIDENCE', 'document', 'notes', 'ownership', 'driver', 'DEMO-D']) assert.ok(!text.includes(hidden), hidden)
})

test('navigation matches: the Store Keeper reaches Fleet only where record screens exist', () => {
  const keys = (role: Team9Role, records: boolean) => modulesFor(role, records).map((module) => module.key)
  assert.deepEqual(keys('store_keeper', true), ['dashboard', 'fleet', 'store-room'])
  assert.deepEqual(keys('store_keeper', false), ['dashboard', 'store-room'])
  for (const role of ['administrator', 'operational_dispatcher'] as const) assert.deepEqual(keys(role, true), keys(role, false))
  // The auditor reaches dispatch only where the records backend limits what that role receives.
  assert.deepEqual(keys('fleet_auditor', true).filter((key) => !keys('fleet_auditor', false).includes(key)), ['dispatch'])
})

test('a grounded vehicle stays grounded for every role and through other edits', async () => {
  const { vehicles, session } = setup()
  const input = structuredClone((await vehicles.get('demo-vehicle-7'))!.full!)
  for (const status of ['available', 'maintenance', 'inactive'] as const) {
    await assert.rejects(vehicles.update('demo-vehicle-7', { ...input, status }),
      (error: unknown) => refuses('invalid', 'status')(error) && /business approval/.test((error as { fields: Record<string, string> }).fields.status))
  }
  await vehicles.update('demo-vehicle-7', { ...input, current_odometer_km: input.current_odometer_km + 1 })
  await assert.rejects(vehicles.remove('demo-vehicle-7'), refuses('blocked'))
  for (const role of ['operational_dispatcher', 'store_keeper'] as const) {
    session.role = role
    await assert.rejects(vehicles.update('demo-vehicle-7', { ...input, status: 'available' }), refuses('forbidden'))
    await assert.rejects(vehicles.update('demo-vehicle-1', { ...input, status: 'grounded' }), refuses('forbidden'))
  }
  session.role = 'store_keeper'
  assert.equal((await vehicles.serviceGet('demo-vehicle-7'))?.status, 'grounded')
})

test('only the administrator can reset, even when the stored data is damaged', async () => {
  for (const role of ['operational_dispatcher', 'store_keeper', 'fleet_auditor'] as const) {
    const { reset, session, values } = setup(role)
    values.set(RECORDS_KEY, '{broken')
    session.role = role
    await assert.rejects(reset(), refuses('forbidden'))
    assert.deepEqual([values.get(RECORDS_KEY), values.get(BACKUP_KEY)], ['{broken', undefined])
  }
})
