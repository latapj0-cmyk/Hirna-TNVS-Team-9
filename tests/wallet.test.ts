import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createMockBackend, DEMO_ACCOUNTS } from '../src/app/backend/mock/mockBackend.ts'
import { createRecords } from '../src/app/backend/mock/repositories.ts'
import { seedRecords } from '../src/app/backend/mock/seed.ts'
import { createRecordsStore, MOCK_CONFIRMED_BOOKING_ID, RECORDS_KEY, SCHEMA_VERSION, V1_BACKUP_KEY, type KeyValueStore } from '../src/app/backend/mock/storage.ts'
import { canOpen, moduleByKey, moduleForPath, modulesFor } from '../src/app/modules.ts'
import type { Team9Role } from '../src/types/database.ts'
import { memory, NOW, refuses, setup } from './support/records.ts'

const REFUSED: readonly (Team9Role | null)[] = ['operational_dispatcher', 'fleet_auditor', 'store_keeper', null]
const wallet = moduleByKey('wallet')!
type Stored = { schemaVersion: number; data: ReturnType<typeof seedRecords> }
const stored = (values: Map<string, string>) => JSON.parse(values.get(RECORDS_KEY)!) as Stored

/** Every storage call is recorded, so a refused call can be shown to touch nothing. */
function watched() {
  const backing = memory()
  const calls: string[] = []
  const store: KeyValueStore = {
    getItem: (key) => { calls.push(`get ${key}`); return backing.store.getItem(key) },
    setItem: (key, value) => { calls.push(`set ${key}`); backing.store.setItem(key, value) },
    removeItem: (key) => { calls.push(`remove ${key}`); backing.store.removeItem(key) },
  }
  return { ...backing, store, calls }
}

test('only the administrator can open the wallet module, with or without record screens', () => {
  for (const records of [false, true]) {
    assert.equal(canOpen('administrator', wallet, records), true)
    for (const role of REFUSED) {
      if (role === null) continue // signed out never reaches a module: RequireAuth redirects first
      assert.equal(canOpen(role, wallet, records), false, role)
      assert.ok(!modulesFor(role, records).includes(wallet), role)
    }
  }
})

test('both wallet routes belong to the module and are wrapped in its guard', () => {
  for (const path of ['/wallet', '/wallet/settlements']) assert.equal(moduleForPath(path), wallet)
  const app = readFileSync(new URL('../src/app/App.tsx', import.meta.url), 'utf8')
  // The module route wraps every screen in RequireModule; the extra route must do so itself.
  assert.match(app, /<RequireModule module=\{module\}>\{screens\[module\.key\]/)
  assert.match(app, /path="\/wallet\/settlements" element=\{<RequireModule module=\{moduleByKey\('wallet'\) as AppModule\}><SettlementMonitorPage \/><\/RequireModule>\}/)
  assert.equal(app.match(/<SettlementMonitorPage/g)?.length, 1)
  assert.equal(app.match(/<WalletPage/g)?.length, 1)
})

test('the wallet repository offers only a read, and no other method', () => {
  assert.deepEqual(Object.keys(setup().wallet), ['listCompletedTrips'])
})

test('every wallet method refuses the other roles and signed-out users without touching storage', async () => {
  for (const seeded of [false, true]) {
    const backing = watched()
    const session: { role: Team9Role | null } = { role: 'administrator' }
    const records = createRecords(createRecordsStore(backing.store, () => seedRecords(NOW)), () => session.role, () => NOW)
    if (seeded) await records.wallet.listCompletedTrips()
    const before = [...backing.values]
    backing.calls.length = 0
    for (const role of REFUSED) {
      session.role = role
      for (const [name, method] of Object.entries(records.wallet)) {
        await assert.rejects(method(), (error: unknown) => {
          assert.ok(refuses('forbidden')(error), `${role} ${name}`)
          // The refusal carries a message only: no record, name or amount.
          assert.deepEqual((error as { fields: unknown }).fields, {})
          assert.equal((error as Error).message, 'Your role does not allow this.')
          return true
        })
      }
    }
    assert.deepEqual(backing.calls, [])
    assert.deepEqual([...backing.values], before)
  }
})

test('damaged records are not reported to a refused role', async () => {
  const context = setup('fleet_auditor')
  context.values.set(RECORDS_KEY, 'not json')
  await assert.rejects(context.wallet.listCompletedTrips(), refuses('forbidden'))
  context.session.role = 'administrator'
  await assert.rejects(context.wallet.listCompletedTrips(), refuses('corrupt'))
  assert.equal(context.values.get(RECORDS_KEY), 'not json')
})

test('the demo session decides access, including after sign-out', async () => {
  const backing = watched()
  const backend = createMockBackend(backing.store)
  const list = () => backend.records!.wallet.listCompletedTrips()
  await assert.rejects(list(), refuses('forbidden'))
  for (const account of DEMO_ACCOUNTS) {
    await backend.auth.signIn(account.email, '')
    backing.calls.length = 0
    if (account.role === 'administrator') assert.ok((await list()).length > 0)
    else {
      await assert.rejects(list(), refuses('forbidden'))
      assert.ok(!backing.calls.some((call) => call.includes(RECORDS_KEY)), account.role)
    }
  }
  await backend.auth.signIn(DEMO_ACCOUNTS[0].email, '')
  await backend.auth.signOut()
  await assert.rejects(list(), refuses('forbidden'))
})

test('trips without a booking show missing information and nothing is filled in', async () => {
  const rows = await setup().wallet.listCompletedTrips()
  // The starting data has two completed trips, neither with a booking. The cancelled past trip is left out.
  assert.deepEqual(rows.map((row) => row.trip_id).sort(), ['demo-past-trip-1', 'demo-past-trip-2'])
  for (const row of rows) {
    assert.deepEqual([row.payment_method, row.quoted_fare, row.currency, row.completed_at], [null, null, null, null])
    assert.equal(row.payment_record, 'unknown')
    assert.equal(row.settlement, 'not_settled')
    assert.deepEqual(row.missing, ['Booking link', 'Payment method', 'Quoted fare', 'Completion time'])
  }
})

test('completing a trip lists it as unsettled, with its quote and no share, fee or payment', async () => {
  const context = setup()
  const ids = async () => (await context.wallet.listCompletedTrips()).map((row) => row.trip_id)
  assert.ok(!(await ids()).includes('demo-trip-3')) // in progress
  await context.dispatch.complete('demo-trip-3', 99_999)
  await context.dispatch.advance('demo-trip-1', 'arrived') // still active
  const rows = await context.wallet.listCompletedTrips()
  assert.deepEqual(rows.map((row) => row.trip_id)[0], 'demo-trip-3') // dated completions come first
  assert.ok(!rows.some((row) => row.trip_id === 'demo-trip-1' || row.trip_id === 'demo-trip-2'))
  const row = rows[0]
  assert.deepEqual(
    [row.payment_method, row.quoted_fare, row.currency, row.payment_record, row.settlement, row.completed_at],
    ['cash', 140, 'PHP', 'none', 'not_settled', NOW.toISOString()])
  assert.deepEqual(row.missing, [])
  // The exact fields: no amount collected, share, fee, earning, balance, contact or passenger data.
  assert.deepEqual(Object.keys(row).sort(), [
    'completed_at', 'currency', 'driver_code', 'driver_name', 'dropoff_label', 'missing', 'payment_method',
    'payment_record', 'pickup_label', 'plate_number', 'quoted_fare', 'settlement', 'trip_id',
  ])
})

test('a cancelled trip is not listed, and a mock confirmation is not a payment or settlement', async () => {
  const context = setup()
  await context.dispatch.close('demo-trip-1', 'no_show', 'Demo reason')
  const tripId = await context.dispatch.assign('demo-booking-10', 'demo-driver-2', 'demo-vehicle-1')
  for (const status of ['driver_en_route', 'arrived', 'passenger_onboard', 'in_progress'] as const) {
    await context.dispatch.advance(tripId, status)
  }
  await context.dispatch.complete(tripId, 99_999)
  const rows = await context.wallet.listCompletedTrips()
  assert.ok(!rows.some((row) => row.trip_id === 'demo-trip-1'))
  const row = rows.find((candidate) => candidate.trip_id === tripId)!
  assert.deepEqual([row.payment_method, row.payment_record, row.settlement], ['gcash', 'mock_confirmation', 'not_settled'])
})

test('reading adds nothing to storage: same schema version, no wallet or money records', async () => {
  const context = setup()
  await context.dispatch.complete('demo-trip-3', 99_999)
  const before = context.values.get(RECORDS_KEY)
  await context.wallet.listCompletedTrips()
  assert.equal(context.values.get(RECORDS_KEY), before)
  assert.equal(SCHEMA_VERSION, 2)
  assert.deepEqual(Object.keys(stored(context.values).data).sort(), ['bookings', 'drivers', 'tripEvents', 'trips', 'vehicles'])
  assert.deepEqual([...context.values.keys()], [RECORDS_KEY])
})

/** Opens the wallet as the administrator over whatever is saved, and reports what was written. */
async function openWallet(saved?: string) {
  const backing = watched()
  if (saved !== undefined) backing.values.set(RECORDS_KEY, saved)
  const { wallet } = createRecords(createRecordsStore(backing.store, () => seedRecords(NOW)), () => 'administrator', () => NOW)
  const rows = await wallet.listCompletedTrips() // the only data call either wallet screen makes
  const writes = backing.calls.filter((call) => !call.startsWith('get '))
  return { ...backing, wallet, rows, writes }
}

const envelope = (data: unknown, schemaVersion = SCHEMA_VERSION) => JSON.stringify({ schemaVersion, data })

/** Only the five demo collections, only the fields the seed has, and nothing about balances or settlement. */
function assertNoFinancialRecords(values: Map<string, string>) {
  const seed = seedRecords(NOW)
  const { data } = stored(values)
  assert.deepEqual(Object.keys(data).sort(), Object.keys(seed).sort())
  for (const key of Object.keys(seed) as (keyof typeof seed)[]) {
    const known = new Set(seed[key].flatMap((record) => Object.keys(record)))
    for (const record of data[key]) for (const field of Object.keys(record)) assert.ok(known.has(field), `${key}.${field}`)
  }
  for (const value of values.values()) {
    assert.doesNotMatch(value, /wallet|balance|transaction|ledger|settle|payout|earning|commission|platform_fee|net_share/i)
  }
  // The one confirmation is the seeded mock; reading confirms no other payment.
  assert.deepEqual(data.bookings.filter((b) => b.payment_confirmed_at).map((b) => b.id), [MOCK_CONFIRMED_BOOKING_ID])
}

test('opening the wallet with no saved data initializes the shared demo data once, and nothing financial', async () => {
  const opened = await openWallet()
  assert.deepEqual(opened.writes, [`set ${RECORDS_KEY}`])
  assert.equal(opened.values.get(RECORDS_KEY), envelope(seedRecords(NOW)))
  assert.deepEqual([...opened.values.keys()], [RECORDS_KEY])
  assertNoFinancialRecords(opened.values)

  opened.calls.length = 0
  await opened.wallet.listCompletedTrips()
  assert.deepEqual(opened.calls, [`get ${RECORDS_KEY}`])
})

test('opening the wallet with version 1 data backs it up and upgrades it, and creates nothing financial', async () => {
  const { drivers, vehicles, trips } = seedRecords(NOW)
  const raw = envelope({
    drivers, vehicles,
    trips: trips.map(({ id, status, assigned_at, driver_id, vehicle_id, pickup_label, dropoff_label }) =>
      ({ id, status, assigned_at, driver_id, vehicle_id, pickup_label, dropoff_label })),
  }, 1)
  const opened = await openWallet(raw)

  // The backup comes first; then the upgraded data, then the mock-confirmed booking.
  assert.deepEqual(opened.writes, [`set ${V1_BACKUP_KEY}`, `set ${RECORDS_KEY}`, `set ${RECORDS_KEY}`])
  assert.equal(opened.values.get(V1_BACKUP_KEY), raw)
  assert.equal(stored(opened.values).schemaVersion, 2)
  assert.deepEqual([...opened.values.keys()].sort(), [RECORDS_KEY, V1_BACKUP_KEY])
  assertNoFinancialRecords(opened.values)
  // Upgraded history stays unlinked: no method, fare or completion time is made up.
  assert.ok(opened.rows.length > 0)
  for (const row of opened.rows) {
    assert.deepEqual([row.payment_method, row.quoted_fare, row.completed_at, row.settlement], [null, null, null, 'not_settled'])
  }

  opened.calls.length = 0
  await opened.wallet.listCompletedTrips()
  assert.deepEqual(opened.calls, [`get ${RECORDS_KEY}`])
})

test('opening the wallet with current version 2 data changes nothing in storage', async () => {
  const data = seedRecords(NOW)
  data.drivers[0].notes = 'edited by the user'
  // Spacing the app would not write itself, so any rewrite would show.
  const raw = JSON.stringify({ schemaVersion: 2, data }, null, 2)
  const opened = await openWallet(raw)
  await opened.wallet.listCompletedTrips()
  assert.deepEqual(opened.writes, [])
  assert.deepEqual([...opened.values], [[RECORDS_KEY, raw]])
  assertNoFinancialRecords(opened.values)
})

test('version 2 data saved before the mock-confirmed booking gets only that booking, once', async () => {
  const data = seedRecords(NOW)
  data.bookings = data.bookings.filter((booking) => booking.id !== MOCK_CONFIRMED_BOOKING_ID)
  const opened = await openWallet(envelope(data))
  assert.deepEqual(opened.writes, [`set ${RECORDS_KEY}`])
  const { bookings, ...rest } = stored(opened.values).data
  assert.deepEqual(bookings.slice(0, -1), data.bookings)
  assert.equal(bookings.at(-1)!.id, MOCK_CONFIRMED_BOOKING_ID)
  assert.deepEqual(rest, { drivers: data.drivers, vehicles: data.vehicles, trips: data.trips, tripEvents: data.tripEvents })
  assertNoFinancialRecords(opened.values)

  opened.calls.length = 0
  await opened.wallet.listCompletedTrips()
  assert.deepEqual(opened.calls, [`get ${RECORDS_KEY}`])
})

test('no completed trips gives an empty list', async () => {
  const context = setup()
  await context.wallet.listCompletedTrips()
  const saved = stored(context.values)
  saved.data.trips = saved.data.trips.filter((trip) => trip.status !== 'completed')
  context.values.set(RECORDS_KEY, JSON.stringify(saved))
  assert.deepEqual(await context.wallet.listCompletedTrips(), [])
})

test('the wallet read makes no network request', async () => {
  const original = globalThis.fetch
  let requests = 0
  globalThis.fetch = () => { requests += 1; return Promise.reject(new Error('blocked')) }
  try {
    await setup().wallet.listCompletedTrips()
  } finally {
    globalThis.fetch = original
  }
  assert.equal(requests, 0)
  for (const file of ['app/backend/mock/walletRepository.ts', 'features/wallet/types.ts', 'features/wallet/parts.tsx',
    'features/wallet/WalletPage.tsx', 'features/wallet/SettlementMonitorPage.tsx']) {
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
    assert.doesNotMatch(source, /supabase|fetch\(|XMLHttpRequest|WebSocket/i, file)
  }
})

test('the module lists what is not built', () => {
  const missing = wallet.notBuilt!.join(' ')
  for (const word of [/Prepaid Load/, /Settlement/, /adjustments/, /Payout/, /Team 5/]) assert.match(missing, word)
})
