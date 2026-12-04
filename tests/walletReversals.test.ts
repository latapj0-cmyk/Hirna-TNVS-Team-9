// Simulated reversals of settlements: what can be reversed, the split of partial amounts, balances below zero, issue
// references shared with corrections, repeats, failures, the queued Team 5 event and what can never be altered. Upgrades are
// in walletMigration.test.ts, and two real tabs in tests/browser/tabs.mjs.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { correctionsAgree, postCorrection } from '../src/app/backend/mock/corrections.ts'
import { createRecords } from '../src/app/backend/mock/repositories.ts'
import { postReversal, reversalsAgree } from '../src/app/backend/mock/reversals.ts'
import type { DemoRecords } from '../src/app/backend/mock/seed.ts'
import { isReversalEvent, postSettlement, settlementsAgree, verifiedSettlement } from '../src/app/backend/mock/settlement.ts'
import { createRecordsStore, isDemoRecords, permanent, RECORDS_KEY, SCHEMA_VERSION } from '../src/app/backend/mock/storage.ts'
import { postTopUp, topUpsAgree } from '../src/app/backend/mock/topUps.ts'
import {
  isIssueUsed, isPayoutBlocked, LEDGER_TYPES, ledgerAgrees, parsePesos, reversalRefusal, reversalState, reversedShare, splitFare, splitReversal, typedPesos,
} from '../src/features/wallet/rules.ts'
import type { DriverWallet, ReversalRequest, WalletTransaction } from '../src/features/wallet/types.ts'
import { newRequestId, RecordsError } from '../src/lib/records.ts'
import { at, correction, memory, move, moveEntry, NOW, refuses, replay, reversal, setup, staysDamaged, topUp } from './support/records.ts'

type App = ReturnType<typeof setup>
const DRIVER = 'demo-driver-2' // ₱2,500.00 earned and ₱800.00 load before the trips
const stored = (app: Pick<App, 'saved'>) => (JSON.parse(app.saved.get(RECORDS_KEY)!) as { data: DemoRecords }).data
const walletOf = (records: DemoRecords, driver = DRIVER) => records.driverWallets.find((wallet) => wallet.driver_id === driver)!
/** [earned payout, prepaid load] */
const balances = (records: DemoRecords, driver = DRIVER) => [walletOf(records, driver).earned_payout_centavos, walletOf(records, driver).prepaid_load_centavos]
const events = (records: DemoRecords) => records.integrationEvents.filter(isReversalEvent)

async function ride(app: Pick<App, 'dispatch' | 'wallet'>, booking: string, driver = DRIVER, vehicle = 'demo-vehicle-1') {
  const id = await app.dispatch.assign(booking, driver, vehicle)
  for (const status of ['driver_en_route', 'arrived', 'passenger_onboard', 'in_progress'] as const) await app.dispatch.advance(id, status)
  await app.dispatch.complete(id, 99_999)
  return id
}
async function settle(app: Pick<App, 'dispatch' | 'wallet'>, booking: string, driver = DRIVER) {
  const id = await ride(app, booking, driver)
  await app.wallet.simulatePayment(id)
  assert.equal((await app.wallet.settle(id)).posted, true)
  return id
}
/** A new app with a settled digital trip of ₱280.00 (share ₱238.00, fee ₱42.00) and a settled cash trip of ₱180.00 (₱153.00 and ₱27.00), both of one driver. */
async function settled() {
  const app = setup()
  const digital = await settle(app, 'demo-booking-10')
  const cash = await settle(app, 'demo-booking-5')
  assert.deepEqual(balances(stored(app)), [273_800, 77_300])
  return { ...app, digital, cash }
}
/** What a screen that is up to date sends along. */
const seen = (app: Pick<App, 'saved'>, driver = DRIVER) => {
  const records = stored(app)
  return {
    seen_reversals: records.settlementReversals.filter((row) => row.driver_id === driver).length,
    seen_corrections: records.walletCorrections.filter((row) => row.driver_id === driver).length,
  }
}
let references = 0
/** A request with a reference of its own, from a screen that is up to date. */
const next = (app: App, trip: string, amount: number, change: Partial<ReversalRequest> = {}) =>
  reversal(trip, { gross_reversed_centavos: amount, issue_reference: `N-${references += 1}`, ...seen(app), ...change })
/** Refused, and the saved text is exactly as before. */
async function refused(app: App, request: ReversalRequest, code: RecordsError['code'], field?: string) {
  const text = app.saved.get(RECORDS_KEY)
  await assert.rejects(app.wallet.reverseSettlement(request), refuses(code, field), JSON.stringify(request))
  assert.equal(app.saved.get(RECORDS_KEY), text)
}

// ---- Rounding ----

/** The definition of rounding to the nearest centavo with halves up, instead of a formula that gives it. */
const isNearest = (gross: number, share: number, reversed: number, result: number) => {
  const [g, s, c, r] = [gross, share, reversed, result].map(BigInt)
  return (2n * r - 1n) * g <= 2n * c * s && 2n * c * s < (2n * r + 1n) * g
}

test('the share of what was reversed is the nearest centavo with halves up, rises by 0 or 1 per centavo, and ends at the whole share', () => {
  for (let gross = 1; gross <= 80; gross += 1) {
    for (let share = 0; share <= gross; share += 1) {
      let before = 0
      for (let reversed = 0; reversed <= gross; reversed += 1) {
        const result = reversedShare(gross, share, reversed)
        assert.ok(isNearest(gross, share, reversed, result) && (result === before || result === before + 1), `${gross} ${share} ${reversed}`)
        before = result
      }
      assert.equal(before, share)
    }
  }
})

test('exact halves: ₱0.40 with a share of ₱0.34 in four equal parts gives 9, 8, 9 and 8 centavos', () => {
  const settlement = { gross_fare_centavos: 40, driver_net_share_centavos: 34, payment_method: 'gcash' } as const
  // 10 of 40 is 8.5, 20 is 17, 30 is 25.5 and 40 is 34. Rounding each part by itself would give 9 four times, which is 36.
  assert.deepEqual([0, 10, 20, 30].map((before) => splitReversal(settlement, before, 10)).map(({ share, fee }) => [share, fee]), [[9, 1], [8, 2], [9, 1], [8, 2]])
  assert.deepEqual([10, 20, 30, 40].map((reversed) => reversedShare(40, 34, reversed)), [9, 17, 26, 34])
})

test('the posted amounts are the basis, not the rate: with a share of ₱0.07 on ₱0.08, half of it is ₱0.04', () => {
  assert.deepEqual(splitFare(8, 8500), { share: 7, fee: 1 })
  assert.equal(reversedShare(8, 7, 4), 4) // 3.5 rounds up; 85% of 4 would be 3
  assert.equal(splitFare(4, 8500).share, 3)
})

test('the largest fare is split exactly, where plain numbers are a centavo off', () => {
  const gross = 999_999_999_999
  const { share } = splitFare(gross, 8500)
  const reversed = 666_990_305_676
  assert.equal(reversedShare(gross, share, reversed), 566_941_759_824)
  assert.equal(Math.floor((2 * reversed * share + gross) / (2 * gross)), 566_941_759_825)
  for (const amount of [1, 333_333_333_333, 500_000_000_000, gross - 1, gross]) assert.ok(isNearest(gross, share, amount, reversedShare(gross, share, amount)), String(amount))
  assert.deepEqual([reversedShare(gross, share, 0), reversedShare(gross, share, gross), reversedShare(gross, gross, reversed), reversedShare(gross, 0, reversed)], [0, share, reversed, 0])
})

test('amounts outside the settlement, or that are not whole centavos, are never split', () => {
  for (const [gross, share, reversed] of [[0, 0, 0], [100, 101, 1], [100, -1, 1], [100, 85, 101], [100, 85, -1], [100, 85, 1.5], [1.5, 1, 1], [Number.NaN, 1, 1], [2 ** 53, 1, 1], [100, 85, Infinity]]) {
    assert.throws(() => reversedShare(gross, share, reversed), RangeError, `${gross} ${share} ${reversed}`)
  }
})

test('random splits into parts, one centavo at a time included, always add up to the settlement', () => {
  let state = 7
  const random = (most: number) => { state = (state * 48_271) % 2_147_483_647; return 1 + (state % most) }
  for (let round = 0; round < 400; round += 1) {
    const gross = random(60_000)
    const share = random(gross)
    const settlement = { gross_fare_centavos: gross, driver_net_share_centavos: share, payment_method: round % 2 ? 'cash' : 'maya' } as const
    let [reversed, shares, fees] = [0, 0, 0]
    while (reversed < gross) {
      const amount = round < 5 ? 1 : random(gross - reversed)
      const part = splitReversal(settlement, reversed, amount)
      assert.ok(part.share >= 0 && part.fee >= 0 && part.share + part.fee === amount)
      assert.equal(part.change_centavos, round % 2 ? part.fee : part.share)
      reversed += amount
      shares += part.share
      fees += part.fee
      assert.ok(isNearest(gross, share, reversed, shares))
    }
    assert.deepEqual([shares, fees], [share, gross - share])
  }
})

test('the limit is what is left, and the remaining amount can be typed back exactly', () => {
  assert.deepEqual([reversalRefusal(28_000, 0, 28_000), reversalRefusal(28_000, 10_000, 18_000)], [null, null])
  assert.match(reversalRefusal(28_000, 0, 28_001)!, /At most ₱280\.00 more/)
  assert.match(reversalRefusal(28_000, 10_000, 18_001)!, /At most ₱180\.00 more/)
  assert.match(reversalRefusal(28_000, 28_000, 1)!, /fully reversed/)
  for (const centavos of [1, 9, 10, 99, 100, 14_667, 999_999_999_999]) assert.equal(parsePesos(typedPesos(centavos)), centavos)
  assert.deepEqual([reversalState(28_000, 0), reversalState(28_000, 1)?.label, reversalState(28_000, 27_999)?.label, reversalState(28_000, 28_000)?.label], [null, 'Partly reversed', 'Partly reversed', 'Fully reversed'])
})

// ---- Digital and cash ----

test('a digital trip in three parts: the share leaves the earned payout, the fee is only reported, and the load stays', async () => {
  const app = await settled()
  // [reversed, share, fee, earned payout after]
  const steps = [[10_000, 8_500, 1_500, 265_300], [3_333, 2_833, 500, 262_467], [14_667, 12_467, 2_200, 250_000]]
  for (const [index, [amount, share, fee, earned]] of steps.entries()) {
    assert.equal((await app.wallet.reverseSettlement(next(app, app.digital, amount))).posted, true)
    const records = stored(app)
    assert.deepEqual(balances(records), [earned, 77_300])
    const { payload } = events(records)[index]
    assert.deepEqual([payload.gross_reversed_centavos, payload.driver_share_reversed_centavos, payload.platform_fee_reversed_centavos], [amount, share, fee])
    assert.deepEqual([payload.driver_share_effect, payload.wallet_kind, payload.wallet_direction, payload.wallet_change_centavos, payload.fully_reversed], ['debited', 'earned_payout', 'debit', share, index === 2])
    const entry = records.walletTransactions.at(-1)!
    assert.deepEqual([entry.transaction_type, entry.wallet_kind, entry.direction, entry.amount_centavos, entry.balance_after_centavos, entry.trip_id],
      ['settlement_reversal_debit', 'earned_payout', 'debit', share, earned, app.digital])
  }
  assert.deepEqual(events(stored(app)).map(({ payload: p }) => [p.cumulative_gross_reversed_centavos, p.cumulative_driver_share_reversed_centavos, p.cumulative_platform_fee_reversed_centavos]),
    [[10_000, 8_500, 1_500], [13_333, 11_333, 2_000], [28_000, 23_800, 4_200]])
  // Nothing more, and nothing again: the trip stays settled.
  await refused(app, next(app, app.digital, 1), 'blocked', 'amount')
  assert.deepEqual(await app.wallet.settle(app.digital), { posted: false, state: 'settled' })
  assert.deepEqual(await app.wallet.simulatePayment(app.digital), { recorded: false, state: 'settled' })
  assert.deepEqual(balances(stored(app)), [250_000, 77_300])
})

test('a cash trip in three parts: the commission goes back to the load, the share is only reported, and the earned payout stays', async () => {
  const app = await settled()
  const steps = [[5_000, 4_250, 750, 78_050], [5_001, 4_251, 750, 78_800], [7_999, 6_799, 1_200, 80_000]]
  const debit = stored(app).walletTransactions.find((entry) => entry.transaction_type === 'cash_commission_debit')!
  for (const [index, [amount, share, fee, load]] of steps.entries()) {
    assert.equal((await app.wallet.reverseSettlement(next(app, app.cash, amount))).posted, true)
    const records = stored(app)
    assert.deepEqual(balances(records), [273_800, load])
    const { payload } = events(records)[index]
    assert.deepEqual([payload.gross_reversed_centavos, payload.driver_share_reversed_centavos, payload.platform_fee_reversed_centavos], [amount, share, fee])
    assert.deepEqual([payload.driver_share_effect, payload.wallet_kind, payload.wallet_direction, payload.wallet_change_centavos, payload.fully_reversed], ['informational', 'prepaid_load', 'credit', fee, index === 2])
    const entry = records.walletTransactions.at(-1)!
    assert.deepEqual([entry.transaction_type, entry.wallet_kind, entry.direction, entry.amount_centavos, entry.balance_after_centavos], ['commission_restoration_credit', 'prepaid_load', 'credit', fee, load])
    // Every restoration names the debit it makes up for.
    assert.deepEqual([records.settlementReversals[index].original_wallet_transaction_id, payload.original_wallet_transaction_id], [debit.id, debit.id])
  }
  await refused(app, next(app, app.cash, 1), 'blocked', 'amount')
  assert.deepEqual(balances(stored(app)), [273_800, 80_000])
})

test('one centavo of a cash trip changes no balance and writes no entry, but is recorded; the rest then restores the whole commission', async () => {
  const app = await settled()
  const before = stored(app)
  await app.wallet.reverseSettlement(next(app, app.cash, 1))
  const records = stored(app)
  assert.deepEqual([records.walletTransactions, records.driverWallets], [before.walletTransactions, before.driverWallets])
  const [row] = records.settlementReversals
  const [{ payload }] = events(records)
  assert.deepEqual([row.gross_reversed_centavos, row.driver_share_centavos, row.platform_fee_centavos, row.wallet_transaction_id], [1, 1, 0, null])
  assert.deepEqual([payload.wallet_change_centavos, payload.wallet_transaction_id, payload.fully_reversed], [0, null, false])
  const view = (await app.wallet.listCompletedTrips()).find((trip) => trip.trip_id === app.cash)!
  assert.equal(view.reversals[0].balance_after_centavos, null)
  await app.wallet.reverseSettlement(next(app, app.cash, 17_999))
  assert.deepEqual([balances(stored(app)), stored(app).settlementReversals[1].platform_fee_centavos], [[273_800, 80_000], 2_700])
})

test('a centavo at a time: after 20 reversals the share and fee are those of one reversal of ₱0.20', async () => {
  const app = await settled()
  for (let n = 0; n < 20; n += 1) await app.wallet.reverseSettlement(next(app, app.digital, 1))
  assert.deepEqual(balances(stored(app)), [273_800 - 17, 77_300]) // 85% of 20
  assert.equal(stored(app).settlementReversals.reduce((sum, row) => sum + row.platform_fee_centavos, 0), 3)
  await app.wallet.reverseSettlement(next(app, app.digital, 27_980))
  assert.deepEqual(balances(stored(app)), [250_000, 77_300])
})

test('a settlement that changed no balance can be reversed, without an entry', async () => {
  const app = setup()
  await app.wallet.listRates()
  await app.wallet.setRate(stored(app).bookings.find((booking) => booking.id === 'demo-booking-5')!.service_type, 10_000)
  const trip = await settle(app, 'demo-booking-5') // the driver keeps everything, so there is no commission
  const [posted] = stored(app).tripSettlements
  assert.deepEqual([posted.platform_fee_centavos, posted.wallet_transaction_id], [0, null])
  const before = stored(app)
  await app.wallet.reverseSettlement(next(app, trip, posted.gross_fare_centavos))
  const records = stored(app)
  assert.deepEqual([records.walletTransactions, records.driverWallets], [before.walletTransactions, before.driverWallets])
  assert.deepEqual([records.settlementReversals[0].original_wallet_transaction_id, records.settlementReversals[0].driver_share_centavos], [null, posted.gross_fare_centavos])
})

test('a rate that is changed after the settlement plays no part: the posted fare, share and fee are reversed, in part and then in full', async () => {
  for (const [booking, fare, steps, start, end] of [
    ['demo-booking-10', [28_000, 23_800, 4_200], [[10_000, 8_500, 1_500], [18_000, 15_300, 2_700]], [273_800, 80_000], [250_000, 80_000]],
    ['demo-booking-5', [18_000, 15_300, 2_700], [[5_001, 4_251, 750], [12_999, 11_049, 1_950]], [250_000, 77_300], [250_000, 80_000]],
  ] as const) {
    const app = setup()
    const trip = await settle(app, booking)
    const [posted] = stored(app).tripSettlements
    assert.deepEqual([posted.driver_share_bps, posted.gross_fare_centavos, posted.driver_net_share_centavos, posted.platform_fee_centavos], [8_500, ...fare])
    assert.deepEqual(balances(stored(app)), start)
    for (const [index, [amount, share, fee]] of steps.entries()) {
      // Another rate before each reversal: 50%, then 99%.
      const rate = [5_000, 9_900][index]
      await app.wallet.setRate(posted.service_type, rate)
      assert.equal(stored(app).fareSplitRules.find((rule) => rule.service_type === posted.service_type && rule.is_active)!.driver_share_bps, rate)
      assert.notEqual(splitFare(amount, rate).share, share) // what the new rate would give
      await app.wallet.reverseSettlement(next(app, trip, amount))
      const row = stored(app).settlementReversals[index]
      assert.deepEqual([row.gross_reversed_centavos, row.driver_share_centavos, row.platform_fee_centavos], [amount, share, fee])
      const { payload } = events(stored(app))[index]
      assert.deepEqual([payload.original_gross_fare_centavos, payload.original_driver_net_share_centavos, payload.original_platform_fee_centavos], fare)
    }
    const records = stored(app)
    const { payload } = events(records)[1]
    assert.deepEqual([payload.cumulative_gross_reversed_centavos, payload.cumulative_driver_share_reversed_centavos, payload.cumulative_platform_fee_reversed_centavos, payload.fully_reversed], [...fare, true])
    assert.deepEqual([balances(records), records.tripSettlements], [end, [posted]])
  }
})

// ---- One reversal ----

test('a reversal adds one record, one entry, one queued event and the change of one balance, together, and touches nothing else', async () => {
  const app = await settled()
  await app.wallet.reverseSettlement(next(app, app.digital, 10_000))
  const before = stored(app)
  const [original] = before.tripSettlements
  const request = next(app, app.digital, 3_333, { issue_reference: '  Case   7 ', reason: '  Wrong route ' })
  const id = `settlement-reversal-${app.digital}-2`
  assert.deepEqual(await app.wallet.reverseSettlement(request), { posted: true, reversal_id: id })

  const after = stored(app)
  const at = NOW.toISOString()
  assert.deepEqual(after.settlementReversals[1], {
    id, request_id: request.request_id, sequence: 2, settlement_id: `settlement-${app.digital}`, trip_id: app.digital, booking_id: 'demo-booking-10', driver_id: DRIVER,
    payment_event_id: original.payment_event_id, settlement_event_id: original.outbox_event_id, original_wallet_transaction_id: original.wallet_transaction_id,
    prior_reversal_ids: [`settlement-reversal-${app.digital}-1`], payment_method: 'gcash', currency: 'PHP', gross_reversed_centavos: 3_333, driver_share_centavos: 2_833,
    platform_fee_centavos: 500, wallet_transaction_id: `ledger-${id}`, outbox_event_id: `event-trip-${id}`, issue_reference: 'Case 7', reason: 'Wrong route',
    recorded_by: 'administrator', created_at: at, simulated: true,
  })
  assert.deepEqual(after.walletTransactions.at(-1), {
    id: `ledger-${id}`, driver_id: DRIVER, wallet_kind: 'earned_payout', transaction_type: 'settlement_reversal_debit', direction: 'debit', amount_centavos: 2_833, trip_id: app.digital,
    description: 'Simulated reversal, digital trip: driver share taken back. No money moved.', created_at: at, balance_after_centavos: 262_467,
  })
  assert.deepEqual(after.integrationEvents.at(-1), {
    id: `event-trip-${id}`, direction: 'outbound', source_team: 'team9', target_team: 'team5', event_type: 'trip.settlement.reversed', schema_version: '1.0',
    correlation_id: 'demo-correlation-demo-booking-10', idempotency_key: `trip-${id}`, external_reference: 'DEMO-T10-demo-booking-10', occurred_at: at,
    payload: {
      reversal_id: id, sequence: 2, settlement_id: `settlement-${app.digital}`, settlement_event_id: original.outbox_event_id, trip_id: app.digital, booking_id: 'demo-booking-10',
      external_booking_id: 'DEMO-T10-demo-booking-10', driver_id: DRIVER, payment_method: 'gcash', currency: 'PHP',
      original_gross_fare_centavos: 28_000, original_driver_net_share_centavos: 23_800, original_platform_fee_centavos: 4_200,
      gross_reversed_centavos: 3_333, driver_share_reversed_centavos: 2_833, platform_fee_reversed_centavos: 500,
      cumulative_gross_reversed_centavos: 13_333, cumulative_driver_share_reversed_centavos: 11_333, cumulative_platform_fee_reversed_centavos: 2_000,
      fully_reversed: false, driver_share_effect: 'debited', wallet_kind: 'earned_payout', wallet_direction: 'debit', wallet_change_centavos: 2_833,
      original_wallet_transaction_id: original.wallet_transaction_id, wallet_transaction_id: `ledger-${id}`, reversed_at: at, simulated: true,
    },
    simulated: true, provisional: true, status: 'queued', attempts: 0, created_at: at,
  })
  // Undo those and the records are the old ones: settlement, trip, booking, payment event and every other balance are untouched.
  const rest = structuredClone(after)
  rest.settlementReversals.pop()
  rest.walletTransactions.pop()
  rest.integrationEvents.pop()
  Object.assign(walletOf(rest), walletOf(before))
  assert.deepEqual(rest, before)
})

test('no typed text and no request ID reaches the Team 5 event, and nothing is told to Team 10', async () => {
  const app = await settled()
  const request = next(app, app.digital, 100, { issue_reference: 'TYPED-ISSUE', reason: 'TYPED-REASON' })
  await app.wallet.reverseSettlement(request)
  const records = stored(app)
  assert.equal(events(records).length, 1)
  assert.ok(!JSON.stringify(records.integrationEvents).includes(request.request_id))
  assert.doesNotMatch(JSON.stringify(records.integrationEvents), /TYPED/)
  assert.ok(records.integrationEvents.every((event) => event.direction === 'inbound' || event.target_team === 'team5'))
  assert.doesNotMatch(records.integrationEvents.map((event) => event.event_type).join(), /refund/)
})

test('nothing can send the event or mark it as sent, and nothing reverses by itself', () => {
  const read = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
  for (const file of ['app/backend/mock/reversals.ts', 'features/wallet/ReversalCard.tsx']) {
    assert.doesNotMatch(read(file), /setTimeout|setInterval|fetch\(|XMLHttpRequest|WebSocket|sendBeacon|supabase|delivered|acknowledged/i, file)
  }
  for (const file of ['dispatchRepository', 'repositories', 'mockBackend', 'seed', 'settlement', 'corrections', 'topUps']) assert.doesNotMatch(read(`app/backend/mock/${file}.ts`), /postReversal|reverseSettlement/, file)
})

test('the screens show what was reversed beside the original, without the request ID', async () => {
  const app = await settled()
  await app.wallet.reverseSettlement(next(app, app.digital, 10_000, { issue_reference: 'D-1' }))
  await app.wallet.reverseSettlement(next(app, app.cash, 5_000, { issue_reference: 'C-1' }))
  const { top_up_id } = await app.wallet.recordTopUp(topUp({ driver_id: DRIVER }))
  await app.wallet.recordCorrection(correction(top_up_id, { issue_reference: 'T-1', seen_reversals: 2 }))
  const rows = await app.wallet.listCompletedTrips()
  const [digital, cash] = [app.digital, app.cash].map((id) => rows.find((row) => row.trip_id === id)!)
  assert.deepEqual([digital.settlement, digital.settled?.gross_fare_centavos, digital.balance_centavos, digital.reversals.length], ['settled', 28_000, 265_300, 1])
  assert.deepEqual([cash.reversals[0].issue_reference, cash.reversals[0].balance_after_centavos, cash.reversals[0].outbox_event?.event_type], ['C-1', 78_050, 'trip.settlement.reversed'])
  assert.ok(rows.every((row) => row.reversals.every((item) => !('request_id' in item))))
  // The same history of the driver on both screens.
  const history = [
    ['reversal', app.digital, 'D-1', 'earned_payout', 'debit', 8_500], ['reversal', app.cash, 'C-1', 'prepaid_load', 'credit', 750], ['correction', top_up_id, 'T-1', 'prepaid_load', 'debit', 30_000],
  ]
  const shown = (items: typeof digital.driver_history) => items.map((item) => [item.kind, item.original_id, item.issue_reference, item.wallet_kind, item.direction, item.amount_centavos])
  const { drivers } = await app.wallet.getTopUps()
  for (const items of [digital.driver_history, cash.driver_history, drivers[1].history]) assert.deepEqual(shown(items).sort(), [...history].sort())
  assert.ok(drivers.every((driver) => driver.driver_id === DRIVER || driver.history.length === 0))
  // Earnings: original and reversed share, per kind. No correction is in them.
  const wallet = (await app.wallet.getOverview()).wallets[1]
  assert.deepEqual([wallet.settled_trips, wallet.digital_share_centavos, wallet.digital_share_reversed_centavos, wallet.cash_share_centavos, wallet.cash_share_reversed_centavos], [2, 23_800, 8_500, 15_300, 4_250])
})

// ---- What can be reversed ----

test('only a settled trip can be reversed: no waiting trip, opening balance, top-up, correction, reversal, event or entry', async () => {
  const app = await settled()
  const waiting = await ride(app, 'demo-booking-4') // completed
  await refused(app, next(app, waiting, 100), 'not_found')
  await app.wallet.simulatePayment(waiting) // paid
  await refused(app, next(app, waiting, 100), 'not_found')
  const { top_up_id } = await app.wallet.recordTopUp(topUp({ driver_id: DRIVER }))
  const { correction_id } = await app.wallet.recordCorrection(correction(top_up_id))
  const { reversal_id } = await app.wallet.reverseSettlement(next(app, app.digital, 100))
  const records = stored(app)
  const ids = [
    top_up_id, correction_id, reversal_id, app.digital, DRIVER, 'demo-booking-10', 'nothing', '', undefined, null, `settlement-${records.trips[0].id}`,
    ...records.walletTransactions.map((entry) => entry.id), ...records.integrationEvents.map((event) => event.id),
  ]
  for (const id of ids) await refused(app, next(app, app.digital, 100, { settlement_id: id as string }), 'not_found')
})

test('a settlement whose trip, booking, driver, payment event, entry or Team 5 event is missing or differs is not reversed', async () => {
  const app = await settled()
  const [digital, cash] = [0, 1]
  const paid = (r: DemoRecords, n: number) => r.integrationEvents.find((event) => event.id === r.tripSettlements[n].payment_event_id)!
  const posted = (r: DemoRecords, n: number) => r.integrationEvents.find((event) => event.id === r.tripSettlements[n].outbox_event_id)!
  const entry = (r: DemoRecords, n: number) => r.walletTransactions.find((row) => row.id === r.tripSettlements[n].wallet_transaction_id)!
  const without = (r: DemoRecords, list: 'integrationEvents' | 'walletTransactions' | 'trips' | 'bookings' | 'drivers' | 'driverWallets', item: unknown) => {
    const rows: unknown[] = r[list]
    rows.splice(rows.indexOf(item), 1)
  }
  const trip = (r: DemoRecords, n: number) => r.trips.find((row) => row.id === r.tripSettlements[n].trip_id)!
  const booking = (r: DemoRecords, n: number) => r.bookings.find((row) => row.id === r.tripSettlements[n].booking_id)!
  const damages: Record<string, (r: DemoRecords, n: number) => unknown> = {
    'payment event missing': (r, n) => without(r, 'integrationEvents', paid(r, n)),
    'payment event of another amount': (r, n) => { (paid(r, n).payload as { amount_centavos: number }).amount_centavos += 1 },
    'payment event of another kind': (r, n) => { (paid(r, n) as { provisional: boolean }).provisional = !paid(r, n).provisional },
    'payment event not received': (r, n) => { (paid(r, n) as { status: string }).status = 'queued' },
    'payment event recorded after the settlement': (r, n) => { paid(r, n).created_at = new Date(NOW.getTime() + 1).toISOString() },
    'payment event stored after the Team 5 event': (r, n) => { const event = paid(r, n); without(r, 'integrationEvents', event); r.integrationEvents.push(event) },
    'Team 5 event missing': (r, n) => without(r, 'integrationEvents', posted(r, n)),
    'Team 5 event of another amount': (r, n) => { (posted(r, n).payload as { gross_fare_centavos: number }).gross_fare_centavos += 1 },
    'trip missing': (r, n) => without(r, 'trips', trip(r, n)),
    'trip not completed': (r, n) => { trip(r, n).status = 'cancelled' },
    'trip with another rate': (r, n) => { trip(r, n).driver_share_bps = 9_000 },
    'trip of another driver': (r, n) => { trip(r, n).driver_id = 'demo-driver-3' },
    'booking missing': (r, n) => without(r, 'bookings', booking(r, n)),
    'booking with another fare': (r, n) => { booking(r, n).quoted_fare += 1 },
    'booking with another method': (r, n) => { booking(r, n).payment_method = 'maya' },
    'driver missing': (r) => without(r, 'drivers', r.drivers.find((row) => row.id === DRIVER)),
    'wallet missing': (r) => without(r, 'driverWallets', walletOf(r)),
    'entry missing: the credit, or the commission debit of a cash trip': (r, n) => without(r, 'walletTransactions', entry(r, n)),
    'entry missing and not named either': (r, n) => { without(r, 'walletTransactions', entry(r, n)); r.tripSettlements[n].wallet_transaction_id = null },
    'entry of another amount': (r, n) => { entry(r, n).amount_centavos -= 1 },
    'entry in the other balance': (r, n) => { entry(r, n).wallet_kind = n === digital ? 'prepaid_load' : 'earned_payout' },
    'settlement with another share': (r, n) => { r.tripSettlements[n].driver_net_share_centavos -= 1; r.tripSettlements[n].platform_fee_centavos += 1 },
  }
  for (const n of [digital, cash]) {
    const request = next(app, n === digital ? app.digital : app.cash, 100)
    const fine = stored(app)
    assert.equal(postReversal(fine, request, NOW).posted, true)
    for (const [name, damage] of Object.entries(damages)) {
      const records = stored(app)
      damage(records, n)
      const before = structuredClone(records)
      assert.throws(() => postReversal(records, request, NOW), refuses('blocked'), `${n} ${name}`)
      assert.deepEqual(records, before, name)
      // Through the app, such records are refused as a whole before anything is asked.
      const other = setup()
      other.saved.set(RECORDS_KEY, JSON.stringify({ schemaVersion: SCHEMA_VERSION, data: records }))
      await assert.rejects(other.wallet.reverseSettlement(request), refuses('corrupt'), `${n} ${name}`)
    }
  }
  const records = stored(app)
  assert.equal(verifiedSettlement(records.tripSettlements[0], records)?.event_type, 'trip.settlement.posted')
})

test('a driver who was suspended, inactivated or disqualified since can still have a trip reversed, and the status stays', async () => {
  for (const status of ['suspended', 'inactive', 'disqualified'] as const) {
    const app = await settled()
    await createRecordsStore(app.documents, app.store, () => NOW).update((records) => { records.drivers[1].status = status })
    await app.wallet.reverseSettlement(next(app, app.digital, 10_000))
    assert.deepEqual([balances(stored(app)), stored(app).drivers[1].status], [[265_300, 77_300], status])
  }
})

test('what is typed has to be complete: amount, issue reference and reason', async () => {
  const app = await settled()
  const bad: [string, Partial<Record<keyof ReversalRequest, unknown>>[]][] = [
    ['amount', [0, -0, -1, 0.5, 100.5, Number.NaN, Infinity, -Infinity, 2 ** 53, '500', null, undefined].map((gross_reversed_centavos) => ({ gross_reversed_centavos }))],
    ['issue_reference', ['', '  ', ' \t', null, undefined, 5].map((issue_reference) => ({ issue_reference }))],
    ['reason', ['', '\n', null, undefined, 5].map((reason) => ({ reason }))],
  ]
  for (const [field, changes] of bad) for (const change of changes) await refused(app, { ...next(app, app.digital, 100), ...change } as ReversalRequest, 'invalid', field)
})

test('every amount comes from the saved records: what a caller sends along changes nothing', async () => {
  const claims = {
    driver_share_centavos: 1, platform_fee_centavos: 0, gross_fare_centavos: 999_999, original_gross_fare_centavos: 999_999, driver_share_bps: 1, driver_id: 'demo-driver-6', trip_id: 'x',
    payment_method: 'cash', wallet_kind: 'prepaid_load', direction: 'credit', sequence: 9, prior_reversal_ids: ['x'], id: 'x', recorded_by: 'store_keeper', created_at: '2020-01-01T00:00:00.000Z',
    simulated: false, status: 'delivered',
  }
  const app = await settled()
  await refused(app, { ...next(app, app.digital, 28_001), ...claims }, 'blocked', 'amount')
  const request = next(app, app.digital, 3_333)
  const plain = stored(app)
  postReversal(plain, request, NOW)
  await app.wallet.reverseSettlement({ ...request, ...claims })
  assert.deepEqual(stored(app), plain)
})

// ---- Below zero ----

test('a digital reversal can take the earned payout below zero, the load never pays for it, and the next credit reduces it first', async () => {
  // Nothing that is built takes earned payout away, so the app cannot reach this yet, and saved records with it are refused
  // unless every step is there. The functions work on records whose balance was lowered by hand, as a payout would lower it.
  const app = await settled()
  const records = stored(app)
  walletOf(records).earned_payout_centavos = 10_000
  postReversal(records, next(app, app.digital, 28_000), NOW)
  assert.deepEqual([balances(records), records.walletTransactions.at(-1)!.balance_after_centavos], [[-13_800, 77_300], -13_800])
  assert.equal(isPayoutBlocked(walletOf(records).earned_payout_centavos), true)
  // A cash reversal adds to the load only, whatever is owed.
  postReversal(records, reversal(app.cash, { gross_reversed_centavos: 18_000, issue_reference: 'other', seen_reversals: 1 }), NOW)
  assert.deepEqual(balances(records), [-13_800, 80_000])

  // A trip that is settled while the driver owes: the credit is not refused and not paid out.
  for (const [owed, after, isBlocked] of [[-50_000, -26_200, true], [-23_801, -1, true], [-23_800, 0, false], [-5_000, 18_800, false]] as const) {
    const later = setup()
    const trip = await ride(later, 'demo-booking-10')
    await later.wallet.simulatePayment(trip)
    const before = stored(later)
    walletOf(before).earned_payout_centavos = owed
    assert.equal(postSettlement(before, trip, NOW).posted, true)
    assert.deepEqual([balances(before), isPayoutBlocked(after)], [[after, 80_000], isBlocked])
  }
})

test('payouts are blocked below zero only', () => {
  assert.deepEqual([-1, -13_800, 0, 1].map(isPayoutBlocked), [true, true, false, false])
})

test('only the debit of a reversal may end below zero; every other type still may not', () => {
  const wallet = (earned: number, load: number): DriverWallet => ({ driver_id: 'd', earned_payout_centavos: earned, prepaid_load_centavos: load, currency: 'PHP', updated_at: '' })
  const ledger = (steps: [WalletTransaction['transaction_type'], number, number][], kind?: WalletTransaction['wallet_kind']): WalletTransaction[] => steps.map(([transaction_type, amount_centavos, balance_after_centavos], index) => ({
    id: String(index), driver_id: 'd', transaction_type, wallet_kind: kind ?? LEDGER_TYPES[transaction_type].kinds[0], direction: LEDGER_TYPES[transaction_type].direction, amount_centavos, balance_after_centavos,
    trip_id: null, description: '', created_at: '',
  }))
  // Below zero, twice; then credits that do not and do make up for it.
  const owed = ledger([['trip_credit', 10_000, 10_000], ['settlement_reversal_debit', 23_800, -13_800], ['settlement_reversal_debit', 1, -13_801], ['trip_credit', 5_000, -8_801], ['trip_credit', 20_000, 11_199]])
  assert.equal(ledgerAgrees([wallet(11_199, 0)], owed), true)
  assert.equal(ledgerAgrees([wallet(-8_801, 0)], owed.slice(0, 4)), true)
  assert.equal(ledgerAgrees([wallet(0, 0)], owed.slice(0, 4)), false) // the balance is what the entries say, not zero
  assert.deepEqual(Object.entries(LEDGER_TYPES).filter(([, type]) => type.mayOverdraw).map(([name]) => name), ['settlement_reversal_debit'])
  for (const type of ['cash_commission_debit', 'correction_debit'] as const) {
    assert.equal(ledgerAgrees([wallet(0, 0)], ledger([['top_up', 100, 100], [type, 100, 0]])), true)
    assert.equal(ledgerAgrees([wallet(0, -1)], ledger([['top_up', 100, 100], [type, 101, -1]])), false, type)
    // Also where the balance is below zero already, for a rightful reason.
    assert.equal(ledgerAgrees([wallet(-2, 0)], ledger([['settlement_reversal_debit', 1, -1], [type, 1, -2]], 'earned_payout')), false, type)
  }
})

test('a balance below zero without the reversal that led to it is refused, in either wallet', async () => {
  const app = await settled()
  const { top_up_id } = await app.wallet.recordTopUp(topUp({ driver_id: DRIVER }))
  const changes: Record<string, (r: DemoRecords) => unknown> = {
    'earned payout': (r) => { walletOf(r).earned_payout_centavos = -1 },
    load: (r) => { walletOf(r).prepaid_load_centavos = -1 },
    'debit without a reversal': (r) => {
      r.walletTransactions.push({ ...r.walletTransactions[0], id: 'x', driver_id: DRIVER, wallet_kind: 'earned_payout', transaction_type: 'settlement_reversal_debit', direction: 'debit', trip_id: app.digital, amount_centavos: 273_801, balance_after_centavos: -1 })
      walletOf(r).earned_payout_centavos = -1
    },
    'load taken by a reversal debit': (r) => {
      r.walletTransactions.push({ ...r.walletTransactions[0], id: 'x', driver_id: DRIVER, wallet_kind: 'prepaid_load', transaction_type: 'settlement_reversal_debit', direction: 'debit', trip_id: app.digital, amount_centavos: 127_301, balance_after_centavos: -1 })
      walletOf(r).prepaid_load_centavos = -1
    },
    'correction beyond the load': (r) => {
      walletOf(r).prepaid_load_centavos = 100_000
      postCorrection(r, correction(top_up_id, { amount_centavos: 50_000 }), NOW)
      walletOf(r).prepaid_load_centavos = -1
    },
  }
  const text = app.saved.get(RECORDS_KEY)
  for (const [name, change] of Object.entries(changes)) {
    const records = stored(app)
    change(records)
    assert.equal(isDemoRecords(records), false, name)
    await assert.rejects(createRecordsStore(app.documents, app.store, () => NOW).update(change), refuses('blocked'), name)
    assert.equal(app.saved.get(RECORDS_KEY), text, name)
  }
})

// ---- The same mistake twice ----

test('an issue reference is used once per driver, in corrections and reversals together, whatever its spelling and which came first', async () => {
  const spellings = ['Case 7', ' case   7 ', 'CASE\t7', '\ncAsE 7\r\n']
  // Reversal first.
  const one = await settled()
  const { top_up_id: first } = await one.wallet.recordTopUp(topUp({ driver_id: DRIVER }))
  await refused(one, next(one, one.digital, 28_001, { issue_reference: 'Case 7' }), 'blocked', 'amount') // does not use it up
  await one.wallet.reverseSettlement(next(one, one.digital, 100, { issue_reference: 'Case 7' }))
  const text = one.saved.get(RECORDS_KEY)
  for (const issue_reference of spellings) {
    await refused(one, next(one, one.digital, 100, { issue_reference }), 'invalid', 'issue_reference') // the same settlement: every part needs its own
    await refused(one, next(one, one.cash, 100, { issue_reference }), 'invalid', 'issue_reference') // another one
    await assert.rejects(one.wallet.recordCorrection(correction(first, { issue_reference, seen_reversals: 1 })), refuses('invalid', 'issue_reference'))
  }
  assert.equal(one.saved.get(RECORDS_KEY), text)
  // Correction first.
  const two = await settled()
  const { top_up_id: second } = await two.wallet.recordTopUp(topUp({ driver_id: DRIVER }))
  await assert.rejects(two.wallet.recordCorrection(correction(second, { amount_centavos: 50_001, issue_reference: 'Case 7' })), refuses('blocked', 'amount'))
  await two.wallet.recordCorrection(correction(second, { issue_reference: 'Case 7' }))
  for (const issue_reference of spellings) await refused(two, next(two, two.digital, 100, { issue_reference }), 'invalid', 'issue_reference')
  // Another driver can use it.
  const { top_up_id: other } = await two.wallet.recordTopUp(topUp())
  assert.equal((await two.wallet.recordCorrection(correction(other, { issue_reference: 'Case 7' }))).posted, true)
  assert.deepEqual([isIssueUsed(' a  B', [{ issue_reference: 'A b' }]), isIssueUsed('ab', [{ issue_reference: 'A b' }]), isIssueUsed('x', [])], [true, false, false])
})

test('a reversal and a correction of the same amount are both accepted under their own references: amounts are not compared', async () => {
  const app = await settled()
  const { top_up_id } = await app.wallet.recordTopUp(topUp({ driver_id: DRIVER }))
  await app.wallet.recordCorrection(correction(top_up_id, { direction: 'credit', amount_centavos: 750, issue_reference: 'A' }))
  await app.wallet.reverseSettlement(next(app, app.cash, 5_000, { issue_reference: 'B' })) // restores ₱7.50 as well
  assert.deepEqual(balances(stored(app)), [273_800, 77_300 + 50_000 + 1_500])
})

test('a reversal asked for at the same time as another reversal or a correction of the driver: the later one has to look again', async () => {
  for (const [name, ours, theirs] of [
    ['two reversals of one settlement', 'digital', 'digital'], ['reversals of two settlements', 'digital', 'cash'], ['a reversal, then a correction', 'digital', 'correction'], ['a correction, then a reversal', 'correction', 'digital'],
  ] as const) {
    const app = await settled()
    const { top_up_id } = await app.wallet.recordTopUp(topUp({ driver_id: DRIVER }))
    const start = (kind: typeof ours | typeof theirs, issue_reference: string, fresh = {}) => (kind === 'correction'
      ? app.open().wallet.recordCorrection(correction(top_up_id, { issue_reference, ...fresh }))
      : app.open().wallet.reverseSettlement(reversal(app[kind], { issue_reference, ...fresh })))
    // Both screens were loaded before either was saved.
    const [first, second] = await Promise.allSettled([start(ours, 'A'), start(theirs, 'B')])
    assert.equal(first.status, 'fulfilled', name)
    assert.ok(second.status === 'rejected' && refuses('blocked')(second.reason) && /since this screen was loaded/.test((second.reason as Error).message), name)
    const records = stored(app)
    assert.equal(records.settlementReversals.length + records.walletCorrections.length, 1, name)
    // With the history on the screen it is a new decision, and possible. A correction counts those of its own top-up.
    assert.equal((await start(theirs, 'B', theirs === 'correction' ? { seen_reversals: 1 } : seen(app))).posted, true, name)
  }
})

test('the counts a screen sends have to be right, both of them', async () => {
  const app = await settled()
  const { top_up_id } = await app.wallet.recordTopUp(topUp({ driver_id: DRIVER }))
  await app.wallet.reverseSettlement(next(app, app.digital, 100))
  await app.wallet.recordCorrection(correction(top_up_id, { seen_reversals: 1 }))
  for (const wrong of [0, 2, undefined, null, '1']) {
    await refused(app, next(app, app.cash, 100, { seen_reversals: wrong as number }), 'blocked')
    await refused(app, next(app, app.cash, 100, { seen_corrections: wrong as number }), 'blocked')
    await assert.rejects(app.wallet.recordCorrection(correction(top_up_id, { issue_reference: 'A-2', seen_corrections: 1, seen_reversals: wrong as number })), refuses('blocked'))
  }
  assert.equal((await app.wallet.reverseSettlement(next(app, app.cash, 100))).posted, true)
})

test('two reversals of 60% each never both fit, also when the second screen is up to date', async () => {
  for (const [trip, gross, after] of [['digital', 28_000, [273_800 - 14_280, 77_300]], ['cash', 18_000, [273_800, 77_300 + 1_620]]] as const) {
    const app = await settled()
    const requests = ['A', 'B'].map((issue_reference) => reversal(app[trip], { gross_reversed_centavos: gross * 0.6, issue_reference }))
    const results = await Promise.allSettled(requests.map((request) => app.open().wallet.reverseSettlement(request)))
    assert.deepEqual(results.map((result) => result.status), ['fulfilled', 'rejected'])
    await refused(app, { ...requests[1], seen_reversals: 1 }, 'blocked', 'amount')
    assert.deepEqual([balances(stored(app)), events(stored(app)).length], [after, 1])
    assert.equal((await app.wallet.reverseSettlement({ ...requests[1], gross_reversed_centavos: gross * 0.4, seen_reversals: 1 })).posted, true) // the refused reference is still free
  }
})

test('a settlement and a reversal of the same driver at the same time: neither is lost', async () => {
  for (const order of ['settlement first', 'reversal first']) {
    const app = await settled()
    const trip = await ride(app, 'demo-booking-4')
    await app.wallet.simulatePayment(trip)
    const work = [() => app.open().wallet.settle(trip), () => app.open().wallet.reverseSettlement(next(app, app.cash, 18_000))]
    if (order === 'reversal first') work.reverse()
    assert.deepEqual((await Promise.all(work.map((start) => start()))).map((result) => result.posted), [true, true], order)
    assert.deepEqual(balances(stored(app)), [273_800, 77_300 - 2_400 + 2_700], order)
  }
})

test('a reversal of a driver with too little load lets a waiting cash trip be settled, only when asked', async () => {
  const app = setup()
  const first = await settle(app, 'demo-booking-5', 'demo-driver-14')
  const waiting = await ride(app, 'demo-booking-4', 'demo-driver-14')
  await app.wallet.simulatePayment(waiting)
  const records = stored(app)
  walletOf(records, 'demo-driver-14').prepaid_load_centavos = 0
  assert.deepEqual(postSettlement(records, waiting, NOW), { posted: false, state: 'insufficient_prepaid_load' })
  postReversal(records, reversal(first, { gross_reversed_centavos: 18_000 }), NOW)
  assert.equal(records.tripSettlements.length, 1)
  assert.deepEqual([postSettlement(records, waiting, NOW).posted, balances(records, 'demo-driver-14')], [true, [250_000, 300]])
})

// ---- Repeats and failures ----

test('the same request is recorded once, from one instance or several, at once or later', async () => {
  const app = await settled()
  const request = next(app, app.digital, 10_000)
  const results = await Promise.all(Array.from({ length: 6 }, () => app.open().wallet.reverseSettlement(request)))
  assert.deepEqual([results.filter((result) => result.posted).length, new Set(results.map((result) => result.reversal_id)).size], [1, 1])
  const text = app.saved.get(RECORDS_KEY)
  for (const again of [request, { ...request, ...seen(app) }, { ...request, issue_reference: ` ${request.issue_reference} `, reason: ' Sample dispute ' }]) assert.equal((await app.wallet.reverseSettlement(again)).posted, false)
  assert.equal(app.saved.get(RECORDS_KEY), text)
  // Also once the settlement is fully reversed.
  await app.wallet.reverseSettlement(next(app, app.digital, 18_000))
  assert.deepEqual([(await app.wallet.reverseSettlement(request)).posted, balances(stored(app)), events(stored(app)).length], [false, [250_000, 77_300], 2])
})

test('a request ID that was used cannot carry other details, nor one of a top-up or correction, and one that is malformed is refused', async () => {
  const app = await settled()
  const { top_up_id } = await app.wallet.recordTopUp(topUp({ driver_id: DRIVER }))
  await app.wallet.recordCorrection(correction(top_up_id))
  const request = next(app, app.digital, 10_000)
  await app.wallet.reverseSettlement(request)
  for (const change of [{ gross_reversed_centavos: 10_001 }, { issue_reference: 'Another' }, { reason: 'Another' }, { settlement_id: `settlement-${app.cash}` }]) {
    for (const counts of [{}, seen(app)]) await refused(app, { ...request, ...change, ...counts }, 'blocked')
  }
  for (const id of ['', 'x', `${newRequestId()} `, null, undefined]) await refused(app, next(app, app.digital, 100, { request_id: id as string }), 'invalid')
  const { walletTopUps: [up], walletCorrections: [down] } = stored(app)
  for (const { request_id } of [up, down]) await refused(app, next(app, app.digital, 100, { request_id }), 'blocked')
  const text = app.saved.get(RECORDS_KEY)
  await assert.rejects(app.wallet.recordTopUp(topUp({ request_id: request.request_id })), refuses('blocked'))
  await assert.rejects(app.wallet.recordCorrection(correction(top_up_id, { request_id: request.request_id, issue_reference: 'A-2', seen_corrections: 1, seen_reversals: 1 })), refuses('blocked'))
  assert.equal(app.saved.get(RECORDS_KEY), text)
})

test('a save that fails leaves everything unchanged, and the same request then works once', async () => {
  const app = await settled()
  const text = app.saved.get(RECORDS_KEY)
  const request = next(app, app.digital, 10_000)
  app.fail.write = true
  for (let n = 0; n < 3; n += 1) await assert.rejects(app.wallet.reverseSettlement(request), refuses('storage'))
  assert.equal(app.saved.get(RECORDS_KEY), text)
  app.fail.write = false
  assert.deepEqual([(await app.wallet.reverseSettlement(request)).posted, (await app.wallet.reverseSettlement(request)).posted, balances(stored(app))], [true, false, [265_300, 77_300]])
})

test('a reversal that stops halfway, or lacks one of its four parts, is not saved', async () => {
  const app = await settled()
  const text = app.saved.get(RECORDS_KEY)
  const store = createRecordsStore(app.documents, app.store, () => NOW)
  for (const [trip, kind, before, after] of [['digital', 'earned_payout_centavos', 273_800, 265_300], ['cash', 'prepaid_load_centavos', 77_300, 78_800]] as const) {
    const request = next(app, app[trip], 10_000)
    const parts = (r: DemoRecords) => [walletOf(r)[kind], r.walletTransactions.length, r.integrationEvents.length, r.settlementReversals.length]
    const [, entries, queued] = parts(stored(app))
    // Each stop comes after the parts before it.
    for (const [list, reached] of [['walletTransactions', [after, entries, queued, 0]], ['integrationEvents', [after, entries + 1, queued, 0]], ['settlementReversals', [after, entries + 1, queued + 1, 0]]] as const) {
      let halfway: number[] = []
      await assert.rejects(store.update((records) => {
        Object.defineProperty(records[list], 'push', { value: () => { halfway = parts(records); throw new Error('stopped') } })
        postReversal(records, request, NOW)
      }), /stopped/)
      assert.deepEqual([halfway, app.saved.get(RECORDS_KEY)], [[...reached], text], list)
    }
    // And after the last part, before the save.
    await assert.rejects(store.update((records) => { postReversal(records, request, NOW); throw new Error('stopped') }), /stopped/)
    for (const undo of [
      (r: DemoRecords) => { r.settlementReversals.pop() }, (r: DemoRecords) => { r.walletTransactions.pop() }, (r: DemoRecords) => { r.integrationEvents.pop() },
      (r: DemoRecords) => { walletOf(r)[kind] = before }, (r: DemoRecords) => { r.walletTransactions.pop(); walletOf(r)[kind] = before },
    ]) await assert.rejects(store.update((records) => { postReversal(records, request, NOW); undo(records) }), refuses('blocked'))
    assert.equal(app.saved.get(RECORDS_KEY), text)
  }
})

test('the role is checked again when the reversal is written', async () => {
  const app = await settled()
  const text = app.saved.get(RECORDS_KEY)
  const waiting = app.wallet.reverseSettlement(next(app, app.digital, 100)) // passed the first check, and waits for its transaction
  app.session.role = 'operational_dispatcher'
  await assert.rejects(waiting, refuses('forbidden'))
  assert.equal(app.saved.get(RECORDS_KEY), text)
})

test('a reversal is never dated before the settlement or the last reversal of it; the same moment is allowed', async () => {
  const backing = memory()
  let minute = 10
  const app = { ...createRecords(createRecordsStore(backing.documents, backing.store, () => NOW), () => 'administrator', () => new Date(NOW.getTime() + minute * 60_000)), ...backing }
  const trip = await settle(app, 'demo-booking-10')
  const request = (issue_reference: string) => reversal(trip, { gross_reversed_centavos: 100, issue_reference, ...seen(app) })
  minute = 9
  await assert.rejects(app.wallet.reverseSettlement(request('A')), (error: Error) => refuses('blocked')(error) && /clock/.test(error.message))
  minute = 10
  await app.wallet.reverseSettlement(request('A'))
  minute = 20
  await app.wallet.reverseSettlement(request('B'))
  assert.equal(walletOf(stored(app)).updated_at, new Date(NOW.getTime() + 20 * 60_000).toISOString())
  minute = 15
  await assert.rejects(app.wallet.reverseSettlement(request('C')), /clock/)
  minute = 20
  assert.equal((await app.wallet.reverseSettlement(request('C'))).posted, true)
})

// ---- What can never be altered ----

/** Valid records: two reversals of a digital trip, one of a cash trip of the same driver that changed no balance, then another; and a top-up with a correction. */
async function withReversals() {
  const app = await settled()
  const records = stored(app)
  const up = postTopUp(records, topUp({ driver_id: DRIVER }), NOW).top_up_id
  postCorrection(records, correction(up, { issue_reference: 'T-1' }), NOW)
  for (const [index, [trip, amount]] of ([[app.digital, 10_000], [app.cash, 1], [app.digital, 3_333], [app.cash, 5_000]] as const).entries()) {
    postReversal(records, reversal(trip, { gross_reversed_centavos: amount, issue_reference: `S-${index}`, seen_reversals: index, seen_corrections: 1 }), NOW)
  }
  return records
}

test('saved reversals, entries, events and balances that do not agree count as damaged', async () => {
  const valid = await withReversals()
  assert.ok(isDemoRecords(valid))
  const payload = (r: DemoRecords, index = 0) => events(r)[index].payload as Record<string, unknown>
  const broken: Record<string, (r: DemoRecords) => unknown> = {
    'list missing': (r) => { delete (r as Partial<DemoRecords>).settlementReversals },
    'not a record': (r) => { r.settlementReversals[0] = null as never },
    'settlement missing': (r) => { r.settlementReversals[3].settlement_id = 'settlement-x' },
    'settlement of another trip': (r) => { r.settlementReversals[0].settlement_id = r.tripSettlements[1].id },
    'record without its entry': (r) => { r.walletTransactions.pop(); walletOf(r).prepaid_load_centavos -= 750 },
    'record without its event': (r) => { r.integrationEvents.pop() },
    'record of no change missing, without its event': (r) => { r.settlementReversals.splice(1, 1); r.integrationEvents.splice(r.integrationEvents.indexOf(events(r)[1]), 1) },
    'entry and event without their record': (r) => { r.settlementReversals.pop() },
    'event only': (r) => { const [event] = events(r); r.integrationEvents.push({ ...event, id: 'event-x', idempotency_key: 'x' }) },
    'event marked as sent': (r) => { (events(r)[0] as { status: string }).status = 'delivered' },
    'event with an attempt': (r) => { (events(r)[0] as { attempts: number }).attempts = 1 },
    'event not provisional': (r) => { (events(r)[0] as { provisional: boolean }).provisional = false },
    'event not simulated': (r) => { (events(r)[0] as { simulated: boolean }).simulated = false },
    'event with another share': (r) => { payload(r).driver_share_reversed_centavos = 1 },
    'event with other totals': (r) => { payload(r, 2).cumulative_gross_reversed_centavos = 3_333 },
    'event that claims a cash share was debited': (r) => { payload(r, 3).driver_share_effect = 'debited' },
    'event that claims a full reversal': (r) => { payload(r).fully_reversed = true },
    'event with typed text': (r) => { payload(r).reason = 'x' },
    'other sequence': (r) => { r.settlementReversals[2].sequence = 1 },
    'earlier reversal not named': (r) => { r.settlementReversals[2].prior_reversal_ids = [] },
    'other original entry': (r) => { r.settlementReversals[0].original_wallet_transaction_id = r.tripSettlements[1].wallet_transaction_id },
    'other payment event': (r) => { r.settlementReversals[0].payment_event_id = r.tripSettlements[1].payment_event_id },
    'other driver': (r) => { r.settlementReversals[0].driver_id = 'demo-driver-6' },
    'other method': (r) => { r.settlementReversals[0].payment_method = 'cash' },
    'other amount': (r) => { r.settlementReversals[0].gross_reversed_centavos += 1 },
    'a centavo moved from the fee to the share': (r) => { r.settlementReversals[0].driver_share_centavos += 1; r.settlementReversals[0].platform_fee_centavos -= 1 },
    'reason not trimmed': (r) => { r.settlementReversals[0].reason += ' ' },
    'no reason': (r) => { r.settlementReversals[0].reason = '' },
    'issue reference not tidy': (r) => { r.settlementReversals[0].issue_reference = 'S  0' },
    'issue reference missing': (r) => { r.settlementReversals[0].issue_reference = '' },
    'other actor': (r) => { r.settlementReversals[0].recorded_by = 'store_keeper' as 'administrator' },
    'not simulated': (r) => { r.settlementReversals[0].simulated = false as true },
    'extra field': (r) => { Object.assign(r.settlementReversals[0], { refunded: true }) },
    'records in another order': (r) => { r.settlementReversals.reverse() },
    'entry with other words': (r) => { r.walletTransactions.at(-1)!.description = 'Paid' },
    'entry of another trip': (r) => { r.walletTransactions.at(-1)!.trip_id = r.trips[0].id },
    'restoration passed off as a top-up': (r) => { r.walletTransactions.at(-1)!.transaction_type = 'top_up' },
    'restoration passed off as a correction': (r) => { r.walletTransactions.at(-1)!.transaction_type = 'correction_credit' },
    'entry of a type that is not built': (r) => { r.walletTransactions.at(-1)!.transaction_type = 'refund' as never },
    'balance not updated': (r) => { walletOf(r).earned_payout_centavos += 1 },
    'settlement removed': (r) => { r.tripSettlements.shift() },
  }
  for (const [name, change] of Object.entries(broken)) {
    const records = structuredClone(valid)
    change(records)
    assert.equal(isDemoRecords(records), false, name)
  }
})

test('limits, issue references, request IDs and times are each checked on their own when saved reversals are read', async () => {
  const valid = await withReversals()
  assert.equal(reversalsAgree(valid), true)
  /** Everything but the reversals still agrees, so only their check can refuse. */
  const changed = (change: (r: DemoRecords) => unknown) => {
    const records = structuredClone(valid)
    change(records)
    assert.ok(settlementsAgree(records) && topUpsAgree(records) && correctionsAgree(records))
    return reversalsAgree(records)
  }
  // Issue references are in the record only, so changing one leaves entry and event right.
  assert.equal(changed((r) => { r.settlementReversals[2].issue_reference = 'free' }), true)
  assert.equal(changed((r) => { r.settlementReversals[2].issue_reference = 's-0' }), false) // the same settlement
  assert.equal(changed((r) => { r.settlementReversals[3].issue_reference = 's-0' }), false) // another one of the driver
  assert.equal(changed((r) => { r.settlementReversals[0].issue_reference = 't-1' }), false) // a correction of the driver
  // Request IDs: their own, and those of a top-up and a correction.
  assert.equal(changed((r) => { r.settlementReversals[0].request_id = newRequestId() }), true)
  for (const id of [valid.settlementReversals[1].request_id, valid.walletTopUps[0].request_id, valid.walletCorrections[0].request_id, 'x']) {
    assert.equal(changed((r) => { r.settlementReversals[0].request_id = id }), false, id)
  }
  // The limit at each turn. Two reversals of 60% that agree with each other in every total.
  const app = await settled()
  const over = stored(app)
  postReversal(over, reversal(app.digital, { gross_reversed_centavos: 16_800, issue_reference: 'A' }), NOW)
  postReversal(over, reversal(app.digital, { gross_reversed_centavos: 11_200, issue_reference: 'B', seen_reversals: 1 }), NOW)
  assert.equal(reversalsAgree(over), true)
  const [row, last, entry] = [over.settlementReversals[1], events(over)[1].payload, over.walletTransactions.at(-1)!]
  Object.assign(row, { gross_reversed_centavos: 16_800, driver_share_centavos: 14_280, platform_fee_centavos: 2_520 })
  Object.assign(last, {
    gross_reversed_centavos: 16_800, driver_share_reversed_centavos: 14_280, platform_fee_reversed_centavos: 2_520, wallet_change_centavos: 14_280,
    cumulative_gross_reversed_centavos: 33_600, cumulative_driver_share_reversed_centavos: 28_560, cumulative_platform_fee_reversed_centavos: 5_040, fully_reversed: false,
  })
  entry.amount_centavos = 14_280
  entry.balance_after_centavos = walletOf(over).earned_payout_centavos = 273_800 - 28_560
  assert.ok(ledgerAgrees(over.driverWallets, over.walletTransactions) && settlementsAgree(over))
  assert.deepEqual([reversalsAgree(over), isDemoRecords(over)], [false, false])
  // Times: before the settlement, and before the reversal before it.
  const date = (r: DemoRecords, index: number, at: string) => {
    const reversed = r.settlementReversals[index]
    const queued = events(r)[index]
    reversed.created_at = queued.created_at = queued.occurred_at = queued.payload.reversed_at = at
    const own = r.walletTransactions.find((candidate) => candidate.id === reversed.wallet_transaction_id)
    if (own) own.created_at = at
  }
  const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000).toISOString()
  assert.equal(changed((r) => { date(r, 2, minutes(5)) }), true, 'the helper keeps everything else consistent')
  assert.equal(changed((r) => { date(r, 0, minutes(-1)) }), false)
  assert.equal(changed((r) => { date(r, 0, minutes(5)) }), false) // the third one is of the same settlement, and earlier
  assert.equal(changed((r) => { date(r, 1, minutes(5)) }), false) // so is the fourth
  for (const at of ['2099-01-01', 'later']) assert.equal(changed((r) => { date(r, 3, at) }), false, at)
})

test('an entry of a reversal comes after the entry that it reverses, by position: anywhere earlier is damaged, also with exact balances and later times', async () => {
  // Only one of the two settled trips is reversed each time: entries of reversals also have to keep the order of their records,
  // which would refuse some of these by itself.
  for (const kind of ['digital', 'cash'] as const) {
    const backing = memory()
    let minute = 0
    const clock = () => new Date(NOW.getTime() + (minute += 1) * 60_000) // a later time at every step
    const app = { ...createRecords(createRecordsStore(backing.documents, backing.store, clock), () => 'administrator', clock), ...backing }
    const trips = { digital: await settle(app, 'demo-booking-10'), cash: await settle(app, 'demo-booking-5') }
    const trip = trips[kind]
    for (const issue_reference of ['O-1', 'O-2']) await app.wallet.reverseSettlement(reversal(trip, { gross_reversed_centavos: 5_000, issue_reference, ...seen(app) }))
    const valid = stored(app)
    assert.ok(isDemoRecords(valid), `${kind}: two partial reversals, as recorded`)
    const { wallet_transaction_id: original } = valid.tripSettlements.find((row) => row.trip_id === trip)!
    const [first, second] = valid.settlementReversals.map((row) => row.wallet_transaction_id!)
    // Directly after the original is as good as later.
    const near = structuredClone(valid)
    moveEntry(near, first, (rest) => at(rest, original) + 1)
    assert.equal(isDemoRecords(near), true, `${kind}: directly after`)
    const early: Record<string, (r: DemoRecords) => void> = {
      'directly before the original': (r) => moveEntry(r, first, (rest) => at(rest, original)),
      'at the very start': (r) => moveEntry(r, first, () => 0),
      'both at the very start': (r) => { moveEntry(r, second, () => 0); moveEntry(r, first, () => 0) },
      'the original moved to the end': (r) => moveEntry(r, original!, (rest) => rest.length),
      'the original moved between the two': (r) => moveEntry(r, original!, (rest) => at(rest, first) + 1),
    }
    for (const [name, change] of Object.entries(early)) {
      const records = structuredClone(valid)
      change(records)
      const label = `${kind}: ${name}`
      // Records, amounts, times, balances and the order of the reversals themselves all agree. The position is what is wrong.
      assert.ok(ledgerAgrees(records.driverWallets, records.walletTransactions) && settlementsAgree(records) && topUpsAgree(records) && correctionsAgree(records), label)
      assert.equal(reversalsAgree(records), false, label)
      await staysDamaged(records, label)
      // Nor can any code save it over good records.
      const saved = app.saved.get(RECORDS_KEY)
      await assert.rejects(createRecordsStore(app.documents, app.store, clock).update(change), refuses('blocked'), label)
      assert.equal(app.saved.get(RECORDS_KEY), saved, label)
    }
  }
})

test('the position counts for a later reversal too when the first one of the trip changed no balance and has no entry', async () => {
  const records = await withReversals() // the cash trip: ₱0.01 without an entry, then ₱50.00
  const { wallet_transaction_id: original, trip_id } = records.tripSettlements[1]
  assert.deepEqual(records.settlementReversals.filter((row) => row.trip_id === trip_id).map((row) => row.wallet_transaction_id === null), [true, false])
  assert.ok(isDemoRecords(records))
  moveEntry(records, original!, (rest) => rest.length)
  assert.ok(ledgerAgrees(records.driverWallets, records.walletTransactions) && settlementsAgree(records) && correctionsAgree(records))
  assert.deepEqual([reversalsAgree(records), isDemoRecords(records)], [false, false])
})

test('a change that adds a settlement and its reversal, but their entries the wrong way round, is not saved', async () => {
  // Only added entries, so `permanent` has nothing to say here: the position has to be refused by itself.
  for (const booking of ['demo-booking-10', 'demo-booking-5']) {
    const app = setup()
    const trip = await ride(app, booking)
    await app.wallet.simulatePayment(trip)
    const text = app.saved.get(RECORDS_KEY)
    const store = createRecordsStore(app.documents, app.store, () => NOW)
    const both = (swap: boolean) => (records: DemoRecords) => {
      const before = structuredClone(records)
      postSettlement(records, trip, NOW)
      postReversal(records, reversal(trip), NOW)
      if (swap) moveEntry(records, records.walletTransactions.at(-1)!.id, (rest) => rest.length - 1)
      assert.equal(permanent(records, before), permanent(before))
    }
    await assert.rejects(store.update(both(true)), refuses('blocked'), booking)
    assert.equal(app.saved.get(RECORDS_KEY), text)
    await store.update(both(false))
    assert.equal(stored(app).settlementReversals.length, 1)
  }
})

test('an entry of a reversal, and what it reverses, are each there once and belong together', async () => {
  const valid = await withReversals() // of the digital, the cash (no entry), the digital and the cash trip
  const [digital, cash] = valid.tripSettlements
  const entry = (r: DemoRecords, id: string | null) => r.walletTransactions.find((row) => row.id === id)!
  const remove = (r: DemoRecords, id: string | null) => {
    const row = entry(r, id)
    r.walletTransactions.splice(r.walletTransactions.indexOf(row), 1)
    const wallet = walletOf(r)
    const change = row.direction === 'credit' ? -row.amount_centavos : row.amount_centavos
    if (row.wallet_kind === 'earned_payout') wallet.earned_payout_centavos += change
    else wallet.prepaid_load_centavos += change
    replay(r)
  }
  const add = (r: DemoRecords, row: WalletTransaction) => {
    r.walletTransactions.push(row)
    const change = row.direction === 'credit' ? row.amount_centavos : -row.amount_centavos
    if (row.wallet_kind === 'earned_payout') walletOf(r).earned_payout_centavos += change
    else walletOf(r).prepaid_load_centavos += change
    replay(r)
  }
  const broken: Record<string, (r: DemoRecords) => unknown> = {
    'credit of the digital settlement missing': (r) => remove(r, digital.wallet_transaction_id),
    'commission debit of the cash settlement missing': (r) => remove(r, cash.wallet_transaction_id),
    'the entry of another settlement named as the original': (r) => { r.settlementReversals[0].original_wallet_transaction_id = cash.wallet_transaction_id },
    'the same in record and event': (r) => { r.settlementReversals[0].original_wallet_transaction_id = events(r)[0].payload.original_wallet_transaction_id = cash.wallet_transaction_id },
    'another settlement and its entry named': (r) => Object.assign(r.settlementReversals[0], { settlement_id: cash.id, original_wallet_transaction_id: cash.wallet_transaction_id }),
    'no original named': (r) => { r.settlementReversals[0].original_wallet_transaction_id = events(r)[0].payload.original_wallet_transaction_id = null },
    'an original that does not exist': (r) => { r.settlementReversals[0].original_wallet_transaction_id = events(r)[0].payload.original_wallet_transaction_id = 'ledger-x' },
    'two reversals with one entry': (r) => { r.settlementReversals[2].wallet_transaction_id = r.settlementReversals[0].wallet_transaction_id },
    'entries of two reversals exchanged': (r) => {
      const [a, b] = [r.settlementReversals[0], r.settlementReversals[2]]
      ;[a.wallet_transaction_id, b.wallet_transaction_id] = [b.wallet_transaction_id, a.wallet_transaction_id]
    },
    'entry of a reversal twice, same ID': (r) => add(r, { ...entry(r, r.settlementReversals[0].wallet_transaction_id) }),
    'entry of a reversal twice, other ID': (r) => add(r, { ...entry(r, r.settlementReversals[0].wallet_transaction_id), id: 'ledger-x' }),
    'credit of the settlement twice, same ID': (r) => add(r, { ...entry(r, digital.wallet_transaction_id) }),
    'credit of the settlement twice, other ID': (r) => add(r, { ...entry(r, digital.wallet_transaction_id), id: 'ledger-x' }),
  }
  for (const [name, change] of Object.entries(broken)) {
    const records = structuredClone(valid)
    change(records)
    assert.ok(ledgerAgrees(records.driverWallets, records.walletTransactions), name) // the balances are right, so they cannot be the reason
    assert.equal(isDemoRecords(records), false, name)
  }
  // The check of the reversals finds a missing original by itself too.
  for (const settlement of [digital, cash]) {
    const records = structuredClone(valid)
    remove(records, settlement.wallet_transaction_id)
    assert.equal(reversalsAgree(records), false)
  }
})

/**
 * Valid records with a settled digital and a settled cash trip, of which one was reversed twice, and then nothing else: events
 * of reversals also have to keep the order of their records, which would refuse some changes by itself. The first reversal of
 * the cash trip is of ₱0.01 and has no ledger entry.
 */
async function queued(kind: 'digital' | 'cash') {
  const app = await settled()
  const trip = app[kind]
  for (const amount of [kind === 'cash' ? 1 : 5_000, 5_000]) await app.wallet.reverseSettlement(next(app, trip, amount))
  const valid = stored(app)
  const settlement = valid.tripSettlements.find((row) => row.trip_id === trip)!
  const other = valid.tripSettlements.find((row) => row.trip_id !== trip)!
  const [first, second] = events(valid).map((event) => event.id)
  return { app, valid, original: settlement.outbox_event_id, other: other.outbox_event_id, first, second }
}
/** Everything but the reversals agrees, so only their check can refuse. */
const othersAgree = (r: DemoRecords) => ledgerAgrees(r.driverWallets, r.walletTransactions) && settlementsAgree(r) && topUpsAgree(r) && correctionsAgree(r)

test('a reversal event is queued after the settlement event that it refers to, once or several times in sequence, and reads back so', async () => {
  for (const kind of ['digital', 'cash'] as const) {
    const app = await settled()
    const { outbox_event_id: original } = stored(app).tripSettlements.find((row) => row.trip_id === app[kind])!
    for (const count of [1, 2, 3]) {
      await app.wallet.reverseSettlement(next(app, app[kind], count === 1 ? 1 : 5_000))
      const records = stored(app)
      assert.ok(isDemoRecords(records))
      const own = events(records)
      assert.deepEqual(own.map((event) => [event.payload.sequence, event.payload.settlement_event_id]), Array.from({ length: count }, (_, index) => [index + 1, original]))
      const places = [original, ...own.map((event) => event.id)].map((id) => at(records.integrationEvents, id))
      assert.ok(places[0] >= 0 && places.every((place, index) => index === 0 || place > places[index - 1]), String(places))
      assert.ok(own.every((event) => event.status === 'queued' && event.attempts === 0 && event.simulated && event.provisional))
      assert.equal((await app.open().wallet.getOverview()).ledger.length, records.walletTransactions.length)
    }
  }
})

test('a reversal event that stands before its settlement event is damaged, also when every other record agrees', async () => {
  for (const kind of ['digital', 'cash'] as const) {
    const { app, valid, original, first, second } = await queued(kind)
    assert.ok(isDemoRecords(valid))
    // Directly after the original is as good as later.
    const near = structuredClone(valid)
    move(near.integrationEvents, first, (rest) => at(rest, original) + 1)
    assert.equal(isDemoRecords(near), true, kind)
    const early: Record<string, (r: DemoRecords) => void> = {
      'directly before the original': (r) => move(r.integrationEvents, first, (rest) => at(rest, original)),
      'at the very start': (r) => move(r.integrationEvents, first, () => 0),
      'both at the very start': (r) => { move(r.integrationEvents, second, () => 0); move(r.integrationEvents, first, () => 0) },
      'the original moved to the end': (r) => move(r.integrationEvents, original, (rest) => rest.length),
      'the original moved between the two': (r) => move(r.integrationEvents, original, (rest) => at(rest, first) + 1),
    }
    for (const [name, change] of Object.entries(early)) {
      const records = structuredClone(valid)
      change(records)
      const label = `${kind}: ${name}`
      assert.ok(othersAgree(records), label)
      assert.equal(reversalsAgree(records), false, label)
      await staysDamaged(records, label)
      const saved = app.saved.get(RECORDS_KEY)
      await assert.rejects(createRecordsStore(app.documents, app.store, () => NOW).update(change), refuses('blocked'), label)
      assert.equal(app.saved.get(RECORDS_KEY), saved, label)
    }
    // The events of two reversals the wrong way round, both after the original.
    const swapped = structuredClone(valid)
    move(swapped.integrationEvents, second, (rest) => at(rest, first))
    assert.deepEqual([othersAgree(swapped), reversalsAgree(swapped)], [true, false], kind)
    await staysDamaged(swapped, `${kind}: sequence`)
  }
})

test('a change that adds a settlement and its reversal, but their events the wrong way round, is not saved', async () => {
  // ₱0.01 of a cash trip has no ledger entry, so there the events are all that can be in the wrong order.
  for (const [booking, gross_reversed_centavos] of [['demo-booking-10', 10_000], ['demo-booking-5', 10_000], ['demo-booking-5', 1]] as const) {
    const app = setup()
    const trip = await ride(app, booking)
    await app.wallet.simulatePayment(trip)
    const text = app.saved.get(RECORDS_KEY)
    const store = createRecordsStore(app.documents, app.store, () => NOW)
    const both = (swap: boolean) => (records: DemoRecords) => {
      const before = structuredClone(records)
      postSettlement(records, trip, NOW)
      postReversal(records, reversal(trip, { gross_reversed_centavos }), NOW)
      if (swap) move(records.integrationEvents, records.integrationEvents.at(-1)!.id, (rest) => rest.length - 1)
      assert.equal(permanent(records, before), permanent(before)) // only added events, so this has nothing to say
    }
    await assert.rejects(store.update(both(true)), refuses('blocked'), booking)
    assert.equal(app.saved.get(RECORDS_KEY), text)
    await store.update(both(false))
    assert.equal(events(stored(app)).length, 1)
  }
})

test('a reversal event, and the settlement event it refers to, are each there once and belong together', async () => {
  for (const kind of ['digital', 'cash'] as const) {
    const { valid, original, other, first, second } = await queued(kind)
    const event = (r: DemoRecords, id: string) => r.integrationEvents.find((row) => row.id === id)!
    const remove = (r: DemoRecords, id: string) => { r.integrationEvents.splice(at(r.integrationEvents, id), 1) }
    const copy = (r: DemoRecords, id: string, change = {}) => { r.integrationEvents.push({ ...structuredClone(event(r, id)), ...change }) }
    const refer = (r: DemoRecords, id: string) => { r.settlementReversals[0].settlement_event_id = events(r)[0].payload.settlement_event_id = id }
    // The settlement events are in order here, so only the check of the reversals can refuse these.
    const mismatched: Record<string, (r: DemoRecords) => unknown> = {
      'event of another settlement': (r) => refer(r, other),
      'event of another settlement, in the record only': (r) => { r.settlementReversals[0].settlement_event_id = other },
      'event of another settlement, in the event only': (r) => { events(r)[0].payload.settlement_event_id = other },
      'an event that does not exist': (r) => refer(r, 'event-x'),
      'the event of the payment': (r) => refer(r, r.integrationEvents[0].id),
      'the event of the reversal itself': (r) => refer(r, first),
      'the event of the first reversal, for the second one': (r) => { r.settlementReversals[1].settlement_event_id = events(r)[1].payload.settlement_event_id = first },
      'reversal event missing': (r) => remove(r, second),
      'reversal event twice, other ID': (r) => copy(r, second, { id: 'event-x', idempotency_key: 'x' }),
      'reversal event in place of the other one': (r) => { Object.assign(event(r, second), { ...structuredClone(event(r, first)), id: second, idempotency_key: event(r, second).idempotency_key }) },
    }
    for (const [name, change] of Object.entries(mismatched)) {
      const records = structuredClone(valid)
      change(records)
      assert.deepEqual([othersAgree(records), reversalsAgree(records)], [true, false], `${kind}: ${name}`)
      await staysDamaged(records, `${kind}: ${name}`)
    }
    const broken: Record<string, (r: DemoRecords) => unknown> = {
      'settlement event missing': (r) => remove(r, original),
      'settlement event twice, same ID': (r) => copy(r, original),
      'settlement event twice, other ID': (r) => copy(r, original, { id: 'event-x', idempotency_key: 'x' }),
      'settlement event twice, the first one at the start': (r) => { r.integrationEvents.unshift(structuredClone(event(r, original))) },
      'settlement event replaced by a copy of the other one': (r) => { Object.assign(event(r, original), structuredClone(event(r, other))) },
      'reversal event twice, same ID': (r) => copy(r, second),
    }
    for (const [name, change] of Object.entries(broken)) {
      const records = structuredClone(valid)
      change(records)
      await staysDamaged(records, `${kind}: ${name}`)
    }
    // The check of the reversals finds a missing settlement event by itself too.
    const records = structuredClone(valid)
    remove(records, original)
    assert.equal(reversalsAgree(records), false)
  }
})

test('with what is built now, no saved ledger that is accepted has a balance below zero, in whatever order its entries stand', async () => {
  // A reversal comes after its settlement and takes at most what that added, so the sum can never fall below what was there
  // before. Only something that takes earned payout away for another reason, such as a payout, could lead there.
  const app = await settled()
  for (const amount of [10_000, 18_000]) await app.wallet.reverseSettlement(next(app, app.digital, amount))
  const valid = stored(app)
  const own = valid.walletTransactions.filter((row) => row.driver_id === DRIVER && row.wallet_kind === 'earned_payout')
  const orders = (rows: WalletTransaction[]): WalletTransaction[][] => (rows.length === 0 ? [[]] : rows.flatMap((row, index) => orders(rows.toSpliced(index, 1)).map((rest) => [row, ...rest])))
  const [opening, credit, first, second] = own.map((row) => row.id)
  const accepted: string[][] = []
  let below = 0
  for (const order of orders(own)) {
    const records = structuredClone(valid)
    // The same places in the ledger, filled in another order.
    let used = 0
    records.walletTransactions = records.walletTransactions.map((row) => (own.some((mine) => mine.id === row.id) ? structuredClone(order[used++]) : row))
    replay(records)
    assert.ok(ledgerAgrees(records.driverWallets, records.walletTransactions))
    const negative = records.walletTransactions.some((row) => row.balance_after_centavos < 0)
    below += Number(negative)
    if (!isDemoRecords(records)) continue
    accepted.push(order.map((row) => row.id))
    assert.equal(negative, false)
  }
  assert.deepEqual([orders(own).length, below > 0], [24, true]) // some of the refused ones do go below zero
  assert.deepEqual(accepted, [[opening, credit, first, second]])
})

test('no code can change, remove, reorder or replace a saved reversal, or the settlement it reverses, even consistently', async () => {
  const app = await settled()
  await app.wallet.reverseSettlement(next(app, app.digital, 10_000))
  await app.wallet.reverseSettlement(next(app, app.digital, 10_000))
  const store = createRecordsStore(app.documents, app.store, () => NOW)
  const text = app.saved.get(RECORDS_KEY)
  const pop = (r: DemoRecords) => { r.settlementReversals.pop(); r.walletTransactions.pop(); r.integrationEvents.pop(); walletOf(r).earned_payout_centavos += 8_500 }
  const changes: Record<string, (r: DemoRecords) => unknown> = {
    reason: (r) => { r.settlementReversals[0].reason = 'Edited' },
    'issue reference': (r) => { r.settlementReversals[0].issue_reference = 'Edited' },
    removed: pop,
    replaced: (r) => { pop(r); postReversal(r, reversal(app.digital, { issue_reference: 'Other', seen_reversals: 1 }), NOW) },
  }
  for (const [name, change] of Object.entries(changes)) {
    const records = await store.read()
    change(records)
    assert.ok(isDemoRecords(records), `${name} leaves consistent records`) // so only `permanent` can refuse it
    await assert.rejects(store.update(change), refuses('blocked'), name)
    assert.equal(app.saved.get(RECORDS_KEY), text, name)
  }
  // The list on its own, since ledger and events beside it are fixed too.
  const records = await store.read()
  for (const change of [(r: DemoRecords) => { r.settlementReversals.pop() }, (r: DemoRecords) => { r.settlementReversals.reverse() }, (r: DemoRecords) => { r.tripSettlements[0].platform_fee_centavos += 1 }]) {
    const copy = structuredClone(records)
    change(copy)
    assert.notEqual(permanent(copy, records), permanent(records))
  }
  const added = structuredClone(records)
  postReversal(added, reversal(app.digital, { gross_reversed_centavos: 1, issue_reference: 'Other', seen_reversals: 2 }), NOW)
  assert.equal(permanent(added, records), permanent(records)) // adding is allowed
})

test('a driver with a reversal cannot be deleted, and a reset starts without reversals and keeps the old ones in a copy', async () => {
  const app = await settled()
  await app.wallet.reverseSettlement(next(app, app.digital, 28_000))
  await assert.rejects(app.drivers.remove(DRIVER), refuses('blocked'))
  const text = app.saved.get(RECORDS_KEY)
  await app.reset()
  assert.deepEqual([stored(app).settlementReversals, stored(app).tripSettlements, app.saved.get('records.reset-1')], [[], [], text])
})
