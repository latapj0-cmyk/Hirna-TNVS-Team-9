// Every repository and dashboard method, tried by every role through the backend the screens use.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMockBackend, DEMO_ACCOUNTS, DEMO_SESSION_KEY } from '../src/app/backend/mock/mockBackend.ts'
import type { seedRecords } from '../src/app/backend/mock/seed.ts'
import { RECORDS_KEY } from '../src/app/backend/mock/storage.ts'
import { modulesFor } from '../src/app/modules.ts'
import type { QueueKey } from '../src/features/dashboard/queues.ts'
import { RecordsError } from '../src/lib/records.ts'
import type { Team9Role } from '../src/types/database.ts'
import { correction, driverInput, memory, reversal, TODAY, topUp, vehicleInput } from './support/records.ts'

const ROLES: readonly Team9Role[] = ['administrator', 'operational_dispatcher', 'store_keeper', 'fleet_auditor']
const A = 'administrator', D = 'operational_dispatcher', S = 'store_keeper', F = 'fleet_auditor'

function signedIn(role: Team9Role | null) {
  const backing = memory()
  const account = DEMO_ACCOUNTS.find((candidate) => candidate.role === role)
  if (account) backing.values.set(DEMO_SESSION_KEY, account.email)
  const backend = createMockBackend(backing.store, backing.documents)
  return { ...backing, records: backend.records!, data: backend.data }
}
type Backend = ReturnType<typeof signedIn>

const service = { service_type: 'x', service_category: 'repair' as const, performed_on: TODAY, odometer_km: 1, next_service_due_km: null, evidence: 'x', notes: null }

// Who may call each method. Anything not listed for a role must be refused.
const DRIVERS: Record<string, [readonly Team9Role[], (b: Backend) => Promise<unknown>]> = {
  list: [[A, D, F], (b) => b.records.drivers.list()],
  get: [[A, D, F], (b) => b.records.drivers.get('demo-driver-1')],
  create: [[A], (b) => b.records.drivers.create(driverInput())],
  update: [[A], (b) => b.records.drivers.update('demo-driver-30', driverInput())],
  remove: [[A], (b) => b.records.drivers.remove('demo-driver-12')], // no trips and an empty wallet
}
const VEHICLES: typeof DRIVERS = {
  list: [[A, D, F], (b) => b.records.vehicles.list()],
  get: [[A, D, F], (b) => b.records.vehicles.get('demo-vehicle-1')],
  serviceList: [[A, S], (b) => b.records.vehicles.serviceList()],
  serviceGet: [[A, S], (b) => b.records.vehicles.serviceGet('demo-vehicle-1')],
  create: [[A], (b) => b.records.vehicles.create(vehicleInput())],
  update: [[A], (b) => b.records.vehicles.update('demo-vehicle-9', vehicleInput({ status: 'inactive', current_odometer_km: 99_999 }))],
  addMaintenance: [[A], (b) => b.records.vehicles.addMaintenance('demo-vehicle-1', service)],
  remove: [[A], (b) => b.records.vehicles.remove('demo-vehicle-9')],
}
const DISPATCH: typeof DRIVERS = {
  listBookings: [[A, D, F], (b) => b.records.dispatch.listBookings()],
  getBooking: [[A, D, F], (b) => b.records.dispatch.getBooking('demo-booking-4')],
  listTrips: [[A, D, F], (b) => b.records.dispatch.listTrips()],
  getTrip: [[A, D, F], (b) => b.records.dispatch.getTrip('demo-trip-1')],
  assignmentOptions: [[A, D], (b) => b.records.dispatch.assignmentOptions('demo-booking-4')],
  assign: [[A, D], (b) => b.records.dispatch.assign('demo-booking-4', 'demo-driver-2', 'demo-vehicle-1')],
  advance: [[A, D], (b) => b.records.dispatch.advance('demo-trip-1', 'arrived')],
  close: [[A, D], (b) => b.records.dispatch.close('demo-trip-1', 'cancelled', 'Sample reason')],
  complete: [[A, D], (b) => b.records.dispatch.complete('demo-trip-3', 99_999)],
}
const WALLET: typeof DRIVERS = {
  listCompletedTrips: [[A], (b) => b.records.wallet.listCompletedTrips()],
  getOverview: [[A], (b) => b.records.wallet.getOverview()],
  listRates: [[A], (b) => b.records.wallet.listRates()],
  setRate: [[A], (b) => b.records.wallet.setRate('city_ride', 8000)],
  // Allowed, but this trip has no booking, so there is nothing to pay or settle. Only the role can give 'forbidden'.
  simulatePayment: [[A], (b) => b.records.wallet.simulatePayment('demo-past-trip-1').catch((error: unknown) => { if (!(error instanceof RecordsError && error.code === 'blocked')) throw error })],
  settle: [[A], (b) => b.records.wallet.settle('demo-past-trip-1')],
  getTopUps: [[A], (b) => b.records.wallet.getTopUps()],
  recordTopUp: [[A], (b) => b.records.wallet.recordTopUp(topUp())],
  // Allowed, but there is no such top-up.
  recordCorrection: [[A], (b) => b.records.wallet.recordCorrection(correction('top-up-x')).catch((error: unknown) => { if (!(error instanceof RecordsError && error.code === 'not_found')) throw error })],
  // Allowed, but nothing is settled.
  reverseSettlement: [[A], (b) => b.records.wallet.reverseSettlement(reversal('demo-trip-3')).catch((error: unknown) => { if (!(error instanceof RecordsError && error.code === 'not_found')) throw error })],
}
const QUEUE_ROLES: Record<QueueKey, readonly Team9Role[]> = {
  drivers: [A, D, F], vehicles: [A, D, F], trips: [A, D, F], bookings: [A, D, F], compliance: [A, D, F], 'low-stock': [A, S], integrations: [A],
}
const LOADERS: typeof DRIVERS = {
  loadTrend: [[A, D, F], (b) => b.data.loadTrend('2026-11-01', TODAY)],
  loadDispatchSummary: [[A, D, F], (b) => b.data.loadDispatchSummary!()],
  loadStockRisks: [[A, S], (b) => b.data.loadStockRisks()],
  loadMaintenanceMilestones: [[A, D, F], (b) => b.data.loadMaintenanceMilestones()],
  loadIntegrationHealth: [[A], (b) => b.data.loadIntegrationHealth()],
}

async function expect(role: Team9Role | null, allowed: readonly Team9Role[], call: (b: Backend) => Promise<unknown>, name: string) {
  const backend = signedIn(role)
  if (role && allowed.includes(role)) return void (await call(backend))
  await assert.rejects(call(backend), (error: unknown) => error instanceof RecordsError && error.code === 'forbidden', `${role} ${name}`)
  assert.equal(backend.saved.size, 0, `${role} ${name} touched storage`)
}

test('the matrix covers every method the backend offers', () => {
  const { records, data } = signedIn(A)
  assert.deepEqual(Object.keys(records).sort(), ['dispatch', 'drivers', 'reset', 'vehicles', 'wallet'])
  assert.deepEqual(Object.keys(records.wallet).sort(), Object.keys(WALLET).sort())
  assert.deepEqual(Object.keys(records.dispatch).sort(), Object.keys(DISPATCH).sort())
  assert.deepEqual(Object.keys(records.drivers).sort(), Object.keys(DRIVERS).sort())
  assert.deepEqual(Object.keys(records.vehicles).sort(), Object.keys(VEHICLES).sort())
  assert.deepEqual(Object.keys(data).sort(), ['metrics', 'queues', ...Object.keys(LOADERS)].sort())
  for (const group of [data.queues, data.metrics]) assert.deepEqual(Object.keys(group).sort(), Object.keys(QUEUE_ROLES).sort())
})

for (const role of [...ROLES, null]) {
  test(`${role ?? 'signed out'}: repository, queue, dashboard and reset access`, async () => {
    for (const [kind, methods] of [['drivers', DRIVERS], ['vehicles', VEHICLES], ['dispatch', DISPATCH], ['wallet', WALLET], ['data', LOADERS]] as const) {
      for (const [name, [allowed, call]] of Object.entries(methods)) await expect(role, allowed, call, `${kind}.${name}`)
    }
    for (const [key, allowed] of Object.entries(QUEUE_ROLES) as [QueueKey, readonly Team9Role[]][]) {
      await expect(role, allowed, (b) => b.data.queues[key](), `queue ${key}`)
      await expect(role, allowed, (b) => b.data.metrics[key](), `metric ${key}`)
    }
    await expect(role, [A], (b) => b.records.reset(), 'reset')
  })
}

test('navigation per role in mock mode', () => {
  const keys = (role: Team9Role) => modulesFor(role, true).map((module) => module.key)
  assert.equal(keys(A).length, 10)
  assert.deepEqual(keys(D), ['dashboard', 'drivers', 'fleet', 'dispatch', 'fuel'])
  assert.deepEqual(keys(S), ['dashboard', 'fleet', 'store-room'])
  assert.deepEqual(keys(F), ['dashboard', 'drivers', 'fleet', 'dispatch', 'logs', 'reports'])
})

test('Fleet Auditor receives document status and history, without numbers, references or notes', async () => {
  const admin = signedIn(A)
  const full = (await admin.records.vehicles.get('demo-vehicle-5'))!.full!
  await admin.records.vehicles.update('demo-vehicle-5', { ...full, current_odometer_km: full.current_odometer_km + 10, notes: 'SECRET-NOTE' })
  await admin.records.vehicles.addMaintenance('demo-vehicle-5', { ...service, evidence: 'SECRET-EVIDENCE', notes: 'SECRET-SERVICE-NOTE' })
  // The same storage, now read by the auditor.
  admin.values.set(DEMO_SESSION_KEY, DEMO_ACCOUNTS.find((a) => a.role === F)!.email)
  const view = (await admin.records.vehicles.get('demo-vehicle-5'))!

  assert.equal(view.full, null)
  assert.deepEqual([view.plate_number, view.status, view.compliance], ['DEMO 005', 'on_trip', 'met'])
  const audit = view.audit!
  assert.deepEqual([audit.documents.length, audit.maintenance.length, audit.odometer_logs.length], [5, 2, 1])
  assert.deepEqual(Object.keys(audit.documents[0]).sort(), ['document_type', 'is_verified', 'valid_until'])
  assert.deepEqual(Object.keys(audit.maintenance[0]).sort(), ['id', 'is_verified', 'next_service_due_km', 'odometer_km', 'performed_at', 'service_category', 'service_type'])
  const text = JSON.stringify([view, await admin.records.vehicles.list()])
  for (const hidden of ['SECRET', 'DEMO-EVIDENCE', 'document_number', 'DEMO-LTO_OR', 'verification_evidence', 'ownership', 'mobile', 'email']) {
    assert.ok(!text.includes(hidden), hidden)
  }
})

test('no method returns a restricted field to a limited role', async () => {
  const backend = signedIn(A)
  // One settled trip, partly reversed, so that a payment event, a settlement, a reversal and their outbox events exist.
  await backend.records.dispatch.complete('demo-trip-3', 99_999)
  await backend.records.wallet.simulatePayment('demo-trip-3')
  assert.equal((await backend.records.wallet.settle('demo-trip-3')).posted, true)
  await backend.records.wallet.reverseSettlement(reversal('demo-trip-3', { reason: 'MARK-REVERSAL', issue_reference: 'MARK-REVERSAL' }))
  const { top_up_id } = await backend.records.wallet.recordTopUp(topUp({ reason: 'MARK-TOPUP', external_reference: 'MARK-TOPUP' }))
  await backend.records.wallet.recordCorrection(correction(top_up_id, { reason: 'MARK-TOPUP', issue_reference: 'MARK-TOPUP' }))
  // Plant a marker in every restricted field, then read through every method.
  const saved = JSON.parse(backend.saved.get(RECORDS_KEY)!) as { data: ReturnType<typeof seedRecords> }
  for (const driver of saved.data.drivers) {
    Object.assign(driver, {
      mobile_number: 'MARK-CONTACT', email: 'MARK-DRIVER@x', lto_license_number: `MARK-DRIVER-${driver.id}`,
      ltfrb_accreditation_number: 'MARK-DRIVER', notes: 'MARK-DRIVER', lto_dl_codes: ['MARK-DRIVER'],
    })
    for (const document of driver.documents) document.document_number = 'MARK-DRIVER'
  }
  for (const vehicle of saved.data.vehicles) {
    vehicle.notes = 'MARK-VEHICLE'
    for (const document of vehicle.documents) document.document_number = 'MARK-VEHICLE'
    for (const record of vehicle.maintenance) Object.assign(record, { verification_evidence: 'MARK-VEHICLE', notes: 'MARK-VEHICLE' })
  }
  backend.saved.set(RECORDS_KEY, JSON.stringify(saved))

  const reads: ((b: Backend) => Promise<unknown>)[] = [
    ...['list', 'get'].map((name) => DRIVERS[name][1]),
    ...['list', 'get', 'serviceList', 'serviceGet'].map((name) => VEHICLES[name][1]),
    ...['listBookings', 'getBooking', 'listTrips', 'getTrip', 'assignmentOptions'].map((name) => DISPATCH[name][1]),
    ...(Object.keys(QUEUE_ROLES) as QueueKey[]).map((key) => (b: Backend) => b.data.queues[key]()),
    ...Object.values(WALLET).map(([, call]) => call),
    ...Object.values(LOADERS).map(([, call]) => call),
  ]
  for (const role of [D, S, F] as const) {
    backend.values.set(DEMO_SESSION_KEY, DEMO_ACCOUNTS.find((account) => account.role === role)!.email)
    const returned: unknown[] = []
    for (const read of reads) {
      try { returned.push(await read(backend)) } catch (error) { assert.ok(error instanceof RecordsError && error.code === 'forbidden', String(error)) }
    }
    const text = JSON.stringify(returned)
    assert.ok(!text.includes('MARK-DRIVER'), `${role} received restricted driver data`)
    assert.ok(!text.includes('MARK-VEHICLE'), `${role} received restricted vehicle data`)
    assert.doesNotMatch(text, /MARK-TOPUP|top.?up|correction|adjustment/i, `${role} received top-up or correction data`)
    assert.doesNotMatch(text, /MARK-REVERSAL|reversal|reversed/i, `${role} received reversal data`)
    assert.doesNotMatch(text, /wallet|balance|ledger|centavos|share_bps|hasFinancialRecords|opening|earned|prepaid/i, `${role} received wallet data`)
    assert.doesNotMatch(text, /settlement|outbox|idempotency|correlation|payment_reference|platform_fee|net_share|DEMO-(CASH|PAY|T10)|simulated/i, `${role} received settlement or event data`)
    // Mobile numbers are for dispatch only; the Store Keeper receives no driver at all.
    assert.equal(text.includes('MARK-CONTACT'), role === D, `${role} and mobile numbers`)
    if (role === S) assert.doesNotMatch(text, /DEMO-D\d|Demo","Driver|Demo Driver/)
  }
})

test('only the auditing view carries the audit block', async () => {
  for (const role of [A, D] as const) assert.equal((await signedIn(role).records.vehicles.get('demo-vehicle-5'))!.audit, null)
})
