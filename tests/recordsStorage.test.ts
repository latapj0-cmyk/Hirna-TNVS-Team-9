import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMockBackend, DEMO_SESSION_KEY } from '../src/app/backend/mock/mockBackend.ts'
import { seedRecords } from '../src/app/backend/mock/seed.ts'
import { BACKUP_KEY, createRecordsStore, isDemoRecords, RECORDS_KEY, SCHEMA_VERSION } from '../src/app/backend/mock/storage.ts'
import { driverInput, memory, NOW, refuses, setup, vehicleInput } from './support/records.ts'

const seed = () => seedRecords(NOW)
const envelope = (values: Map<string, string>) => JSON.parse(values.get(RECORDS_KEY)!) as { schemaVersion: number; data: ReturnType<typeof seed> }

test('seed data is written once, with the schema version, and is valid', () => {
  const { store, values } = memory()
  assert.ok(isDemoRecords(seed()))
  createRecordsStore(store, seed).read()
  assert.equal(envelope(values).schemaVersion, SCHEMA_VERSION)
  // A later start, even with a different seed, keeps what is stored.
  const again = createRecordsStore(store, () => ({ drivers: [], vehicles: [], trips: [] })).read()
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
