// Fictional opening balances, share rates, the rate saved at assignment, and what wallets mean for driver records.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { correctionsAgree } from '../src/app/backend/mock/corrections.ts'
import { createRecords } from '../src/app/backend/mock/repositories.ts'
import { reversalsAgree } from '../src/app/backend/mock/reversals.ts'
import { seedRecords, type DemoRecords } from '../src/app/backend/mock/seed.ts'
import { settlementsAgree } from '../src/app/backend/mock/settlement.ts'
import { createRecordsStore, isDemoRecords, permanent, RECORDS_KEY, SCHEMA_VERSION } from '../src/app/backend/mock/storage.ts'
import { topUpsAgree } from '../src/app/backend/mock/topUps.ts'
import { createWallet } from '../src/app/backend/mock/walletRepository.ts'
import { formatShare, LEDGER_TYPES, ledgerAgrees, openingsComeFirst, parseShare, WALLET_KINDS } from '../src/features/wallet/rules.ts'
import type { WalletTransaction } from '../src/features/wallet/types.ts'
import type { ServiceType } from '../src/types/database.ts'
import { at as placeOf, correction, driverInput, memory, moveEntry, NOW, refuses, replay, reversal, setup, staysDamaged, TODAY, topUp } from './support/records.ts'

const stored = (saved: Map<string, string>) => (JSON.parse(saved.get(RECORDS_KEY)!) as { data: DemoRecords }).data

test('new demo data gives eligible drivers the approved fictional balances, and driver 6 the low load', async () => {
  const { wallet, drivers } = setup()
  const { wallets, ledger, setup: origin } = await wallet.getOverview()
  const eligible = (await drivers.list()).filter((driver) => driver.eligibility === 'met').map((driver) => driver.id)
  assert.equal(eligible.length, 23)
  assert.equal(wallets.length, 30)
  for (const row of wallets) {
    const expected = !eligible.includes(row.driver_id) ? [0, 0] : [250_000, row.driver_id === 'demo-driver-6' ? 2_000 : 80_000]
    assert.deepEqual([row.earned_payout_centavos, row.prepaid_load_centavos], expected, row.driver_code)
  }
  // Qualified, but not eligible: expired licence, no drug test, unverified NBI clearance.
  for (const n of [1, 8, 9]) {
    const row = wallets.find((candidate) => candidate.driver_id === `demo-driver-${n}`)!
    assert.deepEqual([row.driver_status, row.earned_payout_centavos], ['qualified', 0])
  }
  assert.deepEqual([origin.source, origin.eligibility_reference_date], ['seed', TODAY])
  assert.equal(ledger.length, 46)
  for (const entry of ledger) {
    assert.deepEqual([entry.transaction_type, entry.direction], ['opening_balance', 'credit'])
    assert.match(entry.description, /Fictional.*Not trip earnings/)
  }
})

test('opening balances are not earnings, and new demo data has no settlement or event', async () => {
  const { wallet, saved } = setup()
  for (const trip of await wallet.listCompletedTrips()) assert.equal(trip.settlement, 'not_settleable')
  assert.ok(stored(saved).walletTransactions.every((entry) => entry.trip_id === null))
  assert.deepEqual([stored(saved).tripSettlements, stored(saved).integrationEvents], [[], []])
  for (const row of (await wallet.getOverview()).wallets) assert.deepEqual([row.settled_trips, row.digital_share_centavos, row.cash_share_centavos], [0, 0, 0])
})

// ---- The place of an opening balance ----

const DRIVER = 'demo-driver-2' // ₱2,500.00 earned and ₱800.00 load
const WITHOUT = 'demo-driver-1' // not eligible, so no opening balance
const openingOf = (driver: string, kind: WalletTransaction['wallet_kind']) => `opening-${driver}-${kind}`

/** Valid records with every type of entry for one driver, recorded with a later time at every step, and a top-up of a driver without opening balances. */
async function used() {
  const backing = memory()
  let minute = 0
  const clock = () => new Date(NOW.getTime() + (minute += 1) * 60_000)
  const app = { ...backing, ...createRecords(createRecordsStore(backing.documents, backing.store, clock), () => 'administrator', clock) }
  const settle = async (booking: string) => {
    const id = await app.dispatch.assign(booking, DRIVER, 'demo-vehicle-1')
    for (const status of ['driver_en_route', 'arrived', 'passenger_onboard', 'in_progress'] as const) await app.dispatch.advance(id, status)
    await app.dispatch.complete(id, 99_999)
    await app.wallet.simulatePayment(id)
    assert.equal((await app.wallet.settle(id)).posted, true)
    return id
  }
  const digital = await settle('demo-booking-10')
  const { top_up_id: id } = await app.wallet.recordTopUp(topUp({ driver_id: DRIVER }))
  await app.wallet.recordCorrection(correction(id))
  await app.wallet.recordCorrection(correction(id, { direction: 'credit', amount_centavos: 10_000, issue_reference: 'A-2', seen_corrections: 1 }))
  const cash = await settle('demo-booking-5')
  await app.wallet.reverseSettlement(reversal(digital, { seen_corrections: 2 }))
  await app.wallet.reverseSettlement(reversal(cash, { issue_reference: 'R-2', seen_corrections: 2, seen_reversals: 1 }))
  await app.wallet.recordTopUp(topUp({ driver_id: WITHOUT }))
  return { app, clock, valid: stored(app.saved) }
}
/** Every balance and every other record agrees, so only the place of the opening balances can be wrong. */
const othersAgree = (r: DemoRecords) =>
  ledgerAgrees(r.driverWallets, r.walletTransactions) && settlementsAgree(r) && topUpsAgree(r) && correctionsAgree(r) && reversalsAgree(r)

test('both balances of an eligible driver start with their own opening entry, others start without one, and all later entries follow', async () => {
  const { app, valid } = await used()
  for (const records of [seedRecords(NOW), valid]) {
    assert.ok(isDemoRecords(records) && openingsComeFirst(records.walletTransactions))
    for (const { driver_id } of records.driverWallets) {
      for (const kind of WALLET_KINDS) {
        const own = records.walletTransactions.filter((entry) => entry.driver_id === driver_id && entry.wallet_kind === kind)
        const granted = records.walletSetup.opening_balance_driver_ids.includes(driver_id)
        assert.deepEqual(own.flatMap((entry, index) => (entry.transaction_type === 'opening_balance' ? [[index, entry.id]] : [])), granted ? [[0, openingOf(driver_id, kind)]] : [])
      }
    }
  }
  assert.deepEqual(valid.walletTransactions.filter((entry) => entry.driver_id === WITHOUT).map((entry) => [entry.transaction_type, entry.balance_after_centavos]), [['top_up', 50_000]])
  assert.equal((await app.wallet.getOverview()).ledger.length, valid.walletTransactions.length)
  // Only entries of the same driver and the same balance count: here the earned payout was used before the load starts.
  const apart = structuredClone(valid)
  moveEntry(apart, openingOf(DRIVER, 'prepaid_load'), (rest) => rest.findIndex((entry) => entry.transaction_type === 'trip_credit') + 1)
  assert.equal(isDemoRecords(apart), true)
})

test('an opening balance after any other entry of its driver and balance is damaged, also when every balance adds up', async () => {
  const { app, clock, valid } = await used()
  const later = valid.walletTransactions.filter((entry) => entry.driver_id === DRIVER && entry.transaction_type !== 'opening_balance')
  // A settlement credit and commission, a top-up, corrections both ways and reversals of both kinds: every type there is.
  assert.deepEqual([...new Set(later.map((entry) => entry.transaction_type as string))].sort(), Object.keys(LEDGER_TYPES).filter((type) => type !== 'opening_balance').sort())
  const late: [string, (r: DemoRecords) => void][] = [
    ...later.map((entry): [string, (r: DemoRecords) => void] => [entry.transaction_type, (r) => moveEntry(r, openingOf(DRIVER, entry.wallet_kind), (rest) => placeOf(rest, entry.id) + 1)]),
    ...WALLET_KINDS.map((kind): [string, (r: DemoRecords) => void] => [`everything, ${kind}`, (r) => moveEntry(r, openingOf(DRIVER, kind), (rest) => rest.length)]),
  ]
  for (const [name, change] of late) {
    const records = structuredClone(valid)
    change(records)
    assert.deepEqual([othersAgree(records), openingsComeFirst(records.walletTransactions)], [true, false], name)
    await staysDamaged(records, name)
    const saved = app.saved.get(RECORDS_KEY)
    await assert.rejects(createRecordsStore(app.documents, app.store, clock).update(change), refuses('blocked'), name)
    assert.equal(app.saved.get(RECORDS_KEY), saved, name)
  }
})

test('a driver and balance with two opening balances is damaged, wherever the second one stands', async () => {
  const { valid } = await used()
  for (const kind of WALLET_KINDS) {
    const add = (id: string, to: (rest: WalletTransaction[]) => number) => (r: DemoRecords) => {
      const copy = { ...r.walletTransactions.find((entry) => entry.id === openingOf(DRIVER, kind))!, id }
      r.walletTransactions.splice(to(r.walletTransactions), 0, copy)
      const wallet = r.driverWallets.find((row) => row.driver_id === DRIVER)!
      if (kind === 'earned_payout') wallet.earned_payout_centavos += copy.amount_centavos
      else wallet.prepaid_load_centavos += copy.amount_centavos
      replay(r)
    }
    const own = openingOf(DRIVER, kind)
    const twice: Record<string, (r: DemoRecords) => unknown> = {
      'directly after the first, same ID': add(own, (rest) => placeOf(rest, own) + 1),
      'directly after the first, other ID': add('opening-x', (rest) => placeOf(rest, own) + 1),
      'at the very start': add('opening-x', () => 0),
      'at the end': add('opening-x', (rest) => rest.length),
      // The number of opening entries is right here.
      'in place of the one of the other balance': (r) => {
        const other = r.walletTransactions.find((entry) => entry.driver_id === DRIVER && entry.transaction_type === 'opening_balance' && entry.wallet_kind !== kind)!
        const wallet = r.driverWallets.find((row) => row.driver_id === DRIVER)!
        const change = kind === 'earned_payout' ? other.amount_centavos : -other.amount_centavos
        wallet.earned_payout_centavos += change
        wallet.prepaid_load_centavos -= change
        other.wallet_kind = kind
        replay(r)
      },
    }
    for (const [name, change] of Object.entries(twice)) {
      const records = structuredClone(valid)
      change(records)
      assert.deepEqual([othersAgree(records), openingsComeFirst(records.walletTransactions)], [true, false], `${kind}: ${name}`)
      await staysDamaged(records, `${kind}: ${name}`)
    }
  }
})

test('an opening balance of zero is not a valid entry, and none can be added later', async () => {
  const give = (amount: number) => (r: DemoRecords) => {
    r.walletSetup.opening_balance_driver_ids.push(WITHOUT)
    const wallet = r.driverWallets.find((row) => row.driver_id === WITHOUT)!
    for (const wallet_kind of WALLET_KINDS) {
      r.walletTransactions.push({ ...r.walletTransactions[0], id: openingOf(WITHOUT, wallet_kind), driver_id: WITHOUT, wallet_kind, amount_centavos: amount })
    }
    wallet.earned_payout_centavos += amount
    wallet.prepaid_load_centavos += amount
    replay(r)
  }
  const zero = seedRecords(NOW)
  give(0)(zero)
  assert.deepEqual([othersAgree(zero), openingsComeFirst(zero.walletTransactions)], [true, true])
  await staysDamaged(zero, 'zero')
  // A driver without entries: the records would be valid, but how the wallets were set up is fixed.
  const app = setup()
  await app.drivers.list()
  const store = createRecordsStore(app.documents, app.store, () => NOW)
  let text = app.saved.get(RECORDS_KEY)
  await assert.rejects(store.update((r) => { const before = structuredClone(r); give(100)(r); assert.ok(isDemoRecords(r)); assert.notEqual(permanent(r, before), permanent(before)) }), refuses('blocked'))
  assert.equal(app.saved.get(RECORDS_KEY), text)
  // A driver with a top-up: the place is wrong as well.
  await app.wallet.recordTopUp(topUp({ driver_id: WITHOUT }))
  text = app.saved.get(RECORDS_KEY)
  await assert.rejects(store.update((r) => { give(100)(r); assert.deepEqual([othersAgree(r), isDemoRecords(r)], [true, false]) }), refuses('blocked'))
  assert.equal(app.saved.get(RECORDS_KEY), text)
})

test('the starting rates are 85% for TNVS services and 95% for Metered Taxi', async () => {
  const rates = await setup().wallet.listRates()
  assert.deepEqual(rates.map((rule) => [rule.service_type, rule.driver_share_bps, rule.is_active, rule.changed_by]), [
    ['city_ride', 8500, true, 'demo_default'], ['airport_transfer', 8500, true, 'demo_default'], ['intercity', 8500, true, 'demo_default'],
    ['parcel_delivery', 8500, true, 'demo_default'], ['metered_taxi', 9500, true, 'demo_default'],
  ])
})

test('a rate change closes the current rule and keeps the whole history', async () => {
  const { wallet } = setup()
  await wallet.setRate('city_ride', 8000)
  await wallet.setRate('city_ride', 8250) // within the same millisecond here
  const history = (await wallet.listRates()).filter((rule) => rule.service_type === 'city_ride')
  assert.deepEqual(history.map((rule) => [rule.driver_share_bps, rule.is_active, rule.changed_by]),
    [[8250, true, 'administrator'], [8000, false, 'administrator'], [8500, false, 'demo_default']])
  // Each rule ends exactly when the next begins, after having applied for some time.
  for (const [index, rule] of history.entries()) {
    assert.equal(rule.effective_until, index === 0 ? null : history[index - 1].effective_from)
    if (rule.effective_until) assert.ok(rule.effective_until > rule.effective_from)
  }
  assert.equal((await wallet.listRates()).filter((rule) => rule.is_active).length, 5)
})

test('invalid or unchanged rates are refused and nothing is saved', async () => {
  const { wallet, saved } = setup()
  await wallet.listRates()
  const before = [...saved]
  for (const bps of [0, -1, 10_001, 8500.5, Number.NaN, Infinity, '8500' as unknown as number]) {
    await assert.rejects(wallet.setRate('city_ride', bps), refuses('invalid', 'driver_share'), String(bps))
  }
  await assert.rejects(wallet.setRate('city_ride', 8500), refuses('invalid', 'driver_share'))
  await assert.rejects(wallet.setRate('helicopter' as ServiceType, 8000), refuses('not_found'))
  assert.deepEqual([...saved], before)
})

test('typed percentages become whole basis points', () => {
  for (const [typed, bps] of [['85', 8500], [' 85.5 ', 8550], ['85.05', 8505], ['100', 10_000], ['0.01', 1], ['033', 3300]] as const) assert.equal(parseShare(typed), bps, typed)
  for (const typed of ['', '0', '0.00', '100.01', '101', '-5', '85.555', '85%', '8e1', '85,5', '.5', 'abc', '1000']) assert.equal(parseShare(typed), null, typed)
  assert.deepEqual([8500, 8505, 8550].map(formatShare), ['85%', '85.05%', '85.5%'])
})

test('a trip keeps the rate from its assignment, and later changes reach only later assignments', async () => {
  const { wallet, dispatch, saved } = setup()
  const share = (id: string) => stored(saved).trips.find((trip) => trip.id === id)!.driver_share_bps
  const first = await dispatch.assign('demo-booking-4', 'demo-driver-2', 'demo-vehicle-1')
  await wallet.setRate('city_ride', 8000)
  await wallet.setRate('airport_transfer', 7000)
  const second = await dispatch.assign('demo-booking-10', 'demo-driver-14', 'demo-vehicle-2')
  assert.deepEqual([share(first), share(second)], [8500, 8000])
  // Open trips of the starting data were assigned under the starting policy; past ones have no booking and no rate.
  assert.deepEqual(['demo-trip-1', 'demo-trip-2', 'demo-trip-3', 'demo-past-trip-1'].map(share), [8500, 8500, 8500, null])
  await dispatch.advance(first, 'driver_en_route')
  await dispatch.close(first, 'cancelled', 'Sample')
  assert.equal(share(first), 8500)
})

test('each service type gives its own rate, and none can be assigned without one', async () => {
  for (const [service, bps] of [['city_ride', 8500], ['airport_transfer', 8500], ['intercity', 8500], ['parcel_delivery', 8500], ['metered_taxi', 9500]] as const) {
    const { dispatch, saved } = setup()
    await dispatch.listBookings()
    const data = stored(saved)
    data.bookings[3].service_type = service
    saved.set(RECORDS_KEY, JSON.stringify({ schemaVersion: SCHEMA_VERSION, data }))
    const id = await dispatch.assign('demo-booking-4', 'demo-driver-2', 'demo-vehicle-1')
    assert.equal(stored(saved).trips.find((trip) => trip.id === id)!.driver_share_bps, bps, service)
  }
  const { dispatch, saved } = setup()
  await dispatch.listBookings()
  const data = stored(saved)
  data.bookings[3].service_type = 'unknown_service' as ServiceType
  const text = JSON.stringify({ schemaVersion: SCHEMA_VERSION, data })
  saved.set(RECORDS_KEY, text)
  await assert.rejects(dispatch.assign('demo-booking-4', 'demo-driver-2', 'demo-vehicle-1'), refuses('blocked', 'booking'))
  assert.equal(saved.get(RECORDS_KEY), text)
})

test('dispatch roles never receive the rate, although their assignments save it', async () => {
  const { dispatch, session, saved } = setup('operational_dispatcher')
  const id = await dispatch.assign('demo-booking-4', 'demo-driver-2', 'demo-vehicle-1')
  assert.equal(stored(saved).trips.find((trip) => trip.id === id)!.driver_share_bps, 8500)
  for (const role of ['operational_dispatcher', 'fleet_auditor', 'administrator'] as const) {
    session.role = role
    const views = [await dispatch.listTrips(), await dispatch.getTrip(id), await dispatch.listBookings()]
    assert.doesNotMatch(JSON.stringify(views), /share|bps|8500|wallet/i, role)
  }
})

test('a new driver and an empty wallet are saved together, whatever the driver qualifies for', async () => {
  const context = setup()
  const eligible = (await context.drivers.get('demo-driver-2'))!.full!
  const id = await context.drivers.create({ ...eligible, driver_code: 'NEW-1', lto_license_number: null })
  assert.equal((await context.drivers.get(id))!.eligibility, 'met')
  const wallet = (await context.wallet.getOverview()).wallets.find((row) => row.driver_id === id)!
  assert.deepEqual([wallet.earned_payout_centavos, wallet.prepaid_load_centavos], [0, 0])
  assert.ok(!stored(context.saved).walletTransactions.some((entry) => entry.driver_id === id))

  const before = [...context.saved]
  context.fail.write = true
  await assert.rejects(context.drivers.create(driverInput({ driver_code: 'NEW-2' })), refuses('storage'))
  context.fail.write = false
  await assert.rejects(context.drivers.create(driverInput({ driver_code: 'NEW-1' })), refuses('invalid', 'driver_code'))
  assert.deepEqual([...context.saved], before)
})

test('a driver with wallet history or a balance cannot be deleted, and Inactive keeps everything', async () => {
  const { drivers, wallet, saved } = setup()
  const view = (await drivers.get('demo-driver-30'))!
  assert.deepEqual([view.hasTripHistory, view.hasFinancialRecords], [false, true])
  const before = [...saved]
  await assert.rejects(drivers.remove('demo-driver-30'), (error: unknown) => refuses('blocked')(error) && /wallet.*Inactive/.test((error as Error).message))
  assert.deepEqual([...saved], before)

  const overview = await wallet.getOverview()
  await drivers.update('demo-driver-30', { ...view.full!, status: 'inactive' })
  const after = await wallet.getOverview()
  assert.deepEqual(after.ledger, overview.ledger)
  const row = after.wallets.find((candidate) => candidate.driver_id === 'demo-driver-30')!
  assert.deepEqual([row.driver_status, row.earned_payout_centavos, row.prepaid_load_centavos], ['inactive', 250_000, 80_000])
  await assert.rejects(drivers.remove('demo-driver-30'), refuses('blocked')) // still kept once inactive
})

test('a driver without trips, entries or a balance can be deleted, and the empty wallet goes too', async () => {
  const { drivers, saved } = setup()
  const created = await drivers.create(driverInput())
  for (const id of [created, 'demo-driver-12']) {
    const view = (await drivers.get(id))!
    assert.deepEqual([view.hasTripHistory, view.hasFinancialRecords], [false, false])
    await drivers.remove(id)
    assert.ok(!stored(saved).driverWallets.some((wallet) => wallet.driver_id === id))
  }
  // Empty wallet, but trip history: the existing rule still applies.
  await assert.rejects(drivers.remove('demo-driver-1'), (error: unknown) => refuses('blocked')(error) && /trip history/.test((error as Error).message))
})

test('only the administrator is told that a driver has wallet records', async () => {
  const { drivers, session } = setup()
  assert.equal((await drivers.list()).filter((driver) => driver.hasFinancialRecords).length, 23)
  for (const role of ['operational_dispatcher', 'fleet_auditor'] as const) {
    session.role = role
    for (const view of [...await drivers.list(), (await drivers.get('demo-driver-30'))!]) assert.ok(!('hasFinancialRecords' in view), role)
  }
})

test('rates and times use the clock of the change', async () => {
  const backing = memory()
  let time = NOW
  const { wallet } = createRecords(createRecordsStore(backing.documents, backing.store, () => time), () => 'administrator', () => time)
  await wallet.listRates()
  time = new Date('2026-12-05T01:00:00Z')
  await wallet.setRate('intercity', 9000)
  const [current, past] = (await wallet.listRates()).filter((rule) => rule.service_type === 'intercity')
  assert.deepEqual([current.effective_from, past.effective_until], ['2026-12-05T01:00:00.000Z', '2026-12-05T01:00:00.000Z'])
})

// ---- Order of the ledger ----

/** The wallet over records that nothing can change: any attempt throws. `times` sets the time of each ledger entry. */
function frozenLedger(times: (index: number) => string) {
  const freeze = <Value>(value: Value): Value => {
    if (typeof value === 'object' && value !== null) { Object.values(value).forEach(freeze); Object.freeze(value) }
    return value
  }
  const records = seedRecords(NOW)
  records.walletTransactions.forEach((entry, index) => { entry.created_at = times(index) })
  freeze(records)
  const refused = () => Promise.reject(new Error('Reading must not write.'))
  const wallet = createWallet({ read: () => Promise.resolve(records), update: refused, reset: refused }, () => 'administrator')
  return { records, ids: async () => (await wallet.getOverview()).ledger.map((entry) => entry.id) }
}
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString()

test('ledger entries with different times are listed newest first, however they are stored', async () => {
  const stored = frozenLedger((index) => at(index))
  assert.deepEqual(await stored.ids(), stored.records.walletTransactions.map((entry) => entry.id).reverse())
  const mixed = frozenLedger((index) => at((index * 7) % 46)) // every time once, in another order than stored
  const shown = await mixed.ids()
  const timeOf = new Map(mixed.records.walletTransactions.map((entry) => [entry.id, entry.created_at]))
  assert.deepEqual(shown.map((id) => timeOf.get(id)), Array.from({ length: 46 }, (_, index) => at(45 - index)))
})

test('ledger entries with the same time keep their stored order, alone and between others, at every read', async () => {
  const same = frozenLedger(() => at(0))
  const storedIds = same.records.walletTransactions.map((entry) => entry.id)
  for (let read = 0; read < 3; read += 1) assert.deepEqual(await same.ids(), storedIds)
  // Three moments, spread over the stored list.
  const groups = frozenLedger((index) => at(index % 3))
  assert.deepEqual(await groups.ids(), [2, 1, 0].flatMap((moment) => storedIds.filter((_, index) => index % 3 === moment)))
})

test('showing the ledger changes no stored entry, order, time or balance', async () => {
  const frozen = frozenLedger((index) => at((index * 7) % 5))
  const before = JSON.stringify(frozen.records)
  await frozen.ids()
  assert.equal(JSON.stringify(frozen.records), before)
  const context = setup()
  await context.wallet.getOverview()
  const text = context.saved.get(RECORDS_KEY)
  await context.wallet.getOverview()
  assert.equal(context.saved.get(RECORDS_KEY), text)
})
