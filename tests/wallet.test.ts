// Wallet access, and the list of completed trips. Balances, rates and driver records are in walletFoundation.test.ts,
// payment events and settlement in walletSettlement.test.ts, top-ups in walletTopUps.test.ts, corrections in
// walletCorrections.test.ts, reversals in walletReversals.test.ts.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { DocumentStore } from '../src/app/backend/mock/documentStore.ts'
import { createMockBackend, DEMO_ACCOUNTS } from '../src/app/backend/mock/mockBackend.ts'
import type { DemoRecords } from '../src/app/backend/mock/seed.ts'
import { RECORDS_KEY, type KeyValueStore } from '../src/app/backend/mock/storage.ts'
import { canOpen, moduleByKey, moduleForPath, modulesFor } from '../src/app/modules.ts'
import type { WalletRepository } from '../src/features/wallet/types.ts'
import type { Team9Role } from '../src/types/database.ts'
import { correction, memory, NOW, refuses, reversal, setup, topUp } from './support/records.ts'

const REFUSED: readonly (Team9Role | null)[] = ['operational_dispatcher', 'fleet_auditor', 'store_keeper', null]
const wallet = moduleByKey('wallet')!
const stored = (saved: Map<string, string>) => JSON.parse(saved.get(RECORDS_KEY)!) as { schemaVersion: number; data: DemoRecords }
const TOP_UP = topUp()
const METHODS: Record<keyof WalletRepository, (repository: WalletRepository) => Promise<unknown>> = {
  listCompletedTrips: (r) => r.listCompletedTrips(),
  getOverview: (r) => r.getOverview(),
  listRates: (r) => r.listRates(),
  setRate: (r) => r.setRate('city_ride', 8000),
  simulatePayment: (r) => r.simulatePayment('demo-trip-3'),
  settle: (r) => r.settle('demo-trip-3'),
  getTopUps: (r) => r.getTopUps(),
  recordTopUp: (r) => r.recordTopUp(TOP_UP),
  recordCorrection: (r) => r.recordCorrection(correction(`top-up-${TOP_UP.request_id}`)),
  reverseSettlement: (r) => r.reverseSettlement(reversal('demo-trip-3')),
}

/** Every storage call is recorded, so a refused call can be shown to touch nothing. */
function watched() {
  const backing = memory()
  const calls: string[] = []
  const store: KeyValueStore = {
    getItem: (key) => { calls.push(`get ${key}`); return backing.store.getItem(key) },
    setItem: (key, value) => { calls.push(`set ${key}`); backing.store.setItem(key, value) },
    removeItem: (key) => { calls.push(`remove ${key}`); backing.store.removeItem(key) },
  }
  const documents: DocumentStore = {
    read: (key) => { calls.push(`read ${key}`); return backing.documents.read(key) },
    transact: (key, work) => { calls.push(`transact ${key}`); return backing.documents.transact(key, work) },
  }
  return { ...backing, store, documents, calls }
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

test('every wallet route belongs to the module and is wrapped in its guard', () => {
  const app = readFileSync(new URL('../src/app/App.tsx', import.meta.url), 'utf8')
  // The module route wraps every screen in RequireModule; the extra routes must do so themselves.
  assert.match(app, /<RequireModule module=\{module\}>\{screens\[module\.key\]/)
  assert.equal(app.match(/<WalletPage/g)?.length, 1)
  for (const [path, page] of [['settlements', 'SettlementMonitorPage'], ['top-ups', 'TopUpsPage'], ['rates', 'RatePolicyPage']]) {
    assert.ok(app.includes(`path="/wallet/${path}" element={<RequireModule module={moduleByKey('wallet') as AppModule}><${page} /></RequireModule>}`), path)
    assert.equal(app.split(`<${page}`).length, 2)
  }
  for (const path of ['/wallet', '/wallet/settlements', '/wallet/top-ups', '/wallet/rates']) assert.equal(moduleForPath(path), wallet)
  assert.deepEqual([...app.matchAll(/path="(\/wallet[^"]*)"/g)].map((match) => match[1]), ['/wallet/settlements', '/wallet/top-ups', '/wallet/rates'])
})

test('the repository offers the two simulated steps, top-ups, corrections and reversals, and no edit, deletion, adjustment, refund, undo, payout or delivery', () => {
  assert.deepEqual(Object.keys(setup().wallet).sort(), Object.keys(METHODS).sort())
})

test('every wallet method refuses the other roles and signed-out users without touching storage', async () => {
  for (const seeded of [false, true]) {
    const backing = watched()
    const context = setup('administrator', backing)
    if (seeded) await context.wallet.getOverview()
    const before = [...backing.saved]
    backing.calls.length = 0
    for (const role of REFUSED) {
      context.session.role = role
      for (const [name, call] of Object.entries(METHODS)) {
        await assert.rejects(call(context.wallet), (error: unknown) => {
          assert.ok(refuses('forbidden')(error), `${role} ${name}`)
          // The refusal carries a message only: no record, name or amount.
          assert.deepEqual((error as { fields: unknown }).fields, {})
          assert.equal((error as Error).message, 'Your role does not allow this.')
          return true
        })
      }
    }
    assert.deepEqual(backing.calls, [])
    assert.deepEqual([...backing.saved], before)
  }
})

test('damaged records are not reported to a refused role', async () => {
  const context = setup('fleet_auditor')
  context.saved.set(RECORDS_KEY, 'not json')
  await assert.rejects(context.wallet.listCompletedTrips(), refuses('forbidden'))
  context.session.role = 'administrator'
  await assert.rejects(context.wallet.listCompletedTrips(), refuses('corrupt'))
  assert.equal(context.saved.get(RECORDS_KEY), 'not json')
})

test('the demo session decides access, including after sign-out', async () => {
  const backing = watched()
  const backend = createMockBackend(backing.store, backing.documents)
  const list = () => backend.records!.wallet.listCompletedTrips()
  await assert.rejects(list(), refuses('forbidden'))
  for (const account of DEMO_ACCOUNTS) {
    await backend.auth.signIn(account.email, '')
    backing.calls.length = 0
    if (account.role === 'administrator') assert.ok((await list()).length > 0)
    else {
      await assert.rejects(list(), refuses('forbidden'))
      assert.ok(!backing.calls.some((call) => call.endsWith(RECORDS_KEY)), account.role)
    }
  }
  await backend.auth.signIn(DEMO_ACCOUNTS[0].email, '')
  await backend.auth.signOut()
  await assert.rejects(list(), refuses('forbidden'))
})

test('the first read creates the records once; after that no wallet read writes anything', async () => {
  const backing = watched()
  const context = setup('administrator', backing)
  await context.wallet.getOverview()
  const before = [...backing.saved]
  assert.equal(before.length, 1)
  backing.calls.length = 0
  await context.wallet.getOverview()
  await context.wallet.listCompletedTrips()
  await context.wallet.listRates()
  await context.wallet.getTopUps()
  assert.deepEqual(backing.calls, [`read ${RECORDS_KEY}`, `read ${RECORDS_KEY}`, `read ${RECORDS_KEY}`, `read ${RECORDS_KEY}`])
  assert.deepEqual([...backing.saved], before)
})

test('trips without a booking show missing information and nothing is filled in', async () => {
  const rows = await setup().wallet.listCompletedTrips()
  // The starting data has two completed trips, neither with a booking. The cancelled past trip is left out.
  assert.deepEqual(rows.map((row) => row.trip_id).sort(), ['demo-past-trip-1', 'demo-past-trip-2'])
  for (const row of rows) {
    assert.deepEqual([row.service_type, row.payment_method, row.quoted_fare, row.currency, row.driver_share_bps, row.completed_at], [null, null, null, null, null, null])
    assert.equal(row.payment_record, 'unknown')
    assert.deepEqual([row.settlement, row.amounts, row.payment_event, row.settled, row.outbox_event], ['not_settleable', null, null, null, null])
    assert.deepEqual(row.missing, ['Booking link', 'Payment method', 'Quoted fare', 'Completion time', 'Share rate'])
  }
})

test('completing a trip lists it as waiting for payment, with its quote and saved rate, and posts nothing', async () => {
  const context = setup()
  const ids = async () => (await context.wallet.listCompletedTrips()).map((row) => row.trip_id)
  assert.ok(!(await ids()).includes('demo-trip-3')) // in progress
  const before = await context.wallet.getOverview()
  await context.dispatch.complete('demo-trip-3', 99_999)
  await context.dispatch.advance('demo-trip-1', 'arrived') // still active
  const rows = await context.wallet.listCompletedTrips()
  assert.deepEqual(rows.map((row) => row.trip_id)[0], 'demo-trip-3') // dated completions come first
  assert.ok(!rows.some((row) => row.trip_id === 'demo-trip-1' || row.trip_id === 'demo-trip-2'))
  const row = rows[0]
  assert.deepEqual(
    [row.payment_method, row.quoted_fare, row.currency, row.payment_record, row.settlement, row.completed_at, row.driver_share_bps],
    ['cash', 140, 'PHP', 'none', 'awaiting_payment', NOW.toISOString(), 8500])
  assert.deepEqual([row.missing, row.payment_event, row.settled, row.outbox_event], [[], null, null, null])
  // The exact fields: no contact, passenger or document data.
  assert.deepEqual(Object.keys(row).sort(), [
    'amounts', 'balance_centavos', 'completed_at', 'currency', 'driver_code', 'driver_history', 'driver_name', 'driver_share_bps', 'dropoff_label', 'missing', 'outbox_event',
    'payment_event', 'payment_method', 'payment_record', 'pickup_label', 'plate_number', 'quoted_fare', 'reversals', 'service_type', 'settled', 'settlement', 'trip_id',
  ])
  assert.deepEqual([row.reversals, row.driver_history], [[], []])
  // Completion posts nothing: balances and ledger are exactly as they were.
  assert.deepEqual(await context.wallet.getOverview(), before)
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
  assert.deepEqual([row.payment_method, row.payment_record, row.settlement], ['gcash', 'mock_confirmation', 'awaiting_payment'])
})

test('a completed Metered Taxi trip waits for a verified meter reading, whatever its quote and rate', async () => {
  const context = setup()
  await context.wallet.listRates()
  const records = stored(context.saved)
  records.data.bookings[3].service_type = 'metered_taxi'
  context.saved.set(RECORDS_KEY, JSON.stringify(records))
  const tripId = await context.dispatch.assign('demo-booking-4', 'demo-driver-2', 'demo-vehicle-1')
  for (const status of ['driver_en_route', 'arrived', 'passenger_onboard', 'in_progress'] as const) await context.dispatch.advance(tripId, status)
  await context.dispatch.complete(tripId, 99_999)
  const row = (await context.wallet.listCompletedTrips()).find((candidate) => candidate.trip_id === tripId)!
  assert.deepEqual([row.settlement, row.driver_share_bps, row.missing], ['awaiting_fare', 9500, ['Verified meter reading']])
})

test('no completed trips gives an empty list', async () => {
  const context = setup()
  await context.wallet.listCompletedTrips()
  const records = stored(context.saved)
  records.data.trips = records.data.trips.filter((trip) => trip.status !== 'completed')
  context.saved.set(RECORDS_KEY, JSON.stringify(records))
  assert.deepEqual(await context.wallet.listCompletedTrips(), [])
})

test('the wallet makes no network request', async () => {
  const original = globalThis.fetch
  let requests = 0
  globalThis.fetch = () => { requests += 1; return Promise.reject(new Error('blocked')) }
  try {
    const context = setup()
    await context.dispatch.complete('demo-trip-3', 99_999)
    for (const call of Object.values(METHODS)) await call(context.wallet)
    const [row] = await context.wallet.listCompletedTrips()
    assert.deepEqual([row.settlement, row.reversals.length], ['settled', 1])
  } finally {
    globalThis.fetch = original
  }
  assert.equal(requests, 0)
  for (const file of ['app/backend/mock/walletRepository.ts', 'app/backend/mock/topUps.ts', 'app/backend/mock/corrections.ts', 'app/backend/mock/reversals.ts', 'app/backend/mock/settlement.ts', 'app/backend/mock/documentStore.ts', 'features/wallet/types.ts', 'features/wallet/rules.ts',
    'features/wallet/parts.tsx', 'features/wallet/WalletPage.tsx', 'features/wallet/RatePolicyPage.tsx', 'features/wallet/SettlementMonitorPage.tsx', 'features/wallet/TopUpsPage.tsx', 'features/wallet/CorrectionCard.tsx', 'features/wallet/ReversalCard.tsx']) {
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
    assert.doesNotMatch(source, /supabase|fetch\(|XMLHttpRequest|WebSocket/i, file)
  }
})

test('the module lists what is not built', () => {
  const missing = wallet.notBuilt!.join(' ')
  for (const word of [/payment confirmation/, /Meter readings/, /Real top-up payments/, /Adjustments that do not correct a top-up/, /passenger refunds/, /reversing a reversal/, /Payout/, /Delivery to Team 5/]) assert.match(missing, word)
})
