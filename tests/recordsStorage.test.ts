import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMockBackend, DEMO_SESSION_KEY } from '../src/app/backend/mock/mockBackend.ts'
import { seedRecords } from '../src/app/backend/mock/seed.ts'
import { BACKUP_KEY, createRecordsStore, isDemoRecords, MOCK_CONFIRMED_BOOKING_ID, RECORDS_KEY, SCHEMA_VERSION, V1_BACKUP_KEY } from '../src/app/backend/mock/storage.ts'
import { driverInput, memory, NOW, refuses, setup, vehicleInput } from './support/records.ts'

const seed = () => seedRecords(NOW)
const envelope = (values: Map<string, string>) => JSON.parse(values.get(RECORDS_KEY)!) as { schemaVersion: number; data: ReturnType<typeof seed> }

test('seed data is written once, with the schema version, and is valid', () => {
  const { store, values } = memory()
  assert.ok(isDemoRecords(seed()))
  createRecordsStore(store, seed).read()
  assert.equal(envelope(values).schemaVersion, SCHEMA_VERSION)
  // A later start, even with a different seed, keeps what is stored.
  const again = createRecordsStore(store, () => ({ drivers: [], vehicles: [], bookings: [], trips: [], tripEvents: [] })).read()
  assert.equal(again.drivers.length, 30)
})

test('create, update and delete survive a reload', async () => {
  const { drivers, vehicles, open } = setup()
  const driver = await drivers.create(driverInput())
  const vehicle = await vehicles.create(vehicleInput())
  await drivers.update(driver, driverInput({ last_name: 'Changed' }))
  await drivers.remove('demo-driver-30')
  const next = open()
  assert.equal((await next.drivers.get(driver))?.last_name, 'Changed')
  assert.ok(await next.vehicles.get(vehicle))
  assert.equal(await next.drivers.get('demo-driver-30'), null)
  assert.equal((await next.drivers.list()).length, 30)
})

test('damaged data is reported and left untouched until an explicit reset', async () => {
  for (const raw of ['{not json', '[]', '{"schemaVersion":"1"}', '{"schemaVersion":1,"data":{"drivers":[{}],"vehicles":[],"trips":[]}}', '{"schemaVersion":0,"data":{}}']) {
    const { values, drivers, reset, session } = setup()
    values.set(RECORDS_KEY, raw)
    await assert.rejects(drivers.list(), refuses('corrupt'), raw)
    await assert.rejects(drivers.create(driverInput()), refuses('corrupt'), raw)
    assert.equal(values.get(RECORDS_KEY), raw)
    // Only the administrator may replace it.
    session.role = 'operational_dispatcher'
    await assert.rejects(reset(), refuses('forbidden'))
    assert.equal(values.get(RECORDS_KEY), raw)
    session.role = 'administrator'
    await reset()
    assert.equal(values.get(BACKUP_KEY), raw)
    assert.equal((await drivers.list()).length, 30)
  }
})

test('duplicate identifiers, plates or open assignments count as damaged', () => {
  const accepted = (change: (records: ReturnType<typeof seed>) => void) => {
    const records = seed()
    change(records)
    return isDemoRecords(records)
  }
  assert.equal(accepted((r) => { r.drivers[1].driver_code = r.drivers[0].driver_code.toLowerCase() }), false)
  assert.equal(accepted((r) => { r.vehicles[1].plate_number = 'demo-001' }), false)
  assert.equal(accepted((r) => { r.trips[1].vehicle_id = r.trips[0].vehicle_id }), false)
  assert.equal(accepted((r) => { r.trips[1].driver_id = r.trips[0].driver_id }), false)
  assert.equal(accepted((r) => { r.trips[0].driver_id = 'nobody' }), false)
})

test('data from a newer version is never overwritten silently', async () => {
  const { values, drivers } = setup()
  const raw = JSON.stringify({ schemaVersion: SCHEMA_VERSION + 1, data: {} })
  values.set(RECORDS_KEY, raw)
  await assert.rejects(drivers.list(), refuses('newer_version'))
  await assert.rejects(drivers.create(driverInput()), refuses('newer_version'))
  assert.equal(values.get(RECORDS_KEY), raw)
})

test('an older version is migrated step by step and saved', () => {
  const { store, values } = memory()
  values.set(RECORDS_KEY, JSON.stringify({ schemaVersion: 1, data: seed() }))
  const migrated = createRecordsStore(store, seed, {
    1: (data) => { const records = data as ReturnType<typeof seed>; records.drivers[0].notes = 'migrated'; return records },
  }, 2).read()
  assert.equal(migrated.drivers[0].notes, 'migrated')
  assert.equal(envelope(values).schemaVersion, 2)
})

/** The seed as version 1 saved it: no bookings, events or trip history fields, and vehicle 4 on_trip. */
function versionOne() {
  const { drivers, vehicles, trips } = seed()
  vehicles[3].status = 'on_trip'
  return {
    drivers, vehicles,
    trips: trips.map(({ id, status, assigned_at, driver_id, vehicle_id, pickup_label, dropoff_label }) =>
      ({ id, status, assigned_at, driver_id, vehicle_id, pickup_label, dropoff_label })),
  }
}
const saveVersionOne = (values: Map<string, string>, data: unknown = versionOne()) => {
  const raw = JSON.stringify({ schemaVersion: 1, data })
  values.set(RECORDS_KEY, raw)
  return raw
}

test('version 1 data is migrated without making up history, and the original is kept', () => {
  const { store, values } = memory()
  const old = versionOne()
  old.drivers[0].notes = 'edited by the user'
  const raw = saveVersionOne(values, old)
  const migrated = createRecordsStore(store, seed).read()

  assert.equal(values.get(V1_BACKUP_KEY), raw)
  assert.equal(envelope(values).schemaVersion, 2)
  assert.deepEqual(migrated.drivers, old.drivers)
  assert.deepEqual(migrated.vehicles, old.vehicles) // statuses are not rewritten
  assert.deepEqual(migrated.tripEvents, [])
  migrated.trips.forEach((trip, index) => assert.deepEqual(trip, {
    ...old.trips[index], booking_id: null, started_at: null, completed_at: null, start_odometer_km: null, end_odometer_km: null,
  }))
  // The six approved bookings, none belonging to a trip, then the mock-confirmed one.
  assert.deepEqual(migrated.bookings.map((b) => b.id), [4, 5, 6, 7, 8, 9, 10].map((n) => `demo-booking-${n}`))
  assert.deepEqual(migrated.bookings.filter((b) => b.payment_confirmed_at).map((b) => b.id), [MOCK_CONFIRMED_BOOKING_ID])
  assert.ok(migrated.bookings.every((b) => b.status !== 'assigned'))
  // A second read changes nothing.
  const saved = values.get(RECORDS_KEY)
  createRecordsStore(store, seed).read()
  assert.equal(values.get(RECORDS_KEY), saved)
  // Putting the original back and migrating again gives the same result, with nothing duplicated.
  values.set(RECORDS_KEY, raw)
  assert.deepEqual(createRecordsStore(store, seed).read(), migrated)
  assert.equal(values.get(RECORDS_KEY), saved)
  assert.equal(values.get(V1_BACKUP_KEY), raw)
})

test('a migration that cannot finish leaves version 1 data as it was', () => {
  const full = memory()
  const raw = saveVersionOne(full.values)
  full.fail.write = true
  assert.throws(() => createRecordsStore(full.store, seed).read(), refuses('storage'))
  assert.equal(full.values.get(RECORDS_KEY), raw)

  // The backup fits but the new data does not.
  const partial = memory()
  const original = saveVersionOne(partial.values)
  const store = { ...partial.store, setItem: (key: string, value: string) => {
    if (key === RECORDS_KEY) throw new Error('QuotaExceededError')
    partial.values.set(key, value)
  } }
  assert.throws(() => createRecordsStore(store, seed).read(), refuses('storage'))
  assert.equal(partial.values.get(RECORDS_KEY), original)
  assert.equal(partial.values.get(V1_BACKUP_KEY), original)

  for (const data of [null, {}, { drivers: [], vehicles: [], trips: 'x' }, { drivers: [{}], vehicles: [], trips: [] }, { drivers: [], vehicles: [], trips: [null] }]) {
    const damaged = memory()
    const bad = saveVersionOne(damaged.values, data)
    assert.throws(() => createRecordsStore(damaged.store, seed).read(), refuses('corrupt'), bad)
    assert.equal(damaged.values.get(RECORDS_KEY), bad)
    assert.equal(damaged.values.get(V1_BACKUP_KEY), undefined)
  }
})

test('saved data without the mock-confirmed booking gets it once, and keeps everything else', () => {
  const { store, values, fail } = memory()
  const old = seed()
  old.bookings = old.bookings.filter((b) => b.id !== MOCK_CONFIRMED_BOOKING_ID)
  old.drivers[0].notes = 'edited by the user'
  old.bookings[3].status = 'cancelled'
  const raw = JSON.stringify({ schemaVersion: 2, data: old })
  values.set(RECORDS_KEY, raw)

  // Reading still works when the addition cannot be saved.
  fail.write = true
  assert.equal(createRecordsStore(store, seed).read().bookings.length, 10)
  assert.equal(values.get(RECORDS_KEY), raw)
  fail.write = false

  const first = createRecordsStore(store, seed).read()
  const saved = values.get(RECORDS_KEY)
  for (let load = 0; load < 3; load += 1) createRecordsStore(store, seed).read()
  assert.equal(values.get(RECORDS_KEY), saved)
  assert.equal(first.bookings.filter((b) => b.id === MOCK_CONFIRMED_BOOKING_ID).length, 1)
  assert.deepEqual({ ...first, bookings: first.bookings.filter((b) => b.id !== MOCK_CONFIRMED_BOOKING_ID) }, old)

  // A booking already stored under that id is left as it is, even once assigned or changed.
  const changed = envelope(values)
  changed.data.bookings.find((b) => b.id === MOCK_CONFIRMED_BOOKING_ID)!.status = 'cancelled'
  values.set(RECORDS_KEY, JSON.stringify(changed))
  assert.deepEqual(createRecordsStore(store, seed).read(), changed.data)
})

test('inconsistent booking, trip or event links count as damaged', () => {
  const accepted = (change: (records: ReturnType<typeof seed>) => void) => {
    const records = seed()
    change(records)
    return isDemoRecords(records)
  }
  assert.equal(accepted((r) => { r.trips[1].booking_id = r.trips[0].booking_id }), false)
  assert.equal(accepted((r) => { r.trips[0].booking_id = 'nothing' }), false)
  assert.equal(accepted((r) => { r.bookings[0].status = 'new' }), false)
  assert.equal(accepted((r) => { r.bookings[1].id = r.bookings[0].id }), false)
  assert.equal(accepted((r) => { r.tripEvents[0].trip_id = 'nothing' }), false)
  assert.equal(accepted((r) => { r.tripEvents[1].id = r.tripEvents[0].id }), false)
  assert.equal(accepted((r) => { r.trips[0].start_odometer_km = -1 }), false)
})

test('storage failures are reported and leave saved data unchanged', async () => {
  const blocked = setup()
  blocked.fail.read = true
  await assert.rejects(blocked.drivers.list(), refuses('storage'))

  const full = setup()
  await full.drivers.list()
  const before = full.values.get(RECORDS_KEY)
  full.fail.write = true
  await assert.rejects(full.drivers.create(driverInput()), refuses('storage'))
  await assert.rejects(full.reset(), refuses('storage'))
  assert.equal(full.values.get(RECORDS_KEY), before)

  // Even when the first save fails, the demo can still be read.
  const empty = setup()
  empty.fail.write = true
  assert.equal((await empty.drivers.list()).length, 30)
})

test('reset restores the starting records and keeps a backup; only the administrator may discard data', async () => {
  const { drivers, reset, session, values } = setup()
  await drivers.create(driverInput())
  const changed = values.get(RECORDS_KEY)
  session.role = 'operational_dispatcher'
  await assert.rejects(reset(), refuses('forbidden'))
  session.role = null
  await assert.rejects(reset(), refuses('forbidden'))
  session.role = 'administrator'
  await reset()
  assert.equal(values.get(BACKUP_KEY), changed)
  assert.deepEqual(envelope(values).data, seed())
})

test('changes to records appear in the dashboard queues and counts', async () => {
  const { store, values } = memory()
  values.set(DEMO_SESSION_KEY, 'admin@demo.invalid')
  const { data, records } = createMockBackend(store)
  const registry = records!
  const qualified = await data.metrics.drivers()
  const available = await data.metrics.vehicles()
  const expiring = await data.metrics.compliance()

  const driver = (await registry.drivers.get('demo-driver-6'))!.full!
  await registry.drivers.update(driver.id, { ...driver, status: 'suspended', license_valid_until: '2020-01-01' })
  assert.equal((await registry.drivers.get(driver.id))?.eligibility, 'not_met')
  assert.equal(await data.metrics.drivers(), qualified - 1)
  assert.equal(await data.metrics.compliance(), expiring + 1)

  const vehicle = (await registry.vehicles.get('demo-vehicle-1'))!.full!
  await registry.vehicles.update(vehicle.id, { ...vehicle, status: 'maintenance' })
  assert.equal(await data.metrics.vehicles(), available - 1)

  // A trip shows the current plate of the one stored vehicle, and that vehicle is never listed as available.
  const onTrip = (await registry.vehicles.get('demo-vehicle-4'))!.full!
  await registry.vehicles.update(onTrip.id, { ...onTrip, plate_number: 'DEMO 444' })
  assert.ok((await data.queues.trips()).rows.some((row) => row.cells.includes('DEMO 444')))
  assert.ok(!(await data.queues.vehicles()).rows.some((row) => row.cells.includes('DEMO 444')))
})
