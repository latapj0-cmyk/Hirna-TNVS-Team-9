// Simulated prepaid-load top-ups: who, how much, references, repeats, failures and what can never be altered. Upgrades
// are in walletMigration.test.ts, and two real tabs in tests/browser/tabs.mjs.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRecords } from '../src/app/backend/mock/repositories.ts'
import { seedRecords, type DemoRecords } from '../src/app/backend/mock/seed.ts'
import { createRecordsStore, isDemoRecords, permanent, RECORDS_KEY } from '../src/app/backend/mock/storage.ts'
import { postTopUp, topUpsAgree } from '../src/app/backend/mock/topUps.ts'
import { cleanReference, parsePesos, referenceKey } from '../src/features/wallet/rules.ts'
import type { TopUpRequest } from '../src/features/wallet/types.ts'
import { isRequestId, newRequestId, RecordsError } from '../src/lib/records.ts'
import { driverInput, memory, NOW, refuses, setup, topUp } from './support/records.ts'

type App = ReturnType<typeof setup>
const stored = (app: Pick<App, 'saved'>) => (JSON.parse(app.saved.get(RECORDS_KEY)!) as { data: DemoRecords }).data
const balances = (records: DemoRecords, driver = 'demo-driver-6') => {
  const wallet = records.driverWallets.find((candidate) => candidate.driver_id === driver)!
  return [wallet.earned_payout_centavos, wallet.prepaid_load_centavos]
}
/** Refused, and the saved text is exactly as before. */
async function refused(app: App, request: TopUpRequest, code: RecordsError['code'], field?: string) {
  await app.wallet.getOverview()
  const text = app.saved.get(RECORDS_KEY)
  await assert.rejects(app.wallet.recordTopUp(request), refuses(code, field), JSON.stringify(request))
  assert.equal(app.saved.get(RECORDS_KEY), text)
}

// ---- What is typed ----

test('typed pesos become whole centavos without a fraction, and anything else is refused', () => {
  for (const [text, centavos] of [
    ['1', 100], ['0.99', 99], ['1.1', 110], ['1.15', 115], ['0.29', 29], ['8.41', 841], ['1,000', 100_000], ['50,000.00', 5_000_000], ['50000.01', 5_000_001], [' 500 ', 50_000], ['0', 0],
  ] as const) assert.equal(parsePesos(text), centavos, text)
  for (const text of ['', ' ', '-5', '+5', '1.005', '1.', '.5', '1e3', '0x10', '₱5', 'NaN', 'Infinity', '1,00', '10,00.00', '0,500', '1 000', '1,0000', '٥']) assert.equal(parsePesos(text), null, text)
  // Every centavo of the first ₱200 comes back exactly.
  for (let n = 0; n < 20_000; n += 1) assert.equal(parsePesos(`${Math.floor(n / 100)}.${String(n % 100).padStart(2, '0')}`), n)
})

test('references are compared without spacing and letter case', () => {
  for (const same of ['OR 12 a', '  or 12 A ', 'Or\t12\n\na', 'OR  12   A']) assert.equal(referenceKey(same), 'or 12 a')
  assert.notEqual(referenceKey('OR12a'), referenceKey('OR 12 a')) // a space that is missing is a difference
  assert.deepEqual(['  OR   12 ', '', '   ', null].map(cleanReference), ['OR 12', null, null, null])
})

test('request IDs are random, and are made also where randomUUID is missing', () => {
  assert.equal(new Set(Array.from({ length: 1_000 }, newRequestId)).size, 1_000)
  const { randomUUID } = globalThis.crypto
  try {
    Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true, writable: true })
    const ids = Array.from({ length: 1_000 }, newRequestId)
    assert.ok(new Set(ids).size === 1_000 && ids.every((id) => isRequestId(id) && id.length === 32))
  } finally {
    Object.defineProperty(globalThis.crypto, 'randomUUID', { value: randomUUID, configurable: true, writable: true })
  }
  assert.ok(isRequestId(newRequestId()))
})

// ---- One top-up ----

test('a top-up adds one record, one ledger entry and the load, together, and touches nothing else', async () => {
  const app = setup()
  await app.wallet.getOverview()
  const before = stored(app)
  const request = topUp({ amount_centavos: 50_000, external_reference: '  OR   12 ', reason: '  Sample reason ' })
  const id = `top-up-${request.request_id}`
  assert.deepEqual(await app.wallet.recordTopUp(request), { posted: true, top_up_id: id })

  const after = stored(app)
  assert.deepEqual(after.walletTopUps, [{
    id, request_id: request.request_id, driver_id: 'demo-driver-6', amount_centavos: 50_000, currency: 'PHP', external_reference: 'OR 12', reason: 'Sample reason',
    wallet_transaction_id: `ledger-${id}`, recorded_by: 'administrator', created_at: NOW.toISOString(), simulated: true,
  }])
  assert.deepEqual(after.walletTransactions.slice(46), [{
    id: `ledger-${id}`, driver_id: 'demo-driver-6', wallet_kind: 'prepaid_load', transaction_type: 'top_up', direction: 'credit', amount_centavos: 50_000, trip_id: null,
    description: 'Simulated top-up. No payment was received and no money moved.', created_at: NOW.toISOString(), balance_after_centavos: 52_000,
  }])
  assert.deepEqual(balances(after), [250_000, 52_000]) // the earned balance is not touched
  // Undo those three and the records are the old ones: no event, settlement, driver, vehicle, trip or other wallet differs.
  const rest = structuredClone(after)
  rest.walletTopUps.pop()
  rest.walletTransactions.pop()
  Object.assign(rest.driverWallets[5], before.driverWallets[5])
  assert.deepEqual(rest, before)
  assert.deepEqual(after.integrationEvents, [])
})

test('the list shows every driver with the load and last top-up, and the top-ups newest first', async () => {
  const backing = memory()
  let minute = 0
  const app = createRecords(createRecordsStore(backing.documents, backing.store, () => NOW), () => 'administrator', () => new Date(NOW.getTime() + minute * 60_000))
  for (const [n, amount] of [[0, 100], [1, 200], [2, 300]]) {
    minute = n
    await app.wallet.recordTopUp(topUp({ amount_centavos: amount, external_reference: n === 2 ? 'Third' : null, seen_top_ups: n }))
  }
  const { drivers, top_ups } = await app.wallet.getTopUps()
  assert.deepEqual(top_ups.map((row) => [row.amount_centavos, row.balance_after_centavos]), [[300, 2_600], [200, 2_300], [100, 2_100]])
  assert.deepEqual(Object.keys(top_ups[0]).sort(), [
    'amount_centavos', 'balance_after_centavos', 'corrections', 'created_at', 'currency', 'driver_code', 'driver_id', 'driver_name', 'external_reference', 'id', 'net_correction_centavos', 'reason', 'recorded_by', 'simulated', 'wallet_transaction_id'])
  assert.equal(drivers.length, 30)
  assert.deepEqual(drivers[5], {
    driver_id: 'demo-driver-6', driver_code: 'DEMO-D006', driver_name: 'Demo Driver 6', driver_status: 'qualified', prepaid_load_centavos: 2_600, top_up_count: 3, history: [],
    last_top_up: { amount_centavos: 300, external_reference: 'Third', created_at: new Date(NOW.getTime() + 120_000).toISOString() },
  })
  assert.deepEqual([drivers[0].top_up_count, drivers[0].last_top_up], [0, null])
})

// ---- Amount, reason and driver ----

test('₱1.00 and ₱50,000.00 are accepted; one centavo less or more, and anything that is not whole centavos, is refused', async () => {
  for (const amount of [100, 5_000_000]) {
    const app = setup()
    assert.equal((await app.wallet.recordTopUp(topUp({ amount_centavos: amount }))).posted, true)
    assert.deepEqual(balances(stored(app)), [250_000, 2_000 + amount])
  }
  const app = setup()
  for (const amount of [99, 1, 0, -0, -100, 5_000_001, 100.5, 0.1 + 0.2, Number.NaN, Infinity, -Infinity, Number.MAX_VALUE, '500', null, undefined, 500n]) {
    await app.wallet.getOverview()
    const text = app.saved.get(RECORDS_KEY)
    await assert.rejects(app.wallet.recordTopUp(topUp({ amount_centavos: amount as number })), refuses('invalid', 'amount'), String(amount))
    assert.equal(app.saved.get(RECORDS_KEY), text)
  }
})

test('there is no limit on the total: several top-ups together may exceed ₱50,000', async () => {
  const app = setup()
  for (let n = 0; n < 3; n += 1) assert.equal((await app.wallet.recordTopUp(topUp({ amount_centavos: 5_000_000, seen_top_ups: n }))).posted, true)
  assert.deepEqual(balances(stored(app)), [250_000, 15_002_000])
})

test('a reason is required', async () => {
  for (const reason of ['', '   ', '\n\t', null, undefined, 5]) await refused(setup(), topUp({ reason: reason as string }), 'invalid', 'reason')
})

test('a driver of any status can be topped up, and stays as ineligible as before; an unknown or deleted one cannot', async () => {
  const app = setup()
  const own = await app.drivers.create(driverInput()) // pending, with an empty wallet
  const drivers = { 'demo-driver-2': 'qualified', [own]: 'pending', 'demo-driver-10': 'suspended', 'demo-driver-11': 'inactive', 'demo-driver-12': 'disqualified' }
  for (const [id, status] of Object.entries(drivers)) {
    const before = await app.drivers.get(id)
    const options = await app.dispatch.assignmentOptions('demo-booking-4')
    const [, load] = balances(stored(app), id)
    await app.wallet.recordTopUp(topUp({ driver_id: id }))
    const after = await app.drivers.get(id)
    assert.deepEqual([after!.status, balances(stored(app), id)[1]], [status, load + 50_000])
    // Only the fact that there is a wallet history may differ.
    assert.deepEqual({ ...after, hasFinancialRecords: true }, { ...before, hasFinancialRecords: true })
    assert.deepEqual(await app.dispatch.assignmentOptions('demo-booking-4'), options)
    await assert.rejects(app.drivers.remove(id), refuses('blocked'))
  }
  await refused(app, topUp({ driver_id: 'nobody' }), 'not_found')
  for (const id of ['', null, undefined]) await refused(app, topUp({ driver_id: id as string }), 'invalid', 'driver_id')
  const gone = await app.drivers.create(driverInput({ driver_code: 'GONE' }))
  await app.drivers.remove(gone)
  await refused(app, topUp({ driver_id: gone }), 'not_found')
})

// ---- References ----

test('a reference is used once per driver, whatever its spacing and letter case; another driver can use it, and none is needed', async () => {
  const app = setup()
  await app.wallet.recordTopUp(topUp({ external_reference: 'OR 12-a' }))
  for (const external_reference of ['OR 12-a', ' or  12-A ', 'Or\t12-a']) await refused(app, topUp({ external_reference, seen_top_ups: 1 }), 'invalid', 'external_reference')
  await refused(app, topUp({ external_reference: 5 as unknown as string, seen_top_ups: 1 }), 'invalid', 'external_reference')
  assert.equal((await app.wallet.recordTopUp(topUp({ external_reference: 'or 12-A', driver_id: 'demo-driver-2' }))).posted, true)
  for (const [n, external_reference] of [[1, 'OR 13'], [2, null], [3, ''], [4, '  ']] as const) {
    assert.equal((await app.wallet.recordTopUp(topUp({ external_reference, seen_top_ups: n }))).posted, true, String(external_reference))
  }
  assert.deepEqual(stored(app).walletTopUps.map((row) => row.external_reference), ['OR 12-a', 'or 12-A', 'OR 13', null, null, null])
})

// ---- Repeats ----

test('the same request is recorded once, from one instance or several, at once or later', async () => {
  const app = setup()
  const request = topUp({ external_reference: 'OR 1' })
  const tabs = Array.from({ length: 6 }, () => app.open())
  const results = await Promise.all(tabs.map((tab) => tab.wallet.recordTopUp(request)))
  assert.equal(results.filter((result) => result.posted).length, 1)
  assert.equal(new Set(results.map((result) => result.top_up_id)).size, 1)
  const text = app.saved.get(RECORDS_KEY)
  // Repeated with the count the screen has now, and with spacing that means the same.
  assert.equal((await app.wallet.recordTopUp({ ...request, seen_top_ups: 1 })).posted, false)
  assert.equal((await app.wallet.recordTopUp({ ...request, external_reference: ' OR  1 ', reason: ' Sample reason ' })).posted, false)
  assert.equal(app.saved.get(RECORDS_KEY), text)
  assert.deepEqual([stored(app).walletTopUps.length, balances(stored(app))], [1, [250_000, 52_000]])
})

test('a request ID that was used cannot carry other details, and one that is missing or malformed is refused', async () => {
  const app = setup()
  const request = topUp({ external_reference: 'OR 1' })
  await app.wallet.recordTopUp(request)
  for (const change of [{ amount_centavos: 50_001 }, { driver_id: 'demo-driver-2' }, { external_reference: 'OR 2' }, { external_reference: null }, { reason: 'Another reason' }]) {
    for (const seen_top_ups of [0, 1]) await refused(app, { ...request, ...change, seen_top_ups }, 'blocked')
  }
  for (const id of ['', 'x', 'top-up-1', `${newRequestId()} `, newRequestId().toUpperCase().replace(/^./, 'A'), null, undefined]) await refused(app, topUp({ request_id: id as string, seen_top_ups: 1 }), 'invalid')
})

test('a second top-up from a screen that did not know of the first is refused, and accepted once it does', async () => {
  const app = setup()
  const [first, second] = [topUp(), topUp()] // the same content, entered in two tabs
  const results = await Promise.allSettled([first, second].map((request) => app.open().wallet.recordTopUp(request)))
  assert.deepEqual(results.map((result) => result.status).sort(), ['fulfilled', 'rejected'])
  assert.ok(refuses('blocked')((results.find((result) => result.status === 'rejected') as PromiseRejectedResult).reason))
  assert.equal(stored(app).walletTopUps.length, 1)
  for (const seen of [0, 2, undefined, '1']) await refused(app, { ...second, seen_top_ups: seen as number }, 'blocked')
  assert.equal((await app.wallet.recordTopUp({ ...second, seen_top_ups: 1 })).posted, true)
  // Another driver's top-ups do not count.
  assert.equal((await app.wallet.recordTopUp(topUp({ driver_id: 'demo-driver-2' }))).posted, true)
})

test('a save that fails leaves record, entry and balance unchanged, and the same request then works once', async () => {
  const app = setup()
  await app.wallet.getOverview()
  const text = app.saved.get(RECORDS_KEY)
  const request = topUp({ external_reference: 'OR 1' })
  app.fail.write = true
  for (let n = 0; n < 3; n += 1) await assert.rejects(app.wallet.recordTopUp(request), refuses('storage'))
  assert.equal(app.saved.get(RECORDS_KEY), text)
  app.fail.write = false
  assert.deepEqual([(await app.wallet.recordTopUp(request)).posted, (await app.wallet.recordTopUp(request)).posted], [true, false])
  assert.deepEqual([stored(app).walletTopUps.length, balances(stored(app))], [1, [250_000, 52_000]])
})

test('the role is checked again when the top-up is written', async () => {
  const app = setup()
  await app.wallet.getOverview()
  const text = app.saved.get(RECORDS_KEY)
  const waiting = app.wallet.recordTopUp(topUp()) // passed the first check, and waits for its transaction
  app.session.role = 'operational_dispatcher'
  await assert.rejects(waiting, refuses('forbidden'))
  assert.equal(app.saved.get(RECORDS_KEY), text)
})

// ---- Together with settlement ----

test('a top-up pays for a cash trip that was blocked, only when the administrator retries it', async () => {
  const app = setup()
  const id = await app.dispatch.assign('demo-booking-4', 'demo-driver-6', 'demo-vehicle-1')
  for (const status of ['driver_en_route', 'arrived', 'passenger_onboard', 'in_progress'] as const) await app.dispatch.advance(id, status)
  await app.dispatch.complete(id, 99_999)
  await app.wallet.simulatePayment(id)
  // The fee is ₱24.00 and the load ₱20.00.
  await app.wallet.recordTopUp(topUp({ amount_centavos: 399 }))
  assert.deepEqual(await app.wallet.settle(id), { posted: false, state: 'insufficient_prepaid_load' })
  await app.wallet.recordTopUp(topUp({ amount_centavos: 100, seen_top_ups: 1 }))
  assert.deepEqual([stored(app).tripSettlements.length, balances(stored(app))], [0, [250_000, 2_499]])
  assert.deepEqual([await app.wallet.settle(id), await app.wallet.settle(id)], [{ posted: true, state: 'settled' }, { posted: false, state: 'settled' }])
  const records = stored(app)
  assert.deepEqual([balances(records), records.walletTransactions.slice(46).map((entry) => entry.transaction_type)], [[250_000, 99], ['top_up', 'top_up', 'cash_commission_debit']])
  // A top-up is neither an earning nor an event.
  const wallet = (await app.wallet.getOverview()).wallets[5]
  assert.deepEqual([wallet.settled_trips, wallet.digital_share_centavos, wallet.cash_share_centavos, records.integrationEvents.length], [1, 0, 13_600, 2])
})

test('a top-up first makes up for a load below zero', () => {
  // Nothing that is built can cause such a balance, and saved records with one are still refused, so this is the function alone.
  for (const [load, amount, after] of [
    [-3_000, 10_000, 7_000], // −₱30.00 + ₱100.00 = ₱70.00
    [-3_000, 3_000, 0],
    [-3_000, 1_000, -2_000], // not enough: the rest stays owed
  ]) {
    const records = seedRecords(NOW)
    records.driverWallets[5].prepaid_load_centavos = load
    postTopUp(records, topUp({ amount_centavos: amount }), NOW)
    const entry = records.walletTransactions.at(-1)!
    // The entry and the record keep the whole amount; only the balance shows what was made up for.
    assert.deepEqual([records.driverWallets[5].prepaid_load_centavos, entry.balance_after_centavos, entry.amount_centavos, records.walletTopUps[0].amount_centavos], [after, after, amount, amount])
    assert.equal(isDemoRecords(records), false)
  }
})

// ---- What can never be altered ----

/** Valid records with three top-ups, two of them of one driver. */
function withTopUps() {
  const records = seedRecords(NOW)
  postTopUp(records, topUp({ external_reference: 'OR 1' }), NOW)
  postTopUp(records, topUp({ external_reference: 'OR 2', amount_centavos: 700, seen_top_ups: 1 }), NOW)
  postTopUp(records, topUp({ external_reference: 'OR 1', driver_id: 'demo-driver-2' }), NOW)
  return records
}

test('saved top-ups, entries and balances that do not agree count as damaged', () => {
  assert.ok(isDemoRecords(withTopUps()))
  const entry = (r: DemoRecords, index = 0) => r.walletTransactions[46 + index]
  /** Changes the amount of the first top-up everywhere, so that only the limit is broken. */
  const amount = (value: number) => (r: DemoRecords) => {
    const difference = value - r.walletTopUps[0].amount_centavos
    r.walletTopUps[0].amount_centavos = entry(r).amount_centavos = value
    entry(r).balance_after_centavos += difference
    entry(r, 1).balance_after_centavos += difference
    r.driverWallets[5].prepaid_load_centavos += difference
  }
  const rename = (r: DemoRecords, index: number, requestId: string) => {
    const row = r.walletTopUps[index]
    row.request_id = requestId
    row.id = `top-up-${requestId}`
    row.wallet_transaction_id = entry(r, index).id = `ledger-top-up-${requestId}`
  }
  assert.ok(((r) => { amount(5_000_000)(r); return isDemoRecords(r) })(withTopUps()), 'the helper keeps everything else consistent')
  assert.ok(((r) => { rename(r, 0, newRequestId()); return isDemoRecords(r) })(withTopUps()), 'and so does the other one')

  const broken: Record<string, (r: DemoRecords) => unknown> = {
    'list missing': (r) => { delete (r as Partial<DemoRecords>).walletTopUps },
    'not a record': (r) => { r.walletTopUps[0] = null as never },
    'above the limit': amount(5_000_001),
    'below the limit': amount(99),
    'record without its entry': (r) => { r.walletTransactions.pop(); r.driverWallets[1].prepaid_load_centavos = 80_000 },
    'entry without its record': (r) => { r.walletTopUps.pop() },
    'other amount': (r) => { r.walletTopUps[0].amount_centavos += 1 },
    'other driver': (r) => { r.walletTopUps[0].driver_id = 'demo-driver-3' },
    'other time': (r) => { r.walletTopUps[0].created_at = new Date(NOW.getTime() + 1).toISOString() },
    'malformed time': (r) => { r.walletTopUps[0].created_at = entry(r).created_at = '2026-12-03' },
    'no reason': (r) => { r.walletTopUps[0].reason = ' ' },
    'reason not trimmed': (r) => { r.walletTopUps[0].reason += ' ' },
    'reference not tidy': (r) => { r.walletTopUps[0].external_reference = 'OR  1' },
    'reference missing': (r) => { delete (r.walletTopUps[0] as Partial<typeof r.walletTopUps[0]>).external_reference },
    'reference used twice': (r) => { r.walletTopUps[1].external_reference = 'or 1' },
    'request used twice': (r) => { rename(r, 2, r.walletTopUps[0].request_id) },
    'malformed request ID': (r) => { rename(r, 0, 'x') },
    'other currency': (r) => { r.walletTopUps[0].currency = 'USD' as 'PHP' },
    'other actor': (r) => { r.walletTopUps[0].recorded_by = 'store_keeper' as 'administrator' },
    'not simulated': (r) => { r.walletTopUps[0].simulated = false as true },
    'extra field': (r) => { Object.assign(r.walletTopUps[0], { paid: true }) },
    'entry with other words': (r) => { entry(r).description = 'Paid' },
    'entry linked to a trip': (r) => { entry(r).trip_id = r.trips[0].id },
    'entry is a debit': (r) => { entry(r).direction = 'debit' },
    'entry on the earned balance': (r) => { entry(r).wallet_kind = 'earned_payout' },
    'entry passed off as a trip credit': (r) => { entry(r).transaction_type = 'trip_credit' },
    'records in another order': (r) => { r.walletTopUps.reverse() },
    'balance not updated': (r) => { r.driverWallets[5].prepaid_load_centavos = 2_000 },
  }
  for (const [name, change] of Object.entries(broken)) {
    const records = withTopUps()
    change(records)
    assert.equal(isDemoRecords(records), false, name)
  }
})

test('request IDs, references and limits are each checked on their own when saved top-ups are read', () => {
  // Other checks refuse some of these too, so the rule itself is called here.
  const check = (change: (r: DemoRecords) => unknown) => { const records = withTopUps(); change(records); return topUpsAgree(records) }
  assert.equal(check(() => {}), true)
  assert.equal(check((r) => { r.walletTopUps[2] = { ...r.walletTopUps[0] }; r.walletTransactions[48] = { ...r.walletTransactions[46] } }), false)
  assert.equal(check((r) => { // the same request twice, without a reference
    for (const index of [0, 2]) r.walletTopUps[index] = { ...r.walletTopUps[0], external_reference: null }
    r.walletTransactions[48] = { ...r.walletTransactions[46] }
  }), false)
  assert.equal(check((r) => { r.walletTopUps[1].external_reference = 'or 1' }), false)
  assert.equal(check((r) => { r.walletTopUps[2].external_reference = 'or 1' }), true) // another driver
})

test('no code can change, remove, reorder or replace a saved top-up, even consistently', async () => {
  const app = setup()
  await app.wallet.recordTopUp(topUp({ external_reference: 'OR 1' }))
  await app.wallet.recordTopUp(topUp({ external_reference: 'OR 2', seen_top_ups: 1 }))
  const store = createRecordsStore(app.documents, app.store, () => NOW)
  const text = app.saved.get(RECORDS_KEY)
  const changes: Record<string, (r: DemoRecords) => unknown> = {
    reason: (r) => { r.walletTopUps[0].reason = 'Edited' },
    reference: (r) => { r.walletTopUps[0].external_reference = null },
    removed: (r) => { r.walletTopUps.pop(); r.walletTransactions.pop(); r.driverWallets[5].prepaid_load_centavos -= 50_000 },
    replaced: (r) => {
      r.walletTopUps.pop(); r.walletTransactions.pop(); r.driverWallets[5].prepaid_load_centavos -= 50_000
      postTopUp(r, topUp({ external_reference: 'OR 3', seen_top_ups: 1 }), NOW)
    },
  }
  for (const [name, change] of Object.entries(changes)) {
    const records = await store.read()
    change(records)
    assert.ok(isDemoRecords(records), `${name} leaves consistent records`) // so only `permanent` can refuse it
    await assert.rejects(store.update(change), refuses('blocked'), name)
    assert.equal(app.saved.get(RECORDS_KEY), text, name)
  }
  // The list on its own, since the ledger beside it is fixed too.
  const records = await store.read()
  for (const change of [(r: DemoRecords) => { r.walletTopUps.pop() }, (r: DemoRecords) => { r.walletTopUps.reverse() }]) {
    const copy = structuredClone(records)
    change(copy)
    assert.notEqual(permanent(copy, records), permanent(records))
  }
  const added = structuredClone(records)
  postTopUp(added, topUp({ seen_top_ups: 2 }), NOW)
  assert.equal(permanent(added, records), permanent(records)) // adding is allowed
})

test('a top-up that lacks its record, entry or balance is not saved', async () => {
  const app = setup()
  await app.wallet.getOverview()
  const text = app.saved.get(RECORDS_KEY)
  const store = createRecordsStore(app.documents, app.store, () => NOW)
  for (const undo of [
    (r: DemoRecords) => { r.walletTopUps.pop() },
    (r: DemoRecords) => { r.walletTransactions.pop() },
    (r: DemoRecords) => { r.driverWallets[5].prepaid_load_centavos = 2_000 },
  ]) {
    await assert.rejects(store.update((records) => { postTopUp(records, topUp(), NOW); undo(records) }), refuses('blocked'))
    assert.equal(app.saved.get(RECORDS_KEY), text)
  }
})

test('a top-up that stops halfway saves none of its three parts', async () => {
  const app = setup()
  await app.wallet.getOverview()
  const text = app.saved.get(RECORDS_KEY)
  const store = createRecordsStore(app.documents, app.store, () => NOW)
  const request = topUp()
  // The balance is changed first, then the ledger, then the list. Each stop comes after the parts before it.
  for (const [list, reached] of [['walletTransactions', [52_000, 46, 0]], ['walletTopUps', [52_000, 47, 0]]] as const) {
    let halfway: number[] = []
    await assert.rejects(store.update((records) => {
      Object.defineProperty(records[list], 'push', { value: () => {
        halfway = [records.driverWallets[5].prepaid_load_centavos, records.walletTransactions.length, records.walletTopUps.length]
        throw new Error('stopped')
      } })
      postTopUp(records, request, NOW)
    }), /stopped/)
    assert.deepEqual(halfway, reached, list)
    assert.equal(app.saved.get(RECORDS_KEY), text, list)
  }
  assert.equal((await app.wallet.recordTopUp(request)).posted, true)
  assert.deepEqual([balances(stored(app)), stored(app).walletTransactions.length, stored(app).walletTopUps.length], [[250_000, 52_000], 47, 1])
})
