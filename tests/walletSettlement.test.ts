// Simulated payment events and trip settlement: amounts, states, repeats, failures and what can never be altered.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { correctionsAgree } from '../src/app/backend/mock/corrections.ts'
import { createRecords } from '../src/app/backend/mock/repositories.ts'
import { postReversal, reversalsAgree } from '../src/app/backend/mock/reversals.ts'
import { seedRecords, type DemoRecords } from '../src/app/backend/mock/seed.ts'
import { eventsAreUnique, postSettlement, receivePaymentEvent, settlementsAgree, settlementStatus, simulatedPaymentEvent } from '../src/app/backend/mock/settlement.ts'
import { createRecordsStore, isDemoRecords, permanent, RECORDS_KEY, SCHEMA_VERSION } from '../src/app/backend/mock/storage.ts'
import { topUpsAgree } from '../src/app/backend/mock/topUps.ts'
import { fareCentavos, isWhole, ledgerAgrees, splitFare } from '../src/features/wallet/rules.ts'
import type { PaymentEvent, SentPaymentEvent, SettlementEvent } from '../src/features/wallet/types.ts'
import { at, memory, move, NOW, refuses, reversal, setup, staysDamaged } from './support/records.ts'

type App = ReturnType<typeof setup>
const stored = (app: Pick<App, 'saved'>) => (JSON.parse(app.saved.get(RECORDS_KEY)!) as { data: DemoRecords }).data
const storeOf = (app: App) => createRecordsStore(app.documents, app.store, () => NOW)
/** Changes the saved text directly, as no code of the app can. */
const tamper = (app: App, change: (records: DemoRecords) => unknown) => {
  const data = stored(app)
  change(data)
  app.saved.set(RECORDS_KEY, JSON.stringify({ schemaVersion: SCHEMA_VERSION, data }))
}

/** A trip completed through the dispatch repository. */
async function ride(app: Pick<App, 'dispatch'>, booking: string, driver = 'demo-driver-2', vehicle = 'demo-vehicle-1') {
  const id = await app.dispatch.assign(booking, driver, vehicle)
  for (const status of ['driver_en_route', 'arrived', 'passenger_onboard', 'in_progress'] as const) await app.dispatch.advance(id, status)
  await app.dispatch.complete(id, 99_999)
  return id
}
const row = async (app: App, id: string) => (await app.wallet.listCompletedTrips()).find((trip) => trip.trip_id === id)!
const walletOf = (records: DemoRecords, driver: string) => records.driverWallets.find((candidate) => candidate.driver_id === driver)!
const balances = (app: App, driver: string) => {
  const wallet = walletOf(stored(app), driver)
  return [wallet.earned_payout_centavos, wallet.prepaid_load_centavos]
}
const outbound = (records: DemoRecords) => records.integrationEvents.filter((event): event is SettlementEvent => event.direction === 'outbound')
const inbound = (records: DemoRecords) => records.integrationEvents.filter((event): event is PaymentEvent => event.direction === 'inbound')
/** Changes every copy of the time of the first settlement. */
const settledAt = (records: DemoRecords, time: string) => {
  const [settlement] = records.tripSettlements
  const queued = outbound(records).find((event) => event.id === settlement.outbox_event_id)!
  const entry = records.walletTransactions.find((candidate) => candidate.id === settlement.wallet_transaction_id)!
  settlement.settled_at = entry.created_at = queued.occurred_at = queued.created_at = queued.payload.settled_at = time
}
/** The four financial records. */
const finance = (records: DemoRecords) => [records.walletTransactions, records.driverWallets, records.tripSettlements, outbound(records)]

// ---- Calculation ----

test('share plus fee is always the fare, rounded like exact arithmetic, also for the largest fares', () => {
  const exact = (gross: number, bps: number) => Number((BigInt(gross) * BigInt(bps) + 5_000n) / 10_000n)
  const fares = [...Array.from({ length: 3_000 }, (_, n) => n + 1), 13_333, 28_000, 999_999_999_999]
  for (const bps of [1, 3333, 8500, 9500, 9999, 10_000]) {
    for (const gross of fares) {
      const { share, fee } = splitFare(gross, bps)
      assert.deepEqual([share, share + fee, fee >= 0], [exact(gross, bps), gross, true], `${gross} at ${bps}`)
    }
  }
  assert.deepEqual([[28_000, 8500], [18_000, 8500], [16_000, 8500], [28_000, 9500], [1, 5000], [10, 8500]].map(([gross, bps]) => splitFare(gross, bps)), [
    { share: 23_800, fee: 4_200 }, { share: 15_300, fee: 2_700 }, { share: 13_600, fee: 2_400 }, { share: 26_600, fee: 1_400 }, { share: 1, fee: 0 }, { share: 9, fee: 1 },
  ])
})

test('fares whose share ends in exactly half a centavo, or needs more digits than a number holds, are split exactly', () => {
  // [centavos, rate, share]. A plain formula with fractions, with pesos, or in one multiplication gets at least one wrong.
  const cases = [
    [29, 8500, 25], [115, 8500, 98], [25, 5800, 15], [45, 7000, 32], [50, 2900, 15], [30, 9500, 29], [50, 9500, 48], [50, 8500, 43],
    [999_999_995_001, 9999, 999_899_995_001], [999_999_999_999, 8500, 849_999_999_999], [999_999_999_999, 10_000, 999_999_999_999],
  ] as const
  for (const [gross, bps, share] of cases) assert.deepEqual(splitFare(gross, bps), { share, fee: gross - share }, `${gross} at ${bps}`)
})

test('a fare is usable only in PHP, above zero and with at most two decimals', () => {
  for (const [fare, centavos] of [[280, 28_000], [0.01, 1], [0.29, 29], [1.15, 115], [133.33, 13_333], [1.1, 110], [9_999_999_999.99, 999_999_999_999]]) assert.equal(fareCentavos(fare, 'PHP'), centavos)
  for (const fare of [0, -1, 1.005, 280.001, Number.NaN, Infinity, '280', null]) assert.equal(fareCentavos(fare, 'PHP'), null, String(fare))
  for (const currency of ['USD', 'php', null]) assert.equal(fareCentavos(280, currency), null)
})

test('a fare that cannot be told apart from its neighbours is refused, and so is any above the limit of the database', () => {
  // Multiplied by 100, both end up a little below the whole number.
  assert.deepEqual([fareCentavos(0.29, 'PHP'), fareCentavos(1.15, 'PHP')], [29, 115])
  assert.equal(fareCentavos(10_000_000_000, 'PHP'), null)
  const [one, two] = ['70368744177664.01', '70368744177664.02'].map(Number)
  assert.equal(one, two)
  for (const fare of [one, 90_071_992_547_409.92, Number.MAX_SAFE_INTEGER, Number.MAX_VALUE]) assert.equal(fareCentavos(fare, 'PHP'), null, String(fare))
  assert.deepEqual([Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1].map((value) => isWhole(value, 1)), [true, false])
})

test('fares of ₱0.29 and ₱1.15 settle to the exact centavo, from the payment event to the balance', async () => {
  for (const [fare, gross, share, fee] of [[0.29, 29, 25, 4], [1.15, 115, 98, 17]] as const) {
    const app = setup()
    await app.drivers.list()
    tamper(app, (records) => { records.bookings[9].quoted_fare = records.bookings[4].quoted_fare = fare })
    const digital = await ride(app, 'demo-booking-10')
    const cash = await ride(app, 'demo-booking-5', 'demo-driver-14', 'demo-vehicle-2')
    for (const id of [digital, cash]) {
      await app.wallet.simulatePayment(id)
      assert.equal((await app.wallet.settle(id)).posted, true)
    }
    const records = stored(app)
    assert.deepEqual(inbound(records).map((event) => event.payload.amount_centavos), [gross, gross])
    for (const part of [...records.tripSettlements, ...outbound(records).map((event) => event.payload)]) {
      assert.deepEqual([part.gross_fare_centavos, part.driver_net_share_centavos, part.platform_fee_centavos], [gross, share, fee])
    }
    assert.deepEqual([balances(app, 'demo-driver-2'), balances(app, 'demo-driver-14')], [[250_000 + share, 80_000], [250_000, 80_000 - fee]])
  }
})

// ---- The two actions ----

test('the seeded confirmed booking is the GCash city ride of ₱280 that the examples use', () => {
  const booking = seedRecords(NOW).bookings.find((candidate) => candidate.id === 'demo-booking-10')!
  assert.deepEqual([booking.service_type, booking.payment_method, booking.quoted_fare, booking.currency, typeof booking.payment_confirmed_at], ['city_ride', 'gcash', 280, 'PHP', 'string'])
})

test('digital trip: the event changes no money, then settling credits ₱238 of ₱280 and queues one Team 5 event', async () => {
  const app = setup()
  const id = await ride(app, 'demo-booking-10')
  const before = finance(stored(app))
  assert.deepEqual([(await row(app, id)).settlement, await app.wallet.settle(id)], ['awaiting_payment', { posted: false, state: 'awaiting_payment' }])

  assert.deepEqual(await app.wallet.simulatePayment(id), { recorded: true, state: 'ready_to_settle' })
  assert.deepEqual(finance(stored(app)), before)
  const [event] = inbound(stored(app))
  assert.deepEqual(event, {
    id: 'event-t10-pay-demo-booking-10', direction: 'inbound', source_team: 'team10', target_team: 'team9', event_type: 'payment.confirmed', schema_version: '1.0',
    correlation_id: 'demo-correlation-demo-booking-10', idempotency_key: 't10-pay-demo-booking-10', external_reference: 'DEMO-T10-demo-booking-10',
    occurred_at: '2026-12-03T01:00:00.000Z',
    payload: { external_booking_id: 'DEMO-T10-demo-booking-10', amount_centavos: 28_000, currency: 'PHP', payment_reference: 'DEMO-PAY-demo-booking-10' },
    simulated: true, provisional: false, status: 'received', created_at: NOW.toISOString(),
  })

  assert.deepEqual(await app.wallet.settle(id), { posted: true, state: 'settled' })
  const records = stored(app)
  assert.deepEqual(balances(app, 'demo-driver-2'), [273_800, 80_000])
  assert.deepEqual(records.walletTransactions.slice(46), [{
    id: `ledger-settlement-${id}`, driver_id: 'demo-driver-2', wallet_kind: 'earned_payout', transaction_type: 'trip_credit', direction: 'credit',
    amount_centavos: 23_800, trip_id: id, created_at: NOW.toISOString(), balance_after_centavos: 273_800,
    description: 'Simulated digital trip: driver share. No money moved.',
  }])
  assert.deepEqual(records.tripSettlements, [{
    id: `settlement-${id}`, trip_id: id, booking_id: 'demo-booking-10', driver_id: 'demo-driver-2', service_type: 'city_ride', payment_method: 'gcash', currency: 'PHP',
    driver_share_bps: 8500, gross_fare_centavos: 28_000, driver_net_share_centavos: 23_800, platform_fee_centavos: 4_200,
    wallet_transaction_id: `ledger-settlement-${id}`, payment_event_id: event.id, outbox_event_id: `event-trip-settlement-${id}`,
    settled_at: NOW.toISOString(), settled_by: 'administrator', simulated: true,
  }])
  const [queued] = outbound(records)
  assert.deepEqual([queued.event_type, queued.target_team, queued.status, queued.attempts, queued.simulated, queued.idempotency_key, queued.correlation_id],
    ['trip.settlement.posted', 'team5', 'queued', 0, true, `trip-settlement-${id}`, event.correlation_id])
  assert.deepEqual(queued.payload, {
    trip_id: id, booking_id: 'demo-booking-10', external_booking_id: 'DEMO-T10-demo-booking-10', driver_id: 'demo-driver-2', gross_fare_centavos: 28_000,
    driver_net_share_centavos: 23_800, platform_fee_centavos: 4_200, payment_method: 'gcash', currency: 'PHP',
    wallet_transaction_id: `ledger-settlement-${id}`, settled_at: NOW.toISOString(), simulated: true,
  })
  assert.equal(inbound(records).length, 1)
})

test('cash trip: the provisional event, then the ₱27 fee of a ₱180 fare leaves the prepaid load and no earnings are credited', async () => {
  const app = setup()
  const id = await ride(app, 'demo-booking-5', 'demo-driver-14', 'demo-vehicle-2')
  await app.wallet.simulatePayment(id)
  const [event] = inbound(stored(app))
  assert.deepEqual([event.event_type, event.provisional, event.simulated, event.occurred_at, event.payload.payment_reference],
    ['payment.cash_collected', true, true, NOW.toISOString(), 'DEMO-CASH-demo-booking-5'])
  assert.deepEqual(await app.wallet.settle(id), { posted: true, state: 'settled' })
  assert.deepEqual(balances(app, 'demo-driver-14'), [250_000, 77_300])
  const entry = stored(app).walletTransactions.at(-1)!
  assert.deepEqual([entry.transaction_type, entry.direction, entry.wallet_kind, entry.amount_centavos, entry.balance_after_centavos], ['cash_commission_debit', 'debit', 'prepaid_load', 2_700, 77_300])
})

test('insufficient load: the event is kept, nothing is posted, and repeated retries change nothing', async () => {
  const app = setup()
  const id = await ride(app, 'demo-booking-4', 'demo-driver-6')
  const before = finance(stored(app))
  assert.deepEqual(await app.wallet.simulatePayment(id), { recorded: true, state: 'insufficient_prepaid_load' })
  const text = app.saved.get(RECORDS_KEY)
  for (let attempt = 0; attempt < 3; attempt += 1) assert.deepEqual(await app.wallet.settle(id), { posted: false, state: 'insufficient_prepaid_load' })
  assert.equal(app.saved.get(RECORDS_KEY), text)
  assert.deepEqual(finance(stored(app)), before)
  assert.deepEqual([inbound(stored(app)).length, balances(app, 'demo-driver-6')], [1, [250_000, 2_000]])
  const view = await row(app, id)
  assert.deepEqual([view.settlement, view.amounts!.platform_fee_centavos, view.balance_centavos, view.settled, view.outbox_event], ['insufficient_prepaid_load', 2_400, 2_000, null, null])

  // The load then becomes exactly enough (a real top-up does this in walletTopUps.test.ts): the kept event is enough, and it posts once.
  tamper(app, (records) => {
    const opening = records.walletTransactions.find((e) => e.driver_id === 'demo-driver-6' && e.wallet_kind === 'prepaid_load')!
    opening.amount_centavos = opening.balance_after_centavos = walletOf(records, 'demo-driver-6').prepaid_load_centavos = 2_400
  })
  assert.deepEqual([await app.wallet.settle(id), await app.wallet.settle(id)], [{ posted: true, state: 'settled' }, { posted: false, state: 'settled' }])
  assert.deepEqual([balances(app, 'demo-driver-6'), inbound(stored(app)).length, stored(app).tripSettlements.length], [[250_000, 0], 1, 1])
})

test('load equal to the fee is enough; one centavo less is not', async () => {
  for (const [fare, fee, state] of [[133.33, 2_000, 'ready_to_settle'], [133.4, 2_001, 'insufficient_prepaid_load']] as const) {
    const app = setup()
    await app.drivers.list()
    tamper(app, (records) => { records.bookings[3].quoted_fare = fare })
    const id = await ride(app, 'demo-booking-4', 'demo-driver-6')
    assert.equal((await row(app, id)).amounts!.platform_fee_centavos, fee)
    assert.equal((await app.wallet.simulatePayment(id)).state, state)
    assert.equal((await app.wallet.settle(id)).posted, state === 'ready_to_settle')
    assert.deepEqual(balances(app, 'demo-driver-6'), [250_000, state === 'ready_to_settle' ? 0 : 2_000])
  }
})

test('a zero fee or share writes no ledger entry, and the settlement and outbox still carry the exact amounts', async () => {
  for (const [booking, fare, bps, share, fee] of [['demo-booking-4', 160, 10_000, 16_000, 0], ['demo-booking-10', 0.01, 1, 0, 1]] as const) {
    const app = setup()
    await app.wallet.setRate('city_ride', bps)
    tamper(app, (records) => { records.bookings.find((b) => b.id === booking)!.quoted_fare = fare })
    const id = await ride(app, booking)
    const before = stored(app)
    await app.wallet.simulatePayment(id)
    assert.deepEqual(await app.wallet.settle(id), { posted: true, state: 'settled' })
    const records = stored(app)
    assert.ok(isDemoRecords(records))
    assert.deepEqual([records.walletTransactions, records.driverWallets], [before.walletTransactions, before.driverWallets])
    const expected = [Math.round(fare * 100), share, fee, null]
    for (const part of [records.tripSettlements[0], outbound(records)[0].payload]) {
      assert.deepEqual([part.gross_fare_centavos, part.driver_net_share_centavos, part.platform_fee_centavos, part.wallet_transaction_id], expected)
    }
    assert.equal((await row(app, id)).amounts!.change_centavos, 0)
    assert.equal((await app.wallet.settle(id)).posted, false)
    // An invented zero entry would be refused.
    await assert.rejects(storeOf(app).update((r) => { r.walletTransactions.push({ ...r.walletTransactions[0], id: 'zero', transaction_type: 'trip_credit', trip_id: id, amount_centavos: 0 }) }), refuses('blocked'))
  }
})

test('the rate saved at assignment is used, whatever the policy says later', async () => {
  const app = setup()
  const id = await ride(app, 'demo-booking-10')
  await app.wallet.setRate('city_ride', 5000)
  await app.wallet.simulatePayment(id)
  await app.wallet.settle(id)
  assert.deepEqual([stored(app).tripSettlements[0].driver_share_bps, balances(app, 'demo-driver-2')[0]], [8500, 273_800])
})

test('a driver suspended or made inactive after the ride can still be settled for', async () => {
  for (const status of ['suspended', 'inactive'] as const) {
    const app = setup()
    const id = await ride(app, 'demo-booking-10')
    await app.drivers.update('demo-driver-2', { ...(await app.drivers.get('demo-driver-2'))!.full!, status })
    await app.wallet.simulatePayment(id)
    assert.equal((await app.wallet.settle(id)).posted, true, status)
    await assert.rejects(app.drivers.remove('demo-driver-2'), refuses('blocked'))
  }
})

test('completing a trip creates no event, settlement, ledger entry or outbox event', async () => {
  const app = setup('operational_dispatcher')
  await app.dispatch.listTrips()
  const before = stored(app)
  await ride(app, 'demo-booking-10')
  await app.dispatch.complete('demo-trip-3', 99_999)
  const after = stored(app)
  assert.deepEqual([after.walletTransactions, after.driverWallets, after.tripSettlements, after.integrationEvents], [before.walletTransactions, before.driverWallets, [], []])
})

// ---- Trips that cannot be settled ----

test('trips without a booking or saved rate, metered trips, unusable fares and unfinished trips accept no event and no settlement', async () => {
  const changed = async (change: (records: DemoRecords) => unknown) => {
    const app = setup()
    await app.drivers.list()
    tamper(app, change)
    return app
  }
  const app = setup()
  await app.dispatch.close('demo-trip-1', 'cancelled', 'Sample')
  const metered = await changed((r) => { r.bookings[3].service_type = 'metered_taxi' })
  const free = await changed((r) => { r.bookings[3].quoted_fare = 0 })
  const foreign = await changed((r) => { r.bookings[3].currency = 'USD' })
  const legacy = await changed((r) => { for (const trip of r.trips) trip.driver_share_bps = null })
  await legacy.dispatch.complete('demo-trip-3', 99_999)

  for (const [target, id, state] of [
    [app, 'demo-past-trip-1', 'not_settleable'], [app, 'demo-past-trip-2', 'not_settleable'], [app, 'demo-past-trip-3', 'not_completed'],
    [app, 'demo-trip-1', 'not_completed'], [app, 'demo-trip-2', 'not_completed'], [metered, await ride(metered, 'demo-booking-4'), 'awaiting_fare'],
    [free, await ride(free, 'demo-booking-4'), 'awaiting_fare'], [foreign, await ride(foreign, 'demo-booking-4'), 'awaiting_fare'], [legacy, 'demo-trip-3', 'not_settleable'],
  ] as const) {
    const before = [...target.saved]
    await assert.rejects(target.wallet.simulatePayment(id), refuses('blocked'), id)
    assert.deepEqual(await target.wallet.settle(id), { posted: false, state }, id)
    assert.deepEqual([...target.saved], before, id)
  }
  await assert.rejects(app.wallet.simulatePayment('nothing'), refuses('not_found'))
  await assert.rejects(app.wallet.settle('nothing'), refuses('not_found'))
})

// ---- Event validation and repeats ----

/** A completed trip and the event that belongs to it. */
async function waiting(booking = 'demo-booking-10') {
  const app = setup()
  const id = await ride(app, booking)
  return { app, id, sent: simulatedPaymentEvent(id, stored(app)), store: storeOf(app) }
}
const send = (store: ReturnType<typeof storeOf>, event: unknown, now = NOW) => store.update((records) => receivePaymentEvent(records, event, now))
const withPayload = (event: SentPaymentEvent, payload: object) => ({ ...event, payload: { ...event.payload, ...payload } })
const forBooking = (event: SentPaymentEvent, booking: string) =>
  ({ ...withPayload(event, { external_booking_id: `DEMO-T10-${booking}` }), external_reference: `DEMO-T10-${booking}` })
const omit = (value: object, key: string) => Object.fromEntries(Object.entries(value).filter(([name]) => name !== key))
const backwards = (value: object) => Object.fromEntries(Object.entries(value).reverse())

test('an event with any field missing, unknown or wrong is refused, and nothing is saved', async () => {
  const { app, sent, store } = await waiting()
  const cases: [string, unknown][] = [
    ['not an object', null], ['a list', [sent]], ['text', JSON.stringify(sent)],
    ...Object.keys(sent).map((key): [string, unknown] => [`without ${key}`, omit(sent, key)]),
    ...Object.keys(sent.payload).map((key): [string, unknown] => [`payload without ${key}`, { ...sent, payload: omit(sent.payload, key) }]),
    ['an extra field', { ...sent, final_fare: 1 }], ['an extra payload field', withPayload(sent, { driver_net_share: 1 })],
    ['direction', { ...sent, direction: 'outbound' }], ['source', { ...sent, source_team: 'team5' }], ['target', { ...sent, target_team: 'team10' }],
    ['version', { ...sent, schema_version: '2.0' }], ['type', { ...sent, event_type: 'payment.refunded' }],
    ['not marked simulated', { ...sent, simulated: false }], ['marked provisional', { ...sent, provisional: true }],
    ['correlation', { ...sent, correlation_id: ' ' }], ['empty key', { ...sent, idempotency_key: '' }], ['outbox key', { ...sent, idempotency_key: 'trip-settlement-x' }],
    ['time text', { ...sent, occurred_at: 'yesterday' }], ['time without zone', { ...sent, occurred_at: '2026-12-03T01:00:00' }],
    ['future time', { ...sent, occurred_at: '2026-12-03T02:00:00.001Z' }],
    ['references differ', { ...sent, external_reference: 'DEMO-T10-demo-booking-5' }], ['no payment reference', withPayload(sent, { payment_reference: '' })],
    ['currency', withPayload(sent, { currency: 'USD' })],
    ...[0, -28_000, 28_000.5, Number.NaN, Infinity, '28000', null].map((amount): [string, unknown] => [`amount ${amount}`, withPayload(sent, { amount_centavos: amount })]),
  ]
  const before = [...app.saved]
  for (const [name, event] of cases) {
    await assert.rejects(send(store, event), refuses('invalid'), name)
    assert.deepEqual([...app.saved], before, name)
  }
  assert.equal(await send(store, sent), true)
})

test('an event that does not fit its booking is refused, and nothing is saved', async () => {
  const { app, sent, store } = await waiting()
  const cash = simulatedPaymentEvent(await ride(app, 'demo-booking-5', 'demo-driver-14', 'demo-vehicle-2'), stored(app))
  const before = [...app.saved]
  const cases: [string, unknown][] = [
    ['one centavo less', withPayload(sent, { amount_centavos: 27_999 })], ['one centavo more', withPayload(sent, { amount_centavos: 28_001 })],
    ['cash, wrong amount', withPayload(cash, { amount_centavos: 17_999 })],
    ['unknown booking', forBooking(sent, 'nothing')], ['booking without a trip', forBooking(cash, 'demo-booking-4')], ['trip still open', forBooking(cash, 'demo-booking-1')],
    ['cash event for a digital booking', { ...sent, event_type: 'payment.cash_collected', provisional: true }],
    ['digital event for a cash booking', { ...cash, event_type: 'payment.confirmed', provisional: false }],
  ]
  for (const [name, event] of cases) {
    await assert.rejects(send(store, event), refuses('blocked'), name)
    assert.deepEqual([...app.saved], before, name)
  }
})

test('no other digital booking can be confirmed, even if its data says it was', async () => {
  const app = setup()
  await app.drivers.list()
  tamper(app, (records) => { records.bookings[5].payment_confirmed_at = '2026-12-03T01:00:00.000Z' })
  const id = await ride(app, 'demo-booking-6')
  const before = [...app.saved]
  await assert.rejects(app.wallet.simulatePayment(id), (error: unknown) => refuses('blocked')(error) && /demo-booking-10 only/.test((error as Error).message))
  assert.deepEqual([...app.saved], before)
})

test('booking 10 itself accepts no event without its confirmation', async () => {
  const app = setup()
  const id = await ride(app, 'demo-booking-10')
  tamper(app, (records) => { records.bookings[9].payment_confirmed_at = null })
  const before = [...app.saved]
  await assert.rejects(app.wallet.simulatePayment(id), refuses('blocked'))
  assert.deepEqual([await app.wallet.settle(id), [...app.saved]], [{ posted: false, state: 'awaiting_payment' }, before])
})

test('an event of another type for the same booking is not a repeat, even with a new key and the same amount and reference', async () => {
  const { app, sent, store } = await waiting()
  await send(store, sent)
  const before = [...app.saved]
  const other = { ...sent, event_type: 'payment.cash_collected', provisional: true, idempotency_key: 't10-other' }
  await assert.rejects(send(store, other), (error: unknown) => refuses('blocked')(error) && /different payment event is already recorded/.test((error as Error).message))
  assert.deepEqual([...app.saved], before)
})

test('repeats: identical content writes nothing, and any change under the same key is refused', async () => {
  const { app, id, sent, store } = await waiting()
  assert.equal(await send(store, sent), true)
  const check = async () => {
    const before = [...app.saved]
    assert.equal(await send(store, structuredClone(sent), new Date('2026-12-05T00:00:00Z')), false)
    // The order in which a sender writes the fields does not matter.
    assert.equal(await send(store, { ...backwards(sent), payload: backwards(sent.payload) }), false)
    assert.equal((await app.wallet.simulatePayment(id)).recorded, false)
    const changed: [string, unknown][] = [
      ['amount', withPayload(sent, { amount_centavos: 27_000 })], ['reference', withPayload(sent, { payment_reference: 'OTHER' })],
      ['time', { ...sent, occurred_at: '2026-12-03T00:59:00.000Z' }], ['correlation', { ...sent, correlation_id: 'other' }],
      ['type', { ...sent, event_type: 'payment.cash_collected', provisional: true }], ['booking', forBooking(sent, 'demo-booking-5')],
    ]
    for (const [name, event] of changed) await assert.rejects(send(store, event), refuses('blocked'), name)

    assert.equal(await send(store, { ...sent, idempotency_key: 't10-other' }), false) // the same payment under a new key
    await assert.rejects(send(store, { ...withPayload(sent, { payment_reference: 'SECOND' }), idempotency_key: 't10-other' }), refuses('blocked'))
    await assert.rejects(send(store, { ...withPayload(sent, { amount_centavos: 100 }), idempotency_key: 't10-other' }), refuses('blocked'))
    assert.deepEqual([...app.saved], before)
  }
  await check()
  await app.wallet.settle(id)
  await check() // a repeat after settlement changes nothing either
  assert.deepEqual([stored(app).integrationEvents.length, stored(app).tripSettlements.length, balances(app, 'demo-driver-2')], [2, 1, [273_800, 80_000]])
})

test('a payment reference cannot pay for two bookings', async () => {
  const { app, sent, store } = await waiting()
  const cash = simulatedPaymentEvent(await ride(app, 'demo-booking-5', 'demo-driver-14', 'demo-vehicle-2'), stored(app))
  await send(store, sent)
  const before = [...app.saved]
  await assert.rejects(send(store, withPayload(cash, { payment_reference: sent.payload.payment_reference })),
    (error: unknown) => refuses('blocked')(error) && /already used for another booking/.test((error as Error).message))
  assert.deepEqual([...app.saved], before)
})

test('the simulated event is the same whenever it is built, also when the seeded confirmation lies in the future', async () => {
  const early = new Date('2026-12-02T22:00:00Z') // 06:00 in Manila; the seed confirms booking 10 at 09:00
  const backing = memory()
  let time = early
  const app = createRecords(createRecordsStore(backing.documents, backing.store, () => time), () => 'administrator', () => time)
  const id = await ride(app, 'demo-booking-10')
  assert.ok(Date.parse(stored(backing).bookings[9].payment_confirmed_at!) > early.getTime())
  const first = simulatedPaymentEvent(id, stored(backing))
  assert.equal(first.occurred_at, early.toISOString())
  assert.equal((await app.wallet.simulatePayment(id)).recorded, true)
  time = new Date('2026-12-04T05:00:00Z')
  assert.deepEqual(simulatedPaymentEvent(id, stored(backing)), first)
  assert.equal((await app.wallet.simulatePayment(id)).recorded, false)
  assert.equal((await app.wallet.settle(id)).posted, true)
  assert.deepEqual([stored(backing).integrationEvents[0].created_at, stored(backing).tripSettlements[0].settled_at], [early.toISOString(), time.toISOString()])
})

// ---- All or nothing, and simultaneous attempts ----

test('a save that fails leaves event, ledger, balance, settlement and outbox unchanged, and trying again works once', async () => {
  const app = setup()
  const id = await ride(app, 'demo-booking-10')
  for (const [call, done] of [
    [() => app.wallet.simulatePayment(id), { recorded: true, state: 'ready_to_settle' }], [() => app.wallet.settle(id), { posted: true, state: 'settled' }],
  ] as const) {
    const before = [...app.saved]
    for (const failing of ['write', 'read'] as const) {
      app.fail[failing] = true
      await assert.rejects(call(), refuses('storage'))
      app.fail[failing] = false
    }
    assert.deepEqual([...app.saved], before)
    assert.deepEqual(await call(), done)
  }
  assert.deepEqual([stored(app).walletTransactions.length, stored(app).tripSettlements.length, stored(app).integrationEvents.length], [47, 1, 2])
})

test('a settlement missing any one of its four parts is refused as a whole', async () => {
  const app = setup()
  const id = await ride(app, 'demo-booking-10')
  await app.wallet.simulatePayment(id)
  const before = [...app.saved]
  const missing: Record<string, (records: DemoRecords) => unknown> = {
    settlement: (r) => r.tripSettlements.pop(), ledger: (r) => r.walletTransactions.pop(), outbox: (r) => r.integrationEvents.pop(),
    balance: (r) => { walletOf(r, 'demo-driver-2').earned_payout_centavos = 250_000 },
  }
  for (const [name, undo] of Object.entries(missing)) {
    await assert.rejects(storeOf(app).update((records) => { assert.equal(postSettlement(records, id, NOW).posted, true); undo(records) }), refuses('blocked'), name)
    assert.deepEqual([...app.saved], before, name)
  }
})

test('simultaneous attempts from several instances record one event and post one settlement', async () => {
  const app = setup()
  const id = await ride(app, 'demo-booking-10')
  const tabs = Array.from({ length: 6 }, () => app.open())
  const events = await Promise.all(tabs.map((tab) => tab.wallet.simulatePayment(id)))
  assert.deepEqual([events.filter((e) => e.recorded).length, new Set(events.map((e) => e.state)).size], [1, 1])
  const results = await Promise.all(tabs.map((tab) => tab.wallet.settle(id)))
  assert.deepEqual([results.filter((r) => r.posted).length, results.every((r) => r.state === 'settled')], [1, true])
  assert.deepEqual([stored(app).tripSettlements.length, stored(app).walletTransactions.length, outbound(stored(app)).length, balances(app, 'demo-driver-2')], [1, 47, 1, [273_800, 80_000]])
})

test('two cash trips of one driver share one load: the second is blocked once the first has used it', async () => {
  const app = setup()
  await app.drivers.list()
  tamper(app, (records) => { records.bookings[3].quoted_fare = 100; records.bookings[4].quoted_fare = 120 }) // fees of ₱15 and ₱18 against ₱20
  const ids = [await ride(app, 'demo-booking-4', 'demo-driver-6'), await ride(app, 'demo-booking-5', 'demo-driver-6')]
  for (const id of ids) assert.equal((await app.wallet.simulatePayment(id)).state, 'ready_to_settle')
  const results = await Promise.all(ids.map((id) => app.open().wallet.settle(id)))
  assert.deepEqual(results.map((r) => r.state).sort(), ['insufficient_prepaid_load', 'settled'])
  assert.ok(balances(app, 'demo-driver-6')[1] >= 0)
  assert.equal(stored(app).tripSettlements.length, 1)
})

// ---- What can never be altered ----

test('the terms of an assigned booking, and what a trip was assigned, cannot be changed by any code', async () => {
  const app = setup()
  const id = await ride(app, 'demo-booking-5', 'demo-driver-14', 'demo-vehicle-2')
  const booking = (r: DemoRecords) => r.bookings.find((b) => b.id === 'demo-booking-5')!
  const trip = (r: DemoRecords) => r.trips.find((t) => t.id === id)!
  const before = [...app.saved]
  const altered: Record<string, (r: DemoRecords) => unknown> = {
    fare: (r) => { booking(r).quoted_fare = 1 }, method: (r) => { booking(r).payment_method = 'gcash' }, service: (r) => { booking(r).service_type = 'metered_taxi' },
    currency: (r) => { booking(r).currency = 'USD' }, confirmation: (r) => { booking(r).payment_confirmed_at = NOW.toISOString() },
    'fare of an open trip': (r) => { r.bookings[0].quoted_fare = 1 }, removed: (r) => { r.bookings = r.bookings.filter((b) => b.id !== 'demo-booking-5') },
    driver: (r) => { trip(r).driver_id = 'demo-driver-15' }, 'assignment time': (r) => { trip(r).assigned_at = '2020-01-01T00:00:00.000Z' },
    'completion time': (r) => { trip(r).completed_at = '2020-01-01T00:00:00.000Z' }, rate: (r) => { trip(r).driver_share_bps = 1 },
    'booking link': (r) => { trip(r).booking_id = null }, 'a link made up for an old trip': (r) => { r.trips.find((t) => t.id === 'demo-past-trip-1')!.booking_id = 'demo-booking-8' },
    'fare during the assignment itself': (r) => {
      r.bookings[3].quoted_fare = 999
      r.bookings[3].status = 'assigned'
      r.trips.push({ ...trip(r), id: 'new', booking_id: 'demo-booking-4', status: 'cancelled' })
    },
  }
  for (const [name, change] of Object.entries(altered)) {
    await assert.rejects(storeOf(app).update(change), refuses('blocked'), name)
    assert.deepEqual([...app.saved], before, name)
  }
  // Operational changes still work: an unassigned booking, a booking status, and everything dispatch does.
  await storeOf(app).update((r) => { r.bookings[3].quoted_fare = 170 })
  await app.dispatch.close('demo-trip-1', 'cancelled', 'Sample')
  assert.equal(stored(app).bookings[0].status, 'cancelled')
})

test('events, settlements, outbox and ledger entries cannot be changed or removed, even consistently', async () => {
  const app = setup()
  const id = await ride(app, 'demo-booking-10')
  await app.wallet.simulatePayment(id)
  await app.wallet.settle(id)
  const before = [...app.saved]
  // Times that fit the order of event and settlement, so that only the rule against altering records can refuse them.
  const [earlier, between, later] = ['2026-12-03T00:00:00.000Z', '2026-12-03T01:30:00.000Z', '2026-12-03T03:00:00.000Z']
  const altered: Record<string, (r: DemoRecords) => unknown> = {
    'event time': (r) => { inbound(r)[0].occurred_at = earlier; assert.ok(isDemoRecords(r)) },
    'event record time': (r) => { inbound(r)[0].created_at = between; assert.ok(isDemoRecords(r)) },
    'ledger text': (r) => { r.walletTransactions.at(-1)!.description = 'Real' },
    'delivered': (r) => { Object.assign(outbound(r)[0], { status: 'succeeded' }) },
    // Every copy of the time changes together.
    'settlement time everywhere': (r) => { settledAt(r, later); assert.ok(isDemoRecords(r)) },
    'the whole settlement undone': (r) => {
      r.tripSettlements.pop(); r.walletTransactions.pop(); r.integrationEvents.pop()
      walletOf(r, 'demo-driver-2').earned_payout_centavos = 250_000
      assert.ok(isDemoRecords(r))
    },
  }
  for (const [name, change] of Object.entries(altered)) {
    await assert.rejects(storeOf(app).update(change), refuses('blocked'), name)
    assert.deepEqual([...app.saved], before, name)
  }
  await app.reset() // allowed, after its backup
  assert.deepEqual([stored(app).tripSettlements, stored(app).integrationEvents, app.saved.get('records.reset-1')], [[], [], before[0][1]])
})

test('inconsistent settlements, events and trip entries count as damaged', async () => {
  const app = setup()
  const id = await ride(app, 'demo-booking-10')
  const cash = await ride(app, 'demo-booking-5', 'demo-driver-14', 'demo-vehicle-2')
  for (const trip of [id, cash]) { await app.wallet.simulatePayment(trip); await app.wallet.settle(trip) }
  const good = stored(app)
  assert.ok(isDemoRecords(good))
  const wallet = (r: DemoRecords) => walletOf(r, 'demo-driver-2')
  const entry = (r: DemoRecords) => r.walletTransactions.find((e) => e.transaction_type === 'trip_credit')!
  const broken: Record<string, (r: DemoRecords) => unknown> = {
    'fare of the settled booking': (r) => { r.bookings[9].quoted_fare = 281 }, 'rate of the settled trip': (r) => { r.trips.find((t) => t.id === id)!.driver_share_bps = 9000 },
    'trip reopened': (r) => { r.trips.find((t) => t.id === id)!.status = 'in_progress' },
    'settlement fare': (r) => { r.tripSettlements[0].gross_fare_centavos += 1 },
    'share and fee moved': (r) => { r.tripSettlements[0].driver_net_share_centavos += 1; r.tripSettlements[0].platform_fee_centavos -= 1 },
    'settlement driver': (r) => { r.tripSettlements[0].driver_id = 'demo-driver-3' }, 'not simulated': (r) => { Object.assign(r.tripSettlements[0], { simulated: false }) },
    'settlement without its ledger link': (r) => { r.tripSettlements[0].wallet_transaction_id = null },
    'settlement missing': (r) => r.tripSettlements.shift(), 'settlement twice': (r) => r.tripSettlements.push({ ...r.tripSettlements[0], id: 'again' }),
    'entry and balance changed together': (r) => { entry(r).amount_centavos = 1; entry(r).balance_after_centavos = wallet(r).earned_payout_centavos = 250_001 },
    'entry missing': (r) => { r.walletTransactions = r.walletTransactions.filter((e) => e !== entry(r)); wallet(r).earned_payout_centavos = 250_000 },
    'entry without a settlement': (r) => {
      r.walletTransactions.push({ ...entry(r), id: 'extra', balance_after_centavos: 297_600 })
      wallet(r).earned_payout_centavos = 297_600
    },
    'debit marked as credit': (r) => { r.walletTransactions.at(-1)!.direction = 'credit' }, 'entry in the other balance': (r) => { entry(r).wallet_kind = 'prepaid_load' },
    'trip entry without a trip': (r) => { entry(r).trip_id = null }, 'opening entry with a trip': (r) => { r.walletTransactions[0].trip_id = id },
    'unknown entry type': (r) => { Object.assign(entry(r), { transaction_type: 'top_up' }) },
    'event amount': (r) => { inbound(r)[0].payload.amount_centavos = 1 }, 'event missing': (r) => r.integrationEvents.shift(),
    'event not simulated': (r) => { Object.assign(inbound(r)[0], { simulated: false }) }, 'cash event no longer provisional': (r) => { inbound(r)[1].provisional = false },
    'event key and id differ': (r) => { inbound(r)[0].idempotency_key = 't10-x' }, 'event twice': (r) => r.integrationEvents.push({ ...inbound(r)[0], id: 'event-t10-x', idempotency_key: 't10-x' }),
    'outbox missing': (r) => { r.integrationEvents = inbound(r) }, 'outbox delivered': (r) => { Object.assign(outbound(r)[0], { status: 'succeeded', attempts: 1 }) },
    'outbox amount': (r) => { outbound(r)[0].payload.platform_fee_centavos = 0 },
    'outbox without a settlement': (r) => r.integrationEvents.push({ ...outbound(r)[0], id: 'event-x', idempotency_key: 'x' }),
    'event is null': (r) => { Object.assign(r, { integrationEvents: [null] }) }, 'settlement is null': (r) => { Object.assign(r, { tripSettlements: [null] }) },
    'event without a payload': (r) => { Object.assign(inbound(r)[0], { payload: null }) },
    'no settlement list': (r) => { Reflect.deleteProperty(r, 'tripSettlements') }, 'no event list': (r) => { Reflect.deleteProperty(r, 'integrationEvents') },
  }
  for (const [name, change] of Object.entries(broken)) {
    const copy = structuredClone(good)
    change(copy)
    assert.equal(isDemoRecords(copy), false, name)
  }
})

/** A digital and a cash trip, both settled. */
async function settledPair() {
  const app = setup()
  const ids = [await ride(app, 'demo-booking-10'), await ride(app, 'demo-booking-5', 'demo-driver-14', 'demo-vehicle-2')]
  for (const id of ids) { await app.wallet.simulatePayment(id); await app.wallet.settle(id) }
  return { app, ids }
}

/** Each case breaks one rule and keeps everything else consistent, so that no other check can refuse it. */
const SINGLE_FAULTS: Record<string, (r: DemoRecords) => unknown> = {
  'one settlement per trip: posted and paid twice, with its own ledger entry, balance and outbox event': (r) => {
    const entry = r.walletTransactions.find((e) => e.transaction_type === 'trip_credit')!
    r.tripSettlements.push({ ...r.tripSettlements[0] })
    r.integrationEvents.push({ ...outbound(r)[0], id: 'event-x', idempotency_key: 'x' })
    r.walletTransactions.push({ ...entry, id: 'ledger-x', balance_after_centavos: 297_600 })
    walletOf(r, 'demo-driver-2').earned_payout_centavos = 297_600
  },
  'one payment event per booking: a second one with its own key and reference': (r) => {
    const [event] = inbound(r)
    r.integrationEvents.push({ ...event, id: 'event-t10-x', idempotency_key: 't10-x', payload: { ...event.payload, payment_reference: 'OTHER' } })
  },
  'one payment reference per booking': (r) => { inbound(r)[1].payload.payment_reference = inbound(r)[0].payload.payment_reference },
  'one event per key and ID': (r) => {
    const [first, second] = inbound(r)
    second.idempotency_key = first.idempotency_key
    second.id = r.tripSettlements[1].payment_event_id = first.id
  },
  'a payment event has the status received': (r) => { Object.assign(inbound(r)[0], { status: 'queued' }) },
  'a payment event has a valid record time': (r) => { inbound(r)[0].created_at = 'yesterday' },
  'the record time is in UTC, as the app writes it': (r) => { inbound(r)[0].created_at = '2026-12-03T10:00:00+08:00' },
  'a settlement has a valid time': (r) => settledAt(r, 'tomorrow'),
  'the settlement time is in UTC, as the app writes it': (r) => settledAt(r, '2026-12-03T10:00:00+08:00'),
  'a payment event is not recorded before it happened': (r) => { inbound(r)[0].occurred_at = '2026-12-03T02:00:00.001Z' },
  'a settlement is not posted before its event was recorded': (r) => settledAt(r, '2026-12-03T01:59:59.999Z'),
}
for (const [name, change] of Object.entries(SINGLE_FAULTS)) {
  test(`saved records that break only this rule are damaged, and stay as they are until a reset: ${name}`, async () => {
    const { app, ids } = await settledPair()
    assert.ok(isDemoRecords(stored(app)))
    tamper(app, change)
    const text = app.saved.get(RECORDS_KEY)
    for (const call of [() => app.wallet.listCompletedTrips(), () => app.drivers.list(), () => app.wallet.simulatePayment(ids[0]), () => app.wallet.settle(ids[0])]) {
      await assert.rejects(call(), refuses('corrupt'))
    }
    assert.deepEqual([...app.saved], [[RECORDS_KEY, text]])
    await app.reset()
    assert.equal(app.saved.get('records.reset-1'), text)
  })
}

test('a trip without a ledger entry cannot be settled twice either', async () => {
  const app = setup()
  await app.wallet.setRate('city_ride', 10_000) // no platform fee, so a cash trip changes no balance
  const id = await ride(app, 'demo-booking-4')
  await app.wallet.simulatePayment(id)
  await app.wallet.settle(id)
  const records = stored(app)
  assert.ok(isDemoRecords(records))
  records.tripSettlements.push({ ...records.tripSettlements[0] })
  records.integrationEvents.push({ ...outbound(records)[0], id: 'event-x', idempotency_key: 'x' })
  assert.equal(isDemoRecords(records), false)
})

test('event IDs and idempotency keys are each unique', () => {
  const event = (id: string, idempotency_key: string) => ({ id, idempotency_key })
  assert.equal(eventsAreUnique([event('a', '1'), event('b', '2')]), true)
  assert.equal(eventsAreUnique([event('a', '1'), event('a', '2')]), false)
  assert.equal(eventsAreUnique([event('a', '1'), event('b', '1')]), false)
})

test('settlements cannot be reordered, removed or replaced', async () => {
  const { app } = await settledPair()
  const before = [...app.saved]
  // The reordered records are valid, so only the rule against altering them can refuse this.
  await assert.rejects(storeOf(app).update((r) => { r.tripSettlements.reverse(); assert.ok(isDemoRecords(r)) }), refuses('blocked'))
  assert.deepEqual([...app.saved], before)
  // The ledger and the outbox would give away the others, so the rule is asked directly.
  const records = stored(app)
  const altered: Record<string, (r: DemoRecords) => unknown> = {
    reordered: (r) => r.tripSettlements.reverse(), 'first removed': (r) => r.tripSettlements.shift(), 'last removed': (r) => r.tripSettlements.pop(),
    'all removed': (r) => { r.tripSettlements = [] }, replaced: (r) => { r.tripSettlements[0] = { ...r.tripSettlements[1] } },
    'one value changed': (r) => { r.tripSettlements[1].platform_fee_centavos += 1 }, 'a new one put first': (r) => r.tripSettlements.unshift({ ...r.tripSettlements[0], id: 'new' }),
  }
  const unnoticed = Object.entries(altered).filter(([, change]) => {
    const copy = structuredClone(records)
    change(copy)
    return permanent(copy, records) === permanent(records)
  })
  assert.deepEqual(unnoticed.map(([name]) => name), [])
  const added = structuredClone(records)
  added.tripSettlements.push({ ...added.tripSettlements[0], id: 'new' })
  assert.equal(permanent(added, records), permanent(records)) // adding is what settling does
})

test('a trip keeps its ID and its vehicle, and a closed trip its status, whatever code changes the records', async () => {
  const app = setup()
  const completed = await ride(app, 'demo-booking-10') // without a payment event, so no settlement check is involved
  await app.dispatch.close('demo-trip-1', 'cancelled', 'Sample')
  const noShow = await app.dispatch.assign('demo-booking-4', 'demo-driver-2', 'demo-vehicle-1')
  await app.dispatch.close(noShow, 'no_show', 'Sample')
  const trip = (r: DemoRecords, id: string) => r.trips.find((candidate) => candidate.id === id)!
  const rename = (id: string) => (r: DemoRecords) => {
    trip(r, id).id = 'renamed'
    for (const event of r.tripEvents) if (event.trip_id === id) event.trip_id = 'renamed'
  }
  const closedAs = { [completed]: 'completed', 'demo-past-trip-1': 'completed', 'demo-trip-1': 'cancelled', [noShow]: 'no_show' }
  const altered: [string, (r: DemoRecords) => unknown][] = [
    ...[completed, 'demo-trip-1', 'demo-trip-3'].map((id): [string, (r: DemoRecords) => unknown] => [`ID of ${id}`, rename(id)]),
    ...[completed, 'demo-trip-1', 'demo-trip-3'].map((id): [string, (r: DemoRecords) => unknown] => [`vehicle of ${id}`, (r) => { trip(r, id).vehicle_id = 'demo-vehicle-2' }]),
    ...Object.entries(closedAs).flatMap(([id, from]) => (['assigned', 'driver_en_route', 'arrived', 'passenger_onboard', 'in_progress', 'completed', 'cancelled', 'no_show'] as const)
      .filter((to) => to !== from).map((to): [string, (r: DemoRecords) => unknown] => [`${id} from ${from} to ${to}`, (r) => { trip(r, id).status = to }])),
  ]
  const before = [...app.saved]
  const saved: string[] = []
  for (const [name, change] of altered) {
    // The changed records are valid in themselves: only the rule against altering them can refuse this.
    await storeOf(app).update((r) => { change(r); assert.ok(isDemoRecords(r), name) }).then(() => saved.push(name), (error: unknown) => assert.ok(refuses('blocked')(error), `${name}: ${error}`))
    app.saved.set(...before[0] as [string, string])
  }
  assert.deepEqual(saved, [])

  // An open trip still goes through every status to its end, and a repeated call on a closed one changes nothing.
  await ride(app, 'demo-booking-5', 'demo-driver-14', 'demo-vehicle-2')
  await app.dispatch.complete('demo-trip-3', 99_999)
  const after = [...app.saved]
  await app.dispatch.complete(completed, 99_999)
  await app.dispatch.close('demo-trip-1', 'cancelled', 'Sample')
  assert.deepEqual([...app.saved], after)
})

// ---- The order of payment, record and settlement ----

/** A completed trip in an app whose clock can be set. */
async function clocked() {
  const backing = memory()
  const clock = { now: NOW }
  const app = { ...backing, ...createRecords(createRecordsStore(backing.documents, backing.store, () => clock.now), () => 'administrator', () => clock.now) }
  return { app, clock, id: await ride(app, 'demo-booking-10') }
}
const shifted = (ms: number) => new Date(NOW.getTime() + ms)

test('a trip is not settled before its payment event was recorded, also when the clock goes back, and works once it is right', async () => {
  const { app, clock, id } = await clocked()
  await app.wallet.simulatePayment(id)
  const before = [...app.saved]
  // All but the last are after the payment itself (01:00), so the record time decides.
  for (const ms of [-1, -60_000, -86_400_000]) {
    clock.now = shifted(ms)
    await assert.rejects(app.wallet.settle(id), (error: unknown) => refuses('blocked')(error) && /clock/.test((error as Error).message), String(ms))
    assert.deepEqual([...app.saved], before)
    const records = stored(app)
    assert.throws(() => postSettlement(records, id, clock.now), /clock/)
    assert.deepEqual(records, stored(app)) // refused before anything was changed
  }
  clock.now = NOW
  assert.deepEqual(await app.wallet.settle(id), { posted: true, state: 'settled' }) // the same moment is allowed
  assert.deepEqual([stored(app).tripSettlements[0].settled_at, inbound(stored(app))[0].created_at], [NOW.toISOString(), NOW.toISOString()])
  // Once settled, a clock that goes back changes nothing.
  clock.now = shifted(-86_400_000)
  assert.deepEqual(await app.wallet.settle(id), { posted: false, state: 'settled' })
})

test('a payment event is not recorded before it happened; the same moment is allowed', async () => {
  const { app, id } = await clocked()
  const sent = simulatedPaymentEvent(id, stored(app))
  const at = (occurred: Date) => { const records = stored(app); return [receivePaymentEvent(records, { ...sent, occurred_at: occurred.toISOString() }, NOW), isDemoRecords(records)] }
  assert.throws(() => at(shifted(1)), (error: unknown) => refuses('invalid')(error) && /in the future/.test((error as Error).message))
  assert.deepEqual([at(NOW), at(shifted(-1))], [[true, true], [true, true]])
})

const BOOKINGS = { digital: 'demo-booking-10', cash: 'demo-booking-5' } as const
const PAYMENT_TYPES = { digital: 'payment.confirmed', cash: 'payment.cash_collected' } as const
/**
 * Valid records with a digital and a cash trip of two drivers, both paid, settled and partly reversed, with a later time at
 * every step. Both payment events are recorded first, and the trips are settled in the other order, which is allowed.
 */
async function history() {
  const backing = memory()
  let minute = 0
  const clock = () => new Date(NOW.getTime() + (minute += 1) * 60_000)
  const app = { ...backing, ...createRecords(createRecordsStore(backing.documents, backing.store, clock), () => 'administrator', clock) }
  const trips = { digital: await ride(app, BOOKINGS.digital), cash: await ride(app, BOOKINGS.cash, 'demo-driver-14', 'demo-vehicle-2') }
  for (const id of [trips.digital, trips.cash]) await app.wallet.simulatePayment(id)
  for (const id of [trips.cash, trips.digital]) assert.equal((await app.wallet.settle(id)).posted, true)
  const settled = stored(app)
  for (const id of [trips.digital, trips.cash]) await app.wallet.reverseSettlement(reversal(id))
  const valid = stored(app)
  const of = (kind: keyof typeof trips) => valid.tripSettlements.find((settlement) => settlement.trip_id === trips[kind])!
  return { app, clock, settled, valid, of }
}
/** Everything but the settlements agrees, so only their check can refuse. */
const othersAgree = (r: DemoRecords) => ledgerAgrees(r.driverWallets, r.walletTransactions) && topUpsAgree(r) && correctionsAgree(r) && reversalsAgree(r)

test('a settlement event is queued after the payment event of its own kind, and settled and reversed histories read back', async () => {
  const { app, settled, valid, of } = await history()
  for (const kind of ['digital', 'cash'] as const) {
    const { payment_event_id, outbox_event_id, booking_id } = of(kind)
    const payment = inbound(valid).find((event) => event.id === payment_event_id)!
    assert.deepEqual([booking_id, payment.event_type, payment.payload.external_booking_id], [BOOKINGS[kind], PAYMENT_TYPES[kind], `DEMO-T10-${BOOKINGS[kind]}`])
    const places = [payment_event_id, outbox_event_id].map((id) => at(valid.integrationEvents, id))
    assert.ok(places[0] >= 0 && places[0] < places[1], String(places))
    const queued = outbound(valid).find((event) => event.id === outbox_event_id)!
    assert.deepEqual([queued.event_type, queued.status, queued.attempts, queued.simulated], ['trip.settlement.posted', 'queued', 0, true])
  }
  assert.deepEqual([valid.settlementReversals.length, isDemoRecords(settled), isDemoRecords(valid)], [2, true, true])
  assert.equal((await app.wallet.getOverview()).ledger.length, valid.walletTransactions.length)
  // Only before or after counts. A payment event recorded for a later settlement may stand anywhere before it.
  const near = structuredClone(valid)
  move(near.integrationEvents, of('digital').payment_event_id, (rest) => at(rest, of('digital').outbox_event_id))
  assert.equal(isDemoRecords(near), true)
})

test('a settlement event that stands before its payment event is damaged, also when every other record and every time agrees', async () => {
  const { app, clock, valid, of } = await history()
  for (const kind of ['digital', 'cash'] as const) {
    const { payment_event_id: payment, outbox_event_id: posted } = of(kind)
    const early: Record<string, (r: DemoRecords) => void> = {
      'directly before the payment event': (r) => move(r.integrationEvents, posted, (rest) => at(rest, payment)),
      'at the very start': (r) => move(r.integrationEvents, posted, () => 0),
      'the payment event moved directly after it': (r) => move(r.integrationEvents, payment, (rest) => at(rest, posted) + 1),
      'the payment event moved to the end': (r) => move(r.integrationEvents, payment, (rest) => rest.length),
    }
    for (const [name, change] of Object.entries(early)) {
      const records = structuredClone(valid)
      change(records)
      const label = `${kind}: ${name}`
      assert.deepEqual([othersAgree(records), settlementsAgree(records)], [true, false], label)
      await staysDamaged(records, label)
      const saved = app.saved.get(RECORDS_KEY)
      await assert.rejects(createRecordsStore(app.documents, app.store, clock).update(change), refuses('blocked'), label)
      assert.equal(app.saved.get(RECORDS_KEY), saved, label)
    }
  }
})

test('a change that adds a payment event and the settlement event, but the wrong way round, is not saved', async () => {
  for (const booking of Object.values(BOOKINGS)) {
    for (const reversed of [false, true]) {
      const app = setup()
      const id = await ride(app, booking)
      const text = app.saved.get(RECORDS_KEY)
      const all = (swap: boolean) => (records: DemoRecords) => {
        const before = structuredClone(records)
        receivePaymentEvent(records, simulatedPaymentEvent(id, records), NOW)
        assert.equal(postSettlement(records, id, NOW).posted, true)
        if (reversed) postReversal(records, reversal(id), NOW)
        if (swap) move(records.integrationEvents, records.tripSettlements[0].outbox_event_id, () => 0)
        assert.ok(othersAgree(records))
        assert.equal(permanent(records, before), permanent(before)) // only added events, so this has nothing to say
      }
      await assert.rejects(storeOf(app).update(all(true)), refuses('blocked'), booking)
      assert.equal(app.saved.get(RECORDS_KEY), text)
      await storeOf(app).update(all(false))
      assert.deepEqual([stored(app).tripSettlements.length, stored(app).integrationEvents.length], [1, reversed ? 3 : 2])
    }
  }
})

test('the payment event of a settlement is there once, is of its own booking and has the type of its payment method', async () => {
  const { settled: valid, of } = await history()
  for (const kind of ['digital', 'cash'] as const) {
    const { payment_event_id: own, outbox_event_id: posted } = of(kind)
    const { payment_event_id: other } = of(kind === 'digital' ? 'cash' : 'digital')
    const settlement = (r: DemoRecords) => r.tripSettlements.find((candidate) => candidate.outbox_event_id === posted)!
    const payment = (r: DemoRecords, id = own) => inbound(r).find((event) => event.id === id)!
    const remove = (r: DemoRecords, id: string) => { r.integrationEvents.splice(at(r.integrationEvents, id), 1) }
    const again = (r: DemoRecords) => ({ ...structuredClone(payment(r)), id: 'event-t10-x', idempotency_key: 't10-x' })
    const broken: Record<string, (r: DemoRecords) => unknown> = {
      'the event of another booking': (r) => { settlement(r).payment_event_id = other },
      'the event of another booking, also followed by the settlement event': (r) => {
        const { correlation_id, external_reference } = payment(r, other)
        settlement(r).payment_event_id = other
        const queued = outbound(r).find((event) => event.id === posted)!
        Object.assign(queued, { correlation_id, external_reference })
        queued.payload.external_booking_id = external_reference
      },
      'an event that does not exist': (r) => { settlement(r).payment_event_id = 'event-x' },
      'the settlement event itself': (r) => { settlement(r).payment_event_id = posted },
      'no event': (r) => { settlement(r).payment_event_id = null as never },
      'payment event missing': (r) => remove(r, own),
      'payment event twice, same ID': (r) => r.integrationEvents.push(structuredClone(payment(r))),
      'payment event twice, other ID': (r) => r.integrationEvents.push(again(r)),
      'payment event twice, other ID and reference': (r) => { const copy = again(r); copy.payload.payment_reference = 'OTHER'; r.integrationEvents.push(copy) },
      'payment event twice, the copy first and the original last': (r) => { r.integrationEvents.unshift(structuredClone(payment(r))); r.integrationEvents.push(...r.integrationEvents.splice(r.integrationEvents.findLastIndex((event) => event.id === own), 1)) },
      'payment event made one of the other booking': (r) => {
        payment(r).external_reference = payment(r).payload.external_booking_id = payment(r, other).external_reference
      },
      'type of the other payment method': (r) => {
        const type = PAYMENT_TYPES[kind === 'digital' ? 'cash' : 'digital']
        Object.assign(payment(r), { event_type: type, provisional: type === 'payment.cash_collected' })
      },
    }
    for (const [name, change] of Object.entries(broken)) {
      const records = structuredClone(valid)
      change(records)
      assert.deepEqual([othersAgree(records), settlementsAgree(records)], [true, false], `${kind}: ${name}`)
      await staysDamaged(records, `${kind}: ${name}`)
    }
  }
})

// ---- What the screens receive ----

test('earnings come from settlements only, and cash kept by the driver is in no balance', async () => {
  const app = setup()
  const earned = async () => (await app.wallet.getOverview()).wallets.map((w) => [w.driver_id, w.settled_trips, w.digital_share_centavos, w.cash_share_centavos] as const)
  const own = async () => (await earned()).find(([driver]) => driver === 'demo-driver-2')!.slice(1)
  assert.ok((await earned()).every(([, ...figures]) => figures.every((figure) => figure === 0)))
  const digital = await ride(app, 'demo-booking-10')
  await app.wallet.simulatePayment(digital)
  assert.deepEqual(await own(), [0, 0, 0]) // an event is not an earning
  await app.wallet.settle(digital)
  const cash = await ride(app, 'demo-booking-5')
  await app.wallet.simulatePayment(cash)
  await app.wallet.settle(cash)
  assert.deepEqual(await own(), [2, 23_800, 15_300])
  assert.deepEqual(balances(app, 'demo-driver-2'), [273_800, 77_300])
  const { ledger } = await app.wallet.getOverview()
  assert.deepEqual([ledger.length, ledger.filter((entry) => entry.trip_id !== null).length], [48, 2])
})

test('the state is worked out from the records and never stored', async () => {
  const app = setup()
  const id = await ride(app, 'demo-booking-10')
  await app.wallet.simulatePayment(id)
  assert.doesNotMatch(app.saved.get(RECORDS_KEY)!, /ready_to_settle|awaiting_payment|insufficient_prepaid_load|not_settleable/)
  const records = stored(app)
  assert.equal(settlementStatus(records.trips.find((trip) => trip.id === id)!, records).state, 'ready_to_settle')
})

test('nothing settles on a timer, at start-up or from another module, and nothing can send the outbox', () => {
  const read = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
  for (const file of ['app/backend/mock/settlement.ts', 'app/backend/mock/walletRepository.ts', 'app/backend/mock/storage.ts', 'features/wallet/SettlementMonitorPage.tsx']) {
    assert.doesNotMatch(read(file), /setTimeout|setInterval|fetch\(|XMLHttpRequest|WebSocket|sendBeacon|supabase|complete_trip_and_settle/i, file)
  }
  for (const file of ['dispatchRepository', 'repositories', 'mockBackend', 'seed']) assert.doesNotMatch(read(`app/backend/mock/${file}.ts`), /postSettlement|receivePaymentEvent/, file)
})
