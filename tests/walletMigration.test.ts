// Upgrading demo records: versions 1 and 2 from localStorage, and versions 3 to 6 in the document database, to version 7.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MOCK_CONFIRMED_BOOKING_ID, seedOperations, seedRecords, type DemoRecords, type Operations } from '../src/app/backend/mock/seed.ts'
import { createRecordsStore, isDemoRecords, LEGACY_RECORDS_KEY, RECORDS_KEY, SCHEMA_VERSION } from '../src/app/backend/mock/storage.ts'
import { driverEligibility } from '../src/features/drivers/rules.ts'
import { addDays } from '../src/utils/datetime.ts'
import { openingsComeFirst } from '../src/features/wallet/rules.ts'
import { at, correction, driverInput, memory, moveEntry, NOW, refuses, reversal, setup, TODAY, topUp, vehicleInput } from './support/records.ts'

const later = (days: number) => new Date(NOW.getTime() + days * 86_400_000)
const stored = (saved: Map<string, string>) => JSON.parse(saved.get(RECORDS_KEY)!) as { schemaVersion: number; data: DemoRecords }

/** The seed exactly as version 2 saved it: no share rate on trips. */
function versionTwo(): Operations {
  const data = seedOperations(NOW)
  for (const trip of data.trips) delete (trip as Partial<typeof trip>).driver_share_bps
  return data
}
/** The seed as version 1 saved it: no bookings, events or trip history fields, and vehicle 4 on_trip. */
function versionOne() {
  const { drivers, vehicles, trips } = versionTwo()
  vehicles[3].status = 'on_trip'
  return {
    drivers, vehicles,
    trips: trips.map(({ id, status, assigned_at, driver_id, vehicle_id, pickup_label, dropoff_label }) =>
      ({ id, status, assigned_at, driver_id, vehicle_id, pickup_label, dropoff_label })),
  }
}
/** Saved in localStorage, with spacing the app would not write itself, so any rewrite would show. */
function legacy(data: unknown, version = 2, now = NOW) {
  const backing = memory()
  const raw = JSON.stringify({ schemaVersion: version, data }, null, 1)
  backing.values.set(LEGACY_RECORDS_KEY, raw)
  return { ...backing, raw, open: () => createRecordsStore(backing.documents, backing.store, () => now) }
}
/** Version 3 as B1a saved it: wallets and ledger, but no settlement or event list. */
function versionThree(change: (data: DemoRecords) => unknown = () => {}) {
  const { tripSettlements, integrationEvents, walletTopUps, walletCorrections, settlementReversals, ...data } = seedRecords(NOW)
  assert.deepEqual([tripSettlements, integrationEvents, walletTopUps, walletCorrections, settlementReversals], [[], [], [], [], []])
  return inDatabase(data as DemoRecords, 3, change)
}
/** Version 4 as B1b saved it, with one digital and one cash trip settled and a third that only has its payment event. */
async function versionFour(change: (data: DemoRecords) => unknown = () => {}) {
  const app = setup()
  const ride = async (booking: string, driver: string, vehicle: string) => {
    const id = await app.dispatch.assign(booking, driver, vehicle)
    for (const status of ['driver_en_route', 'arrived', 'passenger_onboard', 'in_progress'] as const) await app.dispatch.advance(id, status)
    await app.dispatch.complete(id, 99_999)
    await app.wallet.simulatePayment(id)
    return id
  }
  for (const id of [await ride('demo-booking-10', 'demo-driver-2', 'demo-vehicle-1'), await ride('demo-booking-5', 'demo-driver-14', 'demo-vehicle-2')]) {
    assert.equal((await app.wallet.settle(id)).posted, true)
  }
  const waiting = await ride('demo-booking-4', 'demo-driver-6', 'demo-vehicle-1')
  const { walletTopUps, walletCorrections, settlementReversals, ...data } = stored(app.saved).data
  assert.deepEqual([walletTopUps, walletCorrections, settlementReversals, data.tripSettlements.length, data.integrationEvents.length], [[], [], [], 2, 5])
  return { ...inDatabase(data as DemoRecords, 4, change), waiting }
}
/** Version 5 as B2-A saved it, with two top-ups beside a settled trip. */
async function versionFive(change: (data: DemoRecords) => unknown = () => {}) {
  const before = await versionFour()
  const app = setup('administrator', before)
  const { top_up_id } = await app.wallet.recordTopUp(topUp({ external_reference: 'OR 1' }))
  await app.wallet.recordTopUp(topUp({ driver_id: 'demo-driver-11' }))
  const { walletCorrections, settlementReversals, ...data } = stored(app.saved).data
  assert.deepEqual([walletCorrections, settlementReversals, data.walletTopUps.length, data.tripSettlements.length], [[], [], 2, 2])
  return { ...inDatabase(data as DemoRecords, 5, change), top_up_id }
}
/** Version 6 as B2-B saved it, with two corrections beside the top-ups and settlements. */
async function versionSix(change: (data: DemoRecords) => unknown = () => {}) {
  const before = await versionFive()
  const app = setup('administrator', before)
  await app.wallet.recordCorrection(correction(before.top_up_id))
  await app.wallet.recordCorrection(correction(before.top_up_id, { direction: 'credit', issue_reference: 'A-2', seen_corrections: 1 }))
  const { settlementReversals, ...data } = stored(app.saved).data
  assert.deepEqual([settlementReversals, data.walletCorrections.length, data.walletTopUps.length, data.tripSettlements.length], [[], 2, 2, 2])
  const [digital, cash] = data.tripSettlements.map((settlement) => settlement.trip_id)
  return { ...inDatabase(data as DemoRecords, 6, change), digital, cash }
}
function inDatabase(data: DemoRecords, version: number, change: (data: DemoRecords) => unknown) {
  change(data)
  const backing = memory()
  const raw = JSON.stringify({ schemaVersion: version, data }, null, 1)
  backing.saved.set(RECORDS_KEY, raw)
  return { ...backing, data, raw, open: () => createRecordsStore(backing.documents, backing.store, () => later(30)) }
}

test('version 2 is upgraded once: every record is kept, and the original text is backed up and left alone', async () => {
  const old = versionTwo()
  old.drivers[0].notes = 'edited by the user ₱'
  old.drivers.push({ ...driverInput({ driver_code: 'OWN-1', status: 'qualified' }), id: 'user-made', created_at: NOW.toISOString(), updated_at: NOW.toISOString() })
  const t = legacy(old)
  const records = await t.open().read()

  const { walletSetup, fareSplitRules, driverWallets, walletTransactions, tripSettlements, integrationEvents, walletTopUps, walletCorrections, settlementReversals, ...operations } = records
  assert.deepEqual([tripSettlements, integrationEvents, walletTopUps, walletCorrections, settlementReversals], [[], [], [], [], []])
  assert.deepEqual(operations, { ...old, trips: old.trips.map((trip) => ({ ...trip, driver_share_bps: null })) })
  assert.equal(t.values.get(LEGACY_RECORDS_KEY), t.raw)
  assert.deepEqual([...t.saved.keys()].sort(), [RECORDS_KEY, 'records.v2-1'])
  assert.equal(t.saved.get('records.v2-1'), t.raw)
  assert.equal(stored(t.saved).schemaVersion, 7)
  assert.deepEqual(walletSetup, {
    source: 'upgrade', from_version: 2, backup_key: 'records.v2-1', created_at: NOW.toISOString(),
    eligibility_reference_date: TODAY, opening_balance_driver_ids: walletSetup.opening_balance_driver_ids,
  })
  assert.equal(driverWallets.length, 31)
  assert.equal(fareSplitRules.length, 5)
  assert.ok(walletTransactions.every((entry) => entry.transaction_type === 'opening_balance' && entry.trip_id === null))

  // Opening the app again, or changing the old text, makes no difference any more.
  const after = [...t.saved]
  t.values.set(LEGACY_RECORDS_KEY, '{broken')
  for (let load = 0; load < 3; load += 1) assert.deepEqual(await t.open().read(), records)
  t.fail.legacy = true
  await t.open().read()
  assert.deepEqual([...t.saved], after)
})

test('opening balances go to eligible seeded drivers only, judged by the existing rule on the recorded date', async () => {
  const old = versionTwo()
  const own = { ...old.drivers[1], id: 'user-made', driver_code: 'OWN-1', lto_license_number: null }
  old.drivers.push(own) // eligible, but not a seeded demo driver
  old.drivers.find((d) => d.id === 'demo-driver-20')!.status = 'suspended' // changed by the user
  const t = legacy(old)
  const { drivers, driverWallets, walletTransactions, walletSetup } = await t.open().read()

  const eligible = drivers.filter((d) => driverEligibility(d, TODAY).result === 'met').map((d) => d.id)
  assert.ok(eligible.includes('user-made'))
  assert.deepEqual(walletSetup.opening_balance_driver_ids, eligible.filter((id) => id !== 'user-made'))
  assert.deepEqual(walletSetup.opening_balance_driver_ids, [2, 3, 4, 5, 6, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30].map((n) => `demo-driver-${n}`))
  for (const wallet of driverWallets) {
    const granted = walletSetup.opening_balance_driver_ids.includes(wallet.driver_id)
    const load = wallet.driver_id === 'demo-driver-6' ? 2_000 : 80_000
    assert.deepEqual([wallet.earned_payout_centavos, wallet.prepaid_load_centavos], granted ? [250_000, load] : [0, 0], wallet.driver_id)
    const entries = walletTransactions.filter((entry) => entry.driver_id === wallet.driver_id)
    assert.deepEqual(entries.map((e) => [e.id, e.amount_centavos]), granted
      ? [[`opening-${wallet.driver_id}-earned_payout`, 250_000], [`opening-${wallet.driver_id}-prepaid_load`, load]] : [], wallet.driver_id)
  }
})

test('an ineligible demo-driver-6 gets nothing, and later eligibility changes nothing', async () => {
  const old = versionTwo()
  old.drivers[5].status = 'suspended'
  const t = legacy(old)
  const balances = (records: DemoRecords) => records.driverWallets.map((w) => [w.driver_id, w.earned_payout_centavos, w.prepaid_load_centavos])
  const first = await t.open().read()
  assert.deepEqual(balances(first)[5], ['demo-driver-6', 0, 0])
  await t.open().update((records) => {
    records.drivers[5].status = 'qualified' // eligible now
    records.drivers[1].license_valid_until = '2020-01-01' // no longer eligible
  })
  const muchLater = await createRecordsStore(t.documents, t.store, () => later(400)).read()
  assert.deepEqual(balances(muchLater), balances(first))
  assert.deepEqual([muchLater.walletTransactions, muchLater.walletSetup], [first.walletTransactions, first.walletSetup])
})

test('the Manila date of the upgrade decides who is eligible', async () => {
  // Demo driver 2's licence is valid for 12 days after seeding, and every drug test for 150.
  for (const [days, count, hasDriver2] of [[0, 23, true], [12, 23, true], [13, 22, false], [150, 22, false], [151, 0, false]] as const) {
    const { walletSetup, walletTransactions } = await legacy(versionTwo(), 2, later(days)).open().read()
    assert.equal(walletSetup.eligibility_reference_date, addDays(TODAY, days))
    assert.equal(walletSetup.opening_balance_driver_ids.length, count, `${days} days`)
    assert.equal(walletSetup.opening_balance_driver_ids.includes('demo-driver-2'), hasDriver2, `${days} days`)
    assert.equal(walletTransactions.length, count * 2)
  }
  // 16:30 UTC is already the next day in Manila.
  assert.equal((await legacy(versionTwo(), 2, new Date('2026-12-03T16:30:00Z')).open().read()).walletSetup.eligibility_reference_date, '2026-12-04')
})

test('no booking link, rate, settlement or earning is made up for an existing trip', async () => {
  const old = versionTwo()
  const t = legacy(old)
  const records = await t.open().read()
  assert.ok(records.trips.every((trip) => trip.driver_share_bps === null))
  assert.deepEqual(records.trips.map((trip) => trip.booking_id), old.trips.map((trip) => trip.booking_id))
  assert.deepEqual(Object.keys(records).sort(), ['bookings', 'driverWallets', 'drivers', 'fareSplitRules', 'integrationEvents', 'settlementReversals', 'tripEvents', 'tripSettlements', 'trips', 'vehicles', 'walletCorrections', 'walletSetup', 'walletTopUps', 'walletTransactions'])
  assert.deepEqual([records.tripSettlements, records.integrationEvents], [[], []])
  // Finishing such a trip later does not give it a rate either.
  const app = setup('administrator', t)
  await app.dispatch.complete('demo-trip-3', 99_999)
  const row = (await app.wallet.listCompletedTrips()).find((trip) => trip.trip_id === 'demo-trip-3')!
  assert.deepEqual([row.driver_share_bps, row.settlement, row.missing], [null, 'not_settleable', ['Share rate']])
})

test('version 1 is upgraded in one step, without making up history', async () => {
  const old = versionOne()
  old.drivers[0].notes = 'edited by the user'
  const t = legacy(old, 1)
  const records = await t.open().read()
  assert.equal(t.values.get(LEGACY_RECORDS_KEY), t.raw)
  assert.deepEqual([...t.saved.keys()].sort(), [RECORDS_KEY, 'records.v1-1'])
  assert.equal(t.saved.get('records.v1-1'), t.raw)
  assert.deepEqual([records.walletSetup.from_version, records.walletSetup.backup_key], [1, 'records.v1-1'])
  assert.deepEqual(records.drivers, old.drivers)
  assert.deepEqual(records.vehicles, old.vehicles) // statuses are not rewritten
  assert.deepEqual(records.tripEvents, [])
  records.trips.forEach((trip, index) => assert.deepEqual(trip, {
    ...old.trips[index], booking_id: null, started_at: null, completed_at: null, start_odometer_km: null, end_odometer_km: null, driver_share_bps: null,
  }))
  assert.deepEqual(records.bookings.map((b) => b.id), [4, 5, 6, 7, 8, 9, 10].map((n) => `demo-booking-${n}`))
  assert.deepEqual(records.bookings.filter((b) => b.payment_confirmed_at).map((b) => b.id), [MOCK_CONFIRMED_BOOKING_ID])
})

test('version 2 data without the mock-confirmed booking gets only that one, once', async () => {
  const old = versionTwo()
  old.bookings = old.bookings.filter((b) => b.id !== MOCK_CONFIRMED_BOOKING_ID)
  const { bookings } = await legacy(old).open().read()
  assert.deepEqual(bookings.slice(0, -1), old.bookings)
  assert.equal(bookings.at(-1)!.id, MOCK_CONFIRMED_BOOKING_ID)
  // One already stored under that id is left as it is.
  const changed = versionTwo()
  changed.bookings[9].status = 'cancelled'
  assert.deepEqual((await legacy(changed).open().read()).bookings, changed.bookings)
})

test('an upgrade that cannot be saved leaves no backup and no new records, and works when tried again', async () => {
  for (const version of [1, 2]) {
    const t = legacy(version === 1 ? versionOne() : versionTwo(), version)
    t.fail.write = true
    await assert.rejects(t.open().read(), refuses('storage'))
    await assert.rejects(t.open().update(() => {}), refuses('storage'))
    assert.equal(t.saved.size, 0)
    assert.equal(t.values.get(LEGACY_RECORDS_KEY), t.raw)
    t.fail.write = false
    await t.open().read()
    assert.deepEqual([t.saved.size, t.saved.get(`records.v${version}-1`), t.values.get(LEGACY_RECORDS_KEY)], [2, t.raw, t.raw])
  }
})

test('damaged, newer or unreadable older data is not upgraded, replaced or seeded over', async () => {
  const broken = versionTwo()
  broken.trips[0].driver_id = 'nobody'
  const cases: [unknown, number, 'corrupt' | 'newer_version'][] = [
    [broken, 2, 'corrupt'], [{}, 2, 'corrupt'], [null, 1, 'corrupt'], [{ drivers: [], vehicles: [], trips: 'x' }, 1, 'corrupt'],
    [{ drivers: [], vehicles: [], trips: [null] }, 1, 'corrupt'], [versionTwo(), 0, 'corrupt'], [versionTwo(), 3, 'corrupt'], [versionTwo(), 4, 'corrupt'], [versionTwo(), 5, 'corrupt'], [versionTwo(), 6, 'corrupt'], [versionTwo(), 7, 'corrupt'], [{}, 8, 'newer_version'],
  ]
  for (const [data, version, code] of cases) {
    const t = legacy(data, version)
    await assert.rejects(t.open().read(), refuses(code), t.raw.slice(0, 60))
    await assert.rejects(t.open().update(() => {}), refuses(code))
    assert.deepEqual([t.saved.size, t.values.get(LEGACY_RECORDS_KEY)], [0, t.raw])
  }
  // If localStorage cannot be read there may be records in it, so none are started.
  const t = legacy(versionTwo())
  t.fail.legacy = true
  await assert.rejects(t.open().read(), refuses('storage'))
  assert.equal(t.saved.size, 0)
})

test('an existing backup is never replaced', async () => {
  const t = legacy(versionTwo())
  t.saved.set('records.v2-1', 'an earlier backup')
  const { walletSetup } = await t.open().read()
  assert.deepEqual([t.saved.get('records.v2-1'), t.saved.get('records.v2-2'), walletSetup.backup_key], ['an earlier backup', t.raw, 'records.v2-2'])
})

test('when several tabs open old data at once, it is upgraded once', async () => {
  const t = legacy(versionTwo())
  const results = await Promise.all(Array.from({ length: 5 }, () => t.open().read()))
  for (const records of results) assert.deepEqual(records, results[0])
  assert.deepEqual([...t.saved.keys()].sort(), [RECORDS_KEY, 'records.v2-1'])
})

test('a first action on old data upgrades it and saves the change together', async () => {
  const t = legacy(versionTwo())
  const app = setup('administrator', t)
  await app.vehicles.create(vehicleInput())
  assert.equal(stored(t.saved).data.vehicles.length, 10)
  assert.equal(t.saved.get('records.v2-1'), t.raw)
  // A refused first action saves nothing at all.
  const refused = legacy(versionTwo())
  await assert.rejects(setup('administrator', refused).drivers.remove('demo-driver-3'), refuses('blocked'))
  assert.equal(refused.saved.size, 0)
})

test('reset starts again from new demo data, not from the old text', async () => {
  const old = versionTwo()
  old.drivers[0].notes = 'edited by the user'
  const t = legacy(old)
  const app = setup('administrator', t)
  await app.drivers.list()
  const upgraded = t.saved.get(RECORDS_KEY)
  await app.reset()
  assert.deepEqual(stored(t.saved).data, seedRecords(NOW))
  assert.deepEqual([t.saved.get('records.reset-1'), t.saved.get('records.v2-1'), t.values.get(LEGACY_RECORDS_KEY)], [upgraded, t.raw, t.raw])
  assert.equal((await app.drivers.get('demo-driver-1'))!.full!.notes, null)

  // Damaged old data can be replaced too. It is copied first and stays where it was.
  const bad = memory()
  bad.values.set(LEGACY_RECORDS_KEY, '{broken')
  const next = setup('administrator', bad)
  await assert.rejects(next.drivers.list(), refuses('corrupt'))
  await next.reset()
  assert.equal((await next.drivers.list()).length, 30)
  assert.deepEqual([bad.saved.get('records.reset-1'), bad.values.get(LEGACY_RECORDS_KEY)], ['{broken', '{broken'])
})

// ---- Version 3, saved by B1a in the document database ----

test('version 3 is upgraded once: five empty lists are added, nothing else changes, and the original text is backed up', async () => {
  const t = versionThree((data) => {
    data.drivers[0].notes = 'edited by the user ₱'
    data.trips[0].status = 'cancelled' // any state a user could have left
  })
  t.values.set(LEGACY_RECORDS_KEY, '{older text that is no longer read}')
  t.fail.legacy = true
  const records = await t.open().read()
  assert.deepEqual(records, { ...t.data, tripSettlements: [], integrationEvents: [], walletTopUps: [], walletCorrections: [], settlementReversals: [] })
  assert.ok(isDemoRecords(records))
  assert.deepEqual([...t.saved.keys()].sort(), [RECORDS_KEY, 'records.v3-1'])
  assert.deepEqual([t.saved.get('records.v3-1'), stored(t.saved).schemaVersion], [t.raw, SCHEMA_VERSION])
  const after = [...t.saved]
  for (let load = 0; load < 3; load += 1) assert.deepEqual(await t.open().read(), records)
  assert.deepEqual([[...t.saved], t.values.get(LEGACY_RECORDS_KEY)], [after, '{older text that is no longer read}'])
})

test('trips completed before the upgrade are not settled by it, and can be settled afterwards with their saved rate', async () => {
  const before = setup()
  await before.dispatch.complete('demo-trip-3', 99_999)
  await before.wallet.setRate('city_ride', 5000)
  const { tripSettlements: _, integrationEvents: __, walletTopUps: ___, walletCorrections: ____, settlementReversals: _____, ...data } = stored(before.saved).data
  const backing = memory()
  backing.saved.set(RECORDS_KEY, JSON.stringify({ schemaVersion: 3, data }))
  const app = setup('administrator', backing)
  const [row] = await app.wallet.listCompletedTrips()
  assert.deepEqual([row.trip_id, row.settlement, row.driver_share_bps, row.payment_event], ['demo-trip-3', 'awaiting_payment', 8500, null])
  assert.deepEqual([stored(backing.saved).data.walletTransactions, stored(backing.saved).data.tripSettlements], [data.walletTransactions, []])
  await app.wallet.simulatePayment('demo-trip-3')
  assert.equal((await app.wallet.settle('demo-trip-3')).posted, true)
})

test('when several tabs open version 3 at once, it is upgraded once, and an earlier backup is never replaced', async () => {
  const t = versionThree()
  t.saved.set('records.v3-1', 'an earlier backup')
  const results = await Promise.all(Array.from({ length: 5 }, () => t.open().read()))
  for (const records of results) assert.deepEqual(records, results[0])
  assert.deepEqual([...t.saved.keys()].sort(), [RECORDS_KEY, 'records.v3-1', 'records.v3-2'])
  assert.deepEqual([t.saved.get('records.v3-1'), t.saved.get('records.v3-2')], ['an earlier backup', t.raw])
})

test('a version 3 upgrade that cannot be saved changes nothing and works when tried again', async () => {
  const t = versionThree()
  t.fail.write = true
  await assert.rejects(t.open().read(), refuses('storage'))
  await assert.rejects(t.open().update(() => {}), refuses('storage'))
  assert.deepEqual([...t.saved], [[RECORDS_KEY, t.raw]])
  t.fail.write = false
  await t.open().read()
  assert.deepEqual([t.saved.get('records.v3-1'), stored(t.saved).schemaVersion], [t.raw, 7])
})

test('a first action on version 3 data upgrades it and saves the change together, and a refused one saves nothing', async () => {
  const t = versionThree()
  await setup('administrator', t).vehicles.create(vehicleInput())
  assert.deepEqual([stored(t.saved).schemaVersion, stored(t.saved).data.vehicles.length, t.saved.get('records.v3-1')], [7, 10, t.raw])
  const refused = versionThree()
  await assert.rejects(setup('administrator', refused).drivers.remove('demo-driver-3'), refuses('blocked'))
  assert.deepEqual([...refused.saved], [[RECORDS_KEY, refused.raw]])
})

test('damaged version 3 data is not upgraded, and a reset keeps a copy of it', async () => {
  for (const damage of [(data: DemoRecords) => { data.driverWallets[0].earned_payout_centavos = 1 }, (data: DemoRecords) => { data.walletTransactions.pop() }, (data: DemoRecords) => { Object.assign(data, { trips: null }) }]) {
    const t = versionThree(damage)
    await assert.rejects(t.open().read(), refuses('corrupt'))
    await assert.rejects(t.open().update(() => {}), refuses('corrupt'))
    assert.deepEqual([...t.saved], [[RECORDS_KEY, t.raw]])
    await setup('administrator', t).reset()
    assert.deepEqual([t.saved.get('records.reset-1'), stored(t.saved).schemaVersion], [t.raw, 7])
  }
})

// ---- Version 4, saved by B1b ----

test('version 4 is upgraded once: three empty lists are added, every settlement, event, entry and balance stays, and the original text is backed up', async () => {
  const t = await versionFour((data) => { data.drivers[0].notes = 'edited by the user ₱' })
  t.saved.set('records.v4-1', 'an earlier backup')
  const results = await Promise.all(Array.from({ length: 5 }, () => t.open().read()))
  for (const records of results) assert.deepEqual(records, { ...t.data, walletTopUps: [], walletCorrections: [], settlementReversals: [] })
  assert.deepEqual([...t.saved.keys()].sort(), [RECORDS_KEY, 'records.v4-1', 'records.v4-2'])
  assert.deepEqual([t.saved.get('records.v4-1'), t.saved.get('records.v4-2'), stored(t.saved).schemaVersion], ['an earlier backup', t.raw, SCHEMA_VERSION])
  const after = [...t.saved]
  await t.open().read()
  assert.deepEqual([...t.saved], after)
})

test('a version 4 upgrade that cannot be saved changes nothing and works when tried again', async () => {
  const t = await versionFour()
  t.fail.write = true
  await assert.rejects(t.open().read(), refuses('storage'))
  await assert.rejects(setup('administrator', t).wallet.recordTopUp(topUp()), refuses('storage'))
  assert.deepEqual([...t.saved], [[RECORDS_KEY, t.raw]])
  t.fail.write = false
  await t.open().read()
  assert.deepEqual([t.saved.get('records.v4-1'), stored(t.saved).schemaVersion], [t.raw, 7])
})

test('a top-up can be the first action on version 4 data, and then pays for the trip that was waiting', async () => {
  const t = await versionFour()
  const app = setup('administrator', t)
  assert.equal((await app.wallet.recordTopUp(topUp({ amount_centavos: 400 }))).posted, true)
  assert.equal(t.saved.get('records.v4-1'), t.raw)
  assert.equal((await app.wallet.settle(t.waiting)).posted, true)
  const refused = await versionFour()
  await assert.rejects(setup('administrator', refused).wallet.recordTopUp(topUp({ driver_id: 'nobody' })), refuses('not_found'))
  assert.deepEqual([...refused.saved], [[RECORDS_KEY, refused.raw]])
})

test('damaged version 4 data is not upgraded, a top-up entry in it included, and a reset keeps a copy of it', async () => {
  for (const damage of [
    (data: DemoRecords) => { data.tripSettlements.pop() },
    (data: DemoRecords) => { data.driverWallets[0].prepaid_load_centavos = 1 },
    (data: DemoRecords) => {
      // Version 4 had no top-ups, so an entry like this has no record behind it.
      data.walletTransactions.push({
        id: 'ledger-top-up-x', driver_id: 'demo-driver-1', wallet_kind: 'prepaid_load', transaction_type: 'top_up', direction: 'credit',
        amount_centavos: 100, trip_id: null, description: 'x', created_at: NOW.toISOString(), balance_after_centavos: 100,
      })
      data.driverWallets[0].prepaid_load_centavos = 100
    },
  ]) {
    const t = await versionFour(damage)
    await assert.rejects(t.open().read(), refuses('corrupt'))
    assert.deepEqual([...t.saved], [[RECORDS_KEY, t.raw]])
    await setup('administrator', t).reset()
    assert.deepEqual([t.saved.get('records.reset-1'), stored(t.saved).schemaVersion], [t.raw, 7])
  }
})

// ---- Version 5, saved by B2-A ----

test('version 5 is upgraded once: two empty lists are added, every top-up, entry, event and balance stays, and the original text is backed up', async () => {
  const t = await versionFive((data) => { data.drivers[0].notes = 'edited by the user ₱' })
  t.saved.set('records.v5-1', 'an earlier backup')
  const results = await Promise.all(Array.from({ length: 5 }, () => t.open().read()))
  for (const records of results) assert.deepEqual(records, { ...t.data, walletCorrections: [], settlementReversals: [] })
  assert.deepEqual([...t.saved.keys()].sort(), [RECORDS_KEY, 'records.v5-1', 'records.v5-2'])
  assert.deepEqual([t.saved.get('records.v5-1'), t.saved.get('records.v5-2'), stored(t.saved).schemaVersion], ['an earlier backup', t.raw, SCHEMA_VERSION])
  const after = [...t.saved]
  await t.open().read()
  assert.deepEqual([...t.saved], after)
})

test('a version 5 upgrade that cannot be saved changes nothing, and a correction can then be the first action', async () => {
  const t = await versionFive()
  const { wallet } = setup('administrator', t)
  const request = correction(t.top_up_id)
  t.fail.write = true
  await assert.rejects(t.open().read(), refuses('storage'))
  await assert.rejects(wallet.recordCorrection(request), refuses('storage'))
  t.fail.write = false
  await assert.rejects(wallet.recordCorrection(correction('nothing')), refuses('not_found'))
  assert.deepEqual([...t.saved], [[RECORDS_KEY, t.raw]])
  assert.equal((await wallet.recordCorrection(request)).posted, true)
  assert.deepEqual([t.saved.get('records.v5-1'), stored(t.saved).schemaVersion, stored(t.saved).data.walletCorrections.length], [t.raw, 7, 1])
  assert.deepEqual(stored(t.saved).data.walletTopUps, t.data.walletTopUps)
})

test('damaged version 5 data is not upgraded, a correction entry or event in it included, and a reset keeps a copy of it', async () => {
  // Version 5 had no corrections, so these have no record behind them.
  const entry = (data: DemoRecords) => {
    data.walletTransactions.push({
      id: 'ledger-correction-x', driver_id: 'demo-driver-11', wallet_kind: 'prepaid_load', transaction_type: 'correction_debit', direction: 'debit',
      amount_centavos: 100, trip_id: null, description: 'x', created_at: NOW.toISOString(), balance_after_centavos: 49_900,
    })
    data.driverWallets[10].prepaid_load_centavos = 49_900
  }
  const event = (data: DemoRecords) => {
    const queued = data.integrationEvents.find((candidate) => candidate.event_type === 'trip.settlement.posted')!
    data.integrationEvents.push({ ...queued, id: 'event-x', idempotency_key: 'x', event_type: 'wallet.adjustment.posted' } as never)
  }
  for (const damage of [(data: DemoRecords) => { data.walletTopUps.pop() }, entry, event]) {
    const t = await versionFive(damage)
    await assert.rejects(t.open().read(), refuses('corrupt'))
    assert.deepEqual([...t.saved], [[RECORDS_KEY, t.raw]])
    await setup('administrator', t).reset()
    assert.deepEqual([t.saved.get('records.reset-1'), stored(t.saved).schemaVersion], [t.raw, 7])
  }
})

// ---- Version 6, saved by B2-B ----

test('version 6 is upgraded once: one empty list is added, every earlier record stays, and the original text is backed up', async () => {
  const t = await versionSix((data) => { data.drivers[0].notes = 'edited by the user ₱' })
  t.saved.set('records.v6-1', 'an earlier backup')
  const results = await Promise.all(Array.from({ length: 5 }, () => t.open().read()))
  // No reversal, entry or event is made up for the settlements that are there.
  for (const records of results) assert.deepEqual(records, { ...t.data, settlementReversals: [] })
  assert.deepEqual([...t.saved.keys()].sort(), [RECORDS_KEY, 'records.v6-1', 'records.v6-2'])
  assert.deepEqual([t.saved.get('records.v6-1'), t.saved.get('records.v6-2'), stored(t.saved).schemaVersion], ['an earlier backup', t.raw, 7])
  const after = [...t.saved]
  await t.open().read()
  assert.deepEqual([...t.saved], after)
})

test('a version 6 upgrade that cannot be saved changes nothing, and a reversal of an old settlement can then be the first action', async () => {
  const t = await versionSix()
  const { wallet } = setup('administrator', t)
  const request = reversal(t.digital)
  t.fail.write = true
  await assert.rejects(t.open().read(), refuses('storage'))
  await assert.rejects(wallet.reverseSettlement(request), refuses('storage'))
  t.fail.write = false
  await assert.rejects(wallet.reverseSettlement(reversal('nothing')), refuses('not_found'))
  assert.deepEqual([...t.saved], [[RECORDS_KEY, t.raw]])
  assert.equal((await wallet.reverseSettlement(request)).posted, true)
  assert.equal((await wallet.reverseSettlement(reversal(t.cash))).posted, true)
  const { schemaVersion, data } = stored(t.saved)
  assert.deepEqual([t.saved.get('records.v6-1'), schemaVersion, data.settlementReversals.length], [t.raw, 7, 2])
  assert.deepEqual([data.tripSettlements, data.walletTopUps, data.walletCorrections, data.walletTransactions.slice(0, -2), data.integrationEvents.slice(0, -2)],
    [t.data.tripSettlements, t.data.walletTopUps, t.data.walletCorrections, t.data.walletTransactions, t.data.integrationEvents])
})

test('damaged version 6 data is not upgraded, a balance below zero or a reversal entry or event in it included, and a reset keeps a copy of it', async () => {
  const wallet = (data: DemoRecords) => data.driverWallets.find((row) => row.driver_id === data.tripSettlements[0].driver_id)!
  // Version 6 had no reversals, so nothing in it can have led to these.
  const entry = (amount: number) => (data: DemoRecords) => {
    const { trip_id, driver_id } = data.tripSettlements[0]
    const balance = wallet(data).earned_payout_centavos -= amount
    data.walletTransactions.push({
      id: `ledger-settlement-reversal-${trip_id}-1`, driver_id, wallet_kind: 'earned_payout', transaction_type: 'settlement_reversal_debit', direction: 'debit',
      amount_centavos: amount, trip_id, description: 'x', created_at: NOW.toISOString(), balance_after_centavos: balance,
    })
  }
  const damages: Record<string, (data: DemoRecords) => unknown> = {
    'correction missing': (data) => { data.walletCorrections.pop() },
    'balance below zero': (data) => { wallet(data).earned_payout_centavos = -1 },
    'load below zero': (data) => { wallet(data).prepaid_load_centavos = -1 },
    'reversal entry': entry(8_500),
    'reversal entry that ends below zero': entry(1_000_000),
    'reversal event': (data) => {
      const queued = data.integrationEvents.find((candidate) => candidate.event_type === 'trip.settlement.posted')!
      data.integrationEvents.push({ ...queued, id: 'event-x', idempotency_key: 'x', event_type: 'trip.settlement.reversed' } as never)
    },
  }
  for (const [name, damage] of Object.entries(damages)) {
    const t = await versionSix(damage)
    await assert.rejects(t.open().read(), refuses('corrupt'), name)
    await assert.rejects(t.open().update(() => {}), refuses('corrupt'), name)
    assert.deepEqual([...t.saved], [[RECORDS_KEY, t.raw]], name)
    await setup('administrator', t).reset()
    assert.deepEqual([t.saved.get('records.reset-1'), stored(t.saved).schemaVersion], [t.raw, 7])
  }
})

test('versions 1 to 6 have or get their opening balances before any other entry, keep them there, and take new entries after them', async () => {
  const versions = {
    1: async () => legacy(versionOne(), 1), 2: async () => legacy(versionTwo()), 3: async () => versionThree(), 4: () => versionFour(), 5: () => versionFive(), 6: () => versionSix(),
  }
  for (const [version, make] of Object.entries(versions)) {
    const t = await make()
    const old = Number(version) > 2 ? (JSON.parse(t.raw) as { data: DemoRecords }).data.walletTransactions : null
    const records = await t.open().read()
    assert.ok(isDemoRecords(records), version)
    if (old) assert.deepEqual(records.walletTransactions, old, version) // neither sorted nor added to
    const opening = records.walletTransactions.slice(0, 46)
    assert.deepEqual([opening.every((entry) => entry.transaction_type === 'opening_balance' && entry.amount_centavos > 0), records.walletTransactions.slice(46).some((entry) => entry.transaction_type === 'opening_balance')], [true, false], version)
    await setup('administrator', t).wallet.recordTopUp(topUp({ driver_id: 'demo-driver-3' }))
    const { data } = stored(t.saved)
    assert.deepEqual([data.walletTransactions.slice(0, -1), openingsComeFirst(data.walletTransactions), isDemoRecords(data)], [records.walletTransactions, true, true], version)
  }
})

test('data of versions 4 to 6 with an opening balance after another entry of its balance is refused, not upgraded or sorted', async () => {
  for (const make of [versionFour, versionFive, versionSix]) {
    const t = await make((data) => {
      const credit = data.walletTransactions.find((entry) => entry.transaction_type === 'trip_credit')!
      moveEntry(data, `opening-${credit.driver_id}-earned_payout`, (rest) => at(rest, credit.id) + 1)
    })
    await assert.rejects(t.open().read(), refuses('corrupt'))
    await assert.rejects(t.open().update(() => {}), refuses('corrupt'))
    assert.deepEqual([...t.saved], [[RECORDS_KEY, t.raw]])
    await setup('administrator', t).reset()
    assert.deepEqual([t.saved.get('records.reset-1'), stored(t.saved).schemaVersion], [t.raw, 7])
  }
})

test('data with a list that its version did not have yet is refused, not emptied', async () => {
  const lists: Record<number, (keyof DemoRecords)[]> = {
    3: ['tripSettlements', 'integrationEvents', 'walletTopUps', 'walletCorrections', 'settlementReversals'],
    4: ['walletTopUps', 'walletCorrections', 'settlementReversals'], 5: ['walletCorrections', 'settlementReversals'], 6: ['settlementReversals'],
  }
  const versions = { 3: versionThree, 4: versionFour, 5: versionFive, 6: versionSix }
  for (const version of [3, 4, 5, 6] as const) {
    for (const list of lists[version]) {
      for (const value of [[], [{ id: 'settlement-reversal-x' }]]) {
        const t = await versions[version]((data) => { Object.assign(data, { [list]: value }) })
        await assert.rejects(t.open().read(), refuses('corrupt'), `${version} ${list}`)
        assert.deepEqual([...t.saved], [[RECORDS_KEY, t.raw]])
      }
    }
  }
})
