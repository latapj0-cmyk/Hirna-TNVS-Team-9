// The shared record store: validation, atomic changes, failures and reset. Upgrades are in walletMigration.test.ts.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createMockBackend, DEMO_SESSION_KEY } from '../src/app/backend/mock/mockBackend.ts'
import { seedRecords, type DemoRecords } from '../src/app/backend/mock/seed.ts'
import { createRecordsStore, isDemoRecords, LEGACY_RECORDS_KEY, RECORDS_KEY, SCHEMA_VERSION } from '../src/app/backend/mock/storage.ts'
import { driverInput, memory, NOW, refuses, setup, vehicleInput } from './support/records.ts'

const seed = () => seedRecords(NOW)
const envelope = (saved: Map<string, string>) => JSON.parse(saved.get(RECORDS_KEY)!) as { schemaVersion: number; data: DemoRecords }
const open = (backing: ReturnType<typeof memory>, now = NOW) => createRecordsStore(backing.documents, backing.store, () => now)

test('seed data is written once, with the schema version, and is valid', async () => {
  const backing = memory()
  assert.ok(isDemoRecords(seed()))
  await open(backing).read()
  assert.equal(envelope(backing.saved).schemaVersion, SCHEMA_VERSION)
  assert.deepEqual(envelope(backing.saved).data, seed())
  // A later start keeps what is stored, and localStorage gets no record at all.
  const before = [...backing.saved]
  await open(backing, new Date('2027-06-01T00:00:00Z')).read()
  assert.deepEqual([...backing.saved], before)
  assert.equal(backing.values.size, 0)
})

test('create, update and delete survive a reload', async () => {
  const { drivers, vehicles, open: reopen } = setup()
  const driver = await drivers.create(driverInput())
  const vehicle = await vehicles.create(vehicleInput())
  await drivers.update(driver, driverInput({ last_name: 'Changed' }))
  await drivers.remove('demo-driver-12')
  const next = reopen()
  assert.equal((await next.drivers.get(driver))?.last_name, 'Changed')
  assert.ok(await next.vehicles.get(vehicle))
  assert.equal(await next.drivers.get('demo-driver-12'), null)
  assert.equal((await next.drivers.list()).length, 30)
})

test('damaged data is reported and left untouched until an explicit reset', async () => {
  for (const raw of ['{not json', '[]', '{"schemaVersion":"1"}', '{"schemaVersion":2,"data":{}}', '{"schemaVersion":3,"data":{"drivers":[{}],"vehicles":[],"trips":[]}}', '{"schemaVersion":4,"data":{}}', '{"schemaVersion":4}', '{"schemaVersion":5,"data":{}}', '{"schemaVersion":5}', '{"schemaVersion":6,"data":{}}', '{"schemaVersion":6}', '{"schemaVersion":0,"data":{}}']) {
    const { saved, drivers, reset, session } = setup()
    saved.set(RECORDS_KEY, raw)
    await assert.rejects(drivers.list(), refuses('corrupt'), raw)
    await assert.rejects(drivers.create(driverInput()), refuses('corrupt'), raw)
    assert.equal(saved.get(RECORDS_KEY), raw)
    // Only the administrator may replace it.
    session.role = 'operational_dispatcher'
    await assert.rejects(reset(), refuses('forbidden'))
    assert.deepEqual([...saved], [[RECORDS_KEY, raw]])
    session.role = 'administrator'
    await reset()
    assert.equal(saved.get('records.reset-1'), raw)
    assert.equal((await drivers.list()).length, 30)
  }
})

const accepted = (change: (records: DemoRecords) => void) => {
  const records = seed()
  change(records)
  return isDemoRecords(records)
}

test('duplicate identifiers, plates or open assignments count as damaged', () => {
  assert.equal(accepted((r) => { r.drivers[1].driver_code = r.drivers[0].driver_code.toLowerCase() }), false)
  assert.equal(accepted((r) => { r.vehicles[1].plate_number = 'demo-001' }), false)
  assert.equal(accepted((r) => { r.trips[1].vehicle_id = r.trips[0].vehicle_id }), false)
  assert.equal(accepted((r) => { r.trips[1].driver_id = r.trips[0].driver_id }), false)
  assert.equal(accepted((r) => { r.trips[0].driver_id = 'nobody' }), false)
})

test('inconsistent booking, trip or event links count as damaged', () => {
  assert.equal(accepted((r) => { r.trips[1].booking_id = r.trips[0].booking_id }), false)
  assert.equal(accepted((r) => { r.trips[0].booking_id = 'nothing' }), false)
  assert.equal(accepted((r) => { r.bookings[0].status = 'new' }), false)
  assert.equal(accepted((r) => { r.bookings[1].id = r.bookings[0].id }), false)
  assert.equal(accepted((r) => { r.tripEvents[0].trip_id = 'nothing' }), false)
  assert.equal(accepted((r) => { r.tripEvents[1].id = r.tripEvents[0].id }), false)
  assert.equal(accepted((r) => { r.trips[0].start_odometer_km = -1 }), false)
})

test('inconsistent wallets, ledger entries, rates or opening balances count as damaged', () => {
  assert.equal(accepted(() => {}), true)
  const broken: Record<string, (r: DemoRecords) => void> = {
    'balance without an entry': (r) => { r.driverWallets[0].earned_payout_centavos = 1 },
    'balance differs from its entries': (r) => { r.driverWallets[1].prepaid_load_centavos += 1 },
    'fraction of a centavo': (r) => { r.driverWallets[0].earned_payout_centavos = 0.5 },
    'negative balance': (r) => { r.driverWallets[0].earned_payout_centavos = -1 },
    'missing wallet': (r) => { r.driverWallets.shift() },
    'second wallet': (r) => { r.driverWallets.push({ ...r.driverWallets[0] }) },
    'wallet without a driver': (r) => { r.driverWallets[0].driver_id = 'nobody' },
    'changed entry': (r) => { r.walletTransactions[0].amount_centavos += 1 },
    'wrong balance after': (r) => { r.walletTransactions[0].balance_after_centavos += 1 },
    'missing opening entry': (r) => { r.walletTransactions.shift() },
    'repeated opening entry': (r) => {
      r.walletTransactions.push({ ...r.walletTransactions[0], id: 'again', balance_after_centavos: 500_000 })
      r.driverWallets[1].earned_payout_centavos = 500_000
    },
    'opening balance for a driver not on the list': (r) => { r.walletSetup.opening_balance_driver_ids.shift() },
    'two current rates': (r) => { r.fareSplitRules.push({ ...r.fareSplitRules[0], id: 'again' }) },
    'no current rate': (r) => { r.fareSplitRules.shift() },
    'rate above 100%': (r) => { r.fareSplitRules[0].driver_share_bps = 10_001 },
    'zero rate': (r) => { r.fareSplitRules[0].driver_share_bps = 0 },
    'invalid rate on a trip': (r) => { r.trips[0].driver_share_bps = 85.5 },
  }
  for (const [name, change] of Object.entries(broken)) assert.equal(accepted(change), false, name)
})

test('data from a newer version is never changed or reset, wherever it is saved', async () => {
  const raw = JSON.stringify({ schemaVersion: SCHEMA_VERSION + 1, data: {} })
  for (const place of ['saved', 'values'] as const) {
    const context = setup()
    context[place].set(place === 'saved' ? RECORDS_KEY : LEGACY_RECORDS_KEY, raw)
    const before = [[...context.saved], [...context.values]]
    for (const call of [() => context.drivers.list(), () => context.drivers.create(driverInput()), () => context.wallet.settle('demo-trip-3'), () => context.reset()]) {
      await assert.rejects(call(), refuses('newer_version'), place)
      assert.deepEqual([[...context.saved], [...context.values]], before, place)
    }
  }
})

test('a change is saved completely, or not at all', async () => {
  const backing = memory()
  const store = open(backing)
  await store.read()
  const before = [...backing.saved]
  const refused: [string, (r: DemoRecords) => unknown, ReturnType<typeof refuses> | RegExp][] = [
    ['throws halfway', (r) => { r.drivers[0].notes = 'half'; throw new Error('stop') }, /stop/],
    ['leaves the records inconsistent', (r) => { r.driverWallets[0].prepaid_load_centavos = 5 }, refuses('blocked')],
    ['waits for something', async (r) => { r.drivers[0].notes = 'late'; await Promise.resolve() }, /must not wait/],
  ]
  for (const [name, change, expected] of refused) {
    await assert.rejects(store.update(change), expected, name)
    assert.deepEqual([...backing.saved], before, name)
  }
  assert.equal(await store.update((r) => { r.drivers[0].notes = 'done'; return 'result' }), 'result')
  assert.equal((await open(backing).read()).drivers[0].notes, 'done')
})

test('ledger entries, saved trip rates, past rates and the wallet setup can never be altered', async () => {
  const backing = memory()
  const store = open(backing)
  await store.read()
  const before = [...backing.saved]
  const first = (r: DemoRecords) => r.walletTransactions[0]
  const altered: Record<string, (r: DemoRecords) => unknown> = {
    'an entry and its balance together': (r) => {
      first(r).amount_centavos = first(r).balance_after_centavos = 1
      r.driverWallets.find((w) => w.driver_id === first(r).driver_id)!.earned_payout_centavos = 1
    },
    'an entry description': (r) => { first(r).description = 'Trip earnings' },
    'the rate of an assigned trip': (r) => { r.trips[0].driver_share_bps = 9000 },
    'a missing rate filled in later': (r) => { r.trips[3].driver_share_bps = 8500 },
    'a rate in place': (r) => { r.fareSplitRules[0].driver_share_bps = 8000 },
    'the reference date': (r) => { r.walletSetup.eligibility_reference_date = '2027-01-01' },
    'an opening balance removed completely': (r) => {
      const { driver_id } = first(r)
      r.walletTransactions = r.walletTransactions.filter((e) => e.driver_id !== driver_id)
      r.walletSetup.opening_balance_driver_ids = r.walletSetup.opening_balance_driver_ids.filter((id) => id !== driver_id)
      Object.assign(r.driverWallets.find((w) => w.driver_id === driver_id)!, { earned_payout_centavos: 0, prepaid_load_centavos: 0 })
    },
  }
  for (const [name, change] of Object.entries(altered)) {
    await assert.rejects(store.update(change), refuses('blocked'), name)
    assert.deepEqual([...backing.saved], before, name)
  }
})

test('a closed share rate cannot be rewritten or reactivated, and the current one can still be changed', async () => {
  const context = setup()
  await context.wallet.setRate('city_ride', 8000)
  const store = open(context)
  const before = [...context.saved]
  const closed = (r: DemoRecords) => r.fareSplitRules.find((rule) => !rule.is_active)!
  const altered: Record<string, (r: DemoRecords) => void> = {
    'the end date': (r) => { closed(r).effective_until = '2030-01-01T00:00:00.000Z' },
    'who set it': (r) => { closed(r).changed_by = 'administrator' },
    // The current rule is closed in its place, so that there is still exactly one.
    'reactivated': (r) => {
      const past = closed(r)
      const current = r.fareSplitRules.find((rule) => rule.service_type === past.service_type && rule.is_active)!
      Object.assign(past, { is_active: true, effective_until: null })
      Object.assign(current, { is_active: false, effective_until: '2030-01-01T00:00:00.000Z' })
    },
  }
  for (const [name, change] of Object.entries(altered)) {
    await assert.rejects(store.update(change), refuses('blocked'), name)
    assert.deepEqual([...context.saved], before, name)
  }
  await context.wallet.setRate('city_ride', 8250)
  const history = (await context.wallet.listRates()).filter((rule) => rule.service_type === 'city_ride')
  assert.deepEqual(history.map((rule) => [rule.driver_share_bps, rule.is_active]), [[8250, true], [8000, false], [8500, false]])
})

test('changes made at the same time by two instances are all kept', async () => {
  const backing = memory()
  const tabs = [setup('administrator', backing), setup('administrator', backing)]
  await Promise.all(tabs.flatMap((tab, t) => Array.from({ length: 20 }, (_, n) => [
    tab.drivers.create(driverInput({ driver_code: `TAB${t}-D${n}` })),
    tab.vehicles.create(vehicleInput({ vehicle_code: `TAB${t}-V${n}`, plate_number: `TAB${t} ${n}` })),
  ]).flat()))
  const { data } = envelope(backing.saved)
  assert.deepEqual([data.drivers.length, data.vehicles.length, data.driverWallets.length], [70, 49, 70])
})

test('storage failures are reported and leave saved data unchanged', async () => {
  const blocked = setup()
  blocked.fail.read = true
  await assert.rejects(blocked.drivers.list(), refuses('storage'))
  await assert.rejects(blocked.drivers.create(driverInput()), refuses('storage'))
  await assert.rejects(blocked.wallet.getOverview(), refuses('storage'))
  assert.equal(blocked.values.size, 0) // nothing goes to localStorage instead

  const full = setup()
  await full.drivers.list()
  const before = [...full.saved]
  full.fail.write = true
  await assert.rejects(full.drivers.create(driverInput()), refuses('storage'))
  await assert.rejects(full.wallet.setRate('city_ride', 8000), refuses('storage'))
  await assert.rejects(full.reset(), refuses('storage'))
  assert.deepEqual([...full.saved], before)
  assert.equal((await full.drivers.list()).length, 30) // what is saved can still be read

  // Records that cannot be saved are not shown as if they were.
  const empty = setup()
  empty.fail.write = true
  await assert.rejects(empty.drivers.list(), refuses('storage'))
  assert.equal(empty.saved.size, 0)
})

test('reset keeps a backup of every earlier state, and only the administrator may discard data', async () => {
  const { drivers, reset, session, saved } = setup()
  await drivers.create(driverInput())
  const changed = saved.get(RECORDS_KEY)
  for (const role of ['operational_dispatcher', null] as const) {
    session.role = role
    await assert.rejects(reset(), refuses('forbidden'))
  }
  session.role = 'administrator'
  await reset()
  assert.equal(saved.get('records.reset-1'), changed)
  assert.deepEqual(envelope(saved).data, seed())

  await drivers.create(driverInput({ driver_code: 'SECOND' }))
  const second = saved.get(RECORDS_KEY)
  await reset()
  assert.deepEqual([saved.get('records.reset-1'), saved.get('records.reset-2')], [changed, second])
})

test('operational records are written only through the store, and never to localStorage', () => {
  const folder = new URL('../src/app/backend/mock/', import.meta.url)
  for (const file of readdirSync(folder)) {
    const source = readFileSync(new URL(file, folder), 'utf8')
    assert.doesNotMatch(source, /store\.write\(|records\.write\(/, file)
    // The only localStorage writes in the mock backend are the demo sign-in and sign-out.
    if (file === 'mockBackend.ts') assert.deepEqual(source.match(/\.(setItem|removeItem)\([^,)]*/g), ['.setItem(DEMO_SESSION_KEY', '.removeItem(DEMO_SESSION_KEY'])
    else assert.doesNotMatch(source, /\.(setItem|removeItem)\(/, file)
    if (file !== 'storage.ts') assert.doesNotMatch(source, new RegExp(`LEGACY_RECORDS_KEY|'${LEGACY_RECORDS_KEY}'`), file)
  }
})

test('changes to records appear in the dashboard queues and counts', async () => {
  const { store, values, documents } = memory()
  values.set(DEMO_SESSION_KEY, 'admin@demo.invalid')
  const { data, records } = createMockBackend(store, documents)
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
