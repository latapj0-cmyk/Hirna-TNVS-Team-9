// Simulated corrections of top-ups: limits, issue references, repeats, failures, the queued Team 5 event and what can
// never be altered. Upgrades are in walletMigration.test.ts, and two real tabs in tests/browser/tabs.mjs.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { correctionsAgree, postCorrection } from '../src/app/backend/mock/corrections.ts'
import { createRecords } from '../src/app/backend/mock/repositories.ts'
import { reversalsAgree } from '../src/app/backend/mock/reversals.ts'
import { seedRecords, type DemoRecords } from '../src/app/backend/mock/seed.ts'
import { isAdjustmentEvent, settlementsAgree } from '../src/app/backend/mock/settlement.ts'
import { createRecordsStore, isDemoRecords, permanent, RECORDS_KEY } from '../src/app/backend/mock/storage.ts'
import { postTopUp, topUpsAgree } from '../src/app/backend/mock/topUps.ts'
import { correctionLimits, correctionRefusal, formatNet, ledgerAgrees, netCorrection } from '../src/features/wallet/rules.ts'
import type { CorrectionRequest, WalletTransaction } from '../src/features/wallet/types.ts'
import { newRequestId, RecordsError } from '../src/lib/records.ts'
import { at, correction, driverInput, memory, moveEntry, NOW, refuses, replay, setup, staysDamaged, topUp } from './support/records.ts'

type App = ReturnType<typeof setup>
const DRIVER = 'demo-driver-2' // ₱2,500.00 earned and ₱800.00 load
const stored = (app: Pick<App, 'saved'>) => (JSON.parse(app.saved.get(RECORDS_KEY)!) as { data: DemoRecords }).data
const loadOf = (records: DemoRecords, driver = DRIVER) => records.driverWallets.find((wallet) => wallet.driver_id === driver)!.prepaid_load_centavos
const net = (records: DemoRecords, topUpId: string) => netCorrection(records.walletCorrections.filter((row) => row.top_up_id === topUpId))
/** A new app with one top-up, ₱1,000.00 unless another amount is given. */
async function topped(amount = 100_000, driver = DRIVER) {
  const app = setup()
  const { top_up_id: id } = await app.wallet.recordTopUp(topUp({ driver_id: driver, amount_centavos: amount, external_reference: 'OR 1', reason: 'Top-up reason' }))
  return { ...app, id }
}
/** A completed cash trip of demo-driver-6 with its payment event. Settling it takes ₱24.00. */
async function paidTrip(app: App) {
  const trip = await app.dispatch.assign('demo-booking-4', 'demo-driver-6', 'demo-vehicle-1')
  for (const status of ['driver_en_route', 'arrived', 'passenger_onboard', 'in_progress'] as const) await app.dispatch.advance(trip, status)
  await app.dispatch.complete(trip, 99_999)
  await app.wallet.simulatePayment(trip)
  return trip
}
/** Refused, and the saved text is exactly as before. */
async function refused(app: App, request: CorrectionRequest, code: RecordsError['code'], field?: string) {
  const text = app.saved.get(RECORDS_KEY)
  await assert.rejects(app.wallet.recordCorrection(request), refuses(code, field), JSON.stringify(request))
  assert.equal(app.saved.get(RECORDS_KEY), text)
}

// ---- Limits ----

test('the limits follow the original amount, the net of earlier corrections and the ₱50,000 of a top-up', () => {
  for (const [original, lowest, highest] of [[100_000, -100_000, 100_000], [2_500_000, -2_500_000, 2_500_000], [3_000_000, -3_000_000, 2_000_000], [5_000_000, -5_000_000, 0], [100, -100, 100]]) {
    for (const now of [lowest, 0, highest]) assert.deepEqual(correctionLimits(original, now), { credit: highest - now, debit: now - lowest }, `${original} ${now}`)
  }
  assert.equal(correctionRefusal(100_000, 0, 0, { direction: 'credit', amount_centavos: 100_000 }), null)
  assert.match(correctionRefusal(100_000, 0, 0, { direction: 'credit', amount_centavos: 100_001 })!, /At most ₱1,000\.00 more can be added/)
  assert.match(correctionRefusal(5_000_000, 0, 0, { direction: 'credit', amount_centavos: 1 })!, /Nothing more can be added/)
  assert.match(correctionRefusal(100_000, -100_000, 99, { direction: 'debit', amount_centavos: 1 })!, /Nothing more can be taken/)
  assert.deepEqual([-30_000, 0, 30_000].map(formatNet), ['−₱300.00', '₱0.00', '+₱300.00'])
})

test('every row of the cap table: exactly the limit is accepted and one centavo more is refused, in both directions', async () => {
  for (const [original, highest] of [[100_000, 100_000], [2_500_000, 2_500_000], [3_000_000, 2_000_000], [5_000_000, 0]]) {
    const up = await topped(original)
    await refused(up, correction(up.id, { direction: 'credit', amount_centavos: highest + 1 }), 'blocked', 'amount')
    if (highest > 0) await up.wallet.recordCorrection(correction(up.id, { direction: 'credit', amount_centavos: highest }))
    assert.equal(loadOf(stored(up)), 80_000 + original + highest)
    const down = await topped(original)
    await refused(down, correction(down.id, { amount_centavos: original + 1 }), 'blocked', 'amount')
    await down.wallet.recordCorrection(correction(down.id, { amount_centavos: original }))
    assert.equal(loadOf(stored(down)), 80_000)
    // Taken away completely, it can be restored, but never raised above the limit.
    await refused(down, correction(down.id, { direction: 'credit', amount_centavos: original + highest + 1, issue_reference: 'A-2', seen_corrections: 1 }), 'blocked', 'amount')
    await down.wallet.recordCorrection(correction(down.id, { direction: 'credit', amount_centavos: original + highest, issue_reference: 'A-2', seen_corrections: 1 }))
    assert.equal(loadOf(stored(down)), 80_000 + original + highest)
  }
})

test('the limit holds after every correction: partial and full ones, both directions, and a mistake put right', async () => {
  const app = await topped()
  const steps: [CorrectionRequest['direction'], number, string, number | RecordsError['code'], number][] = [
    ['debit', 30_000, 'A-1', -30_000, 1],
    ['debit', 30_000, 'a-1', 'invalid', 1],
    ['debit', 70_000, 'A-2', -100_000, 2],
    ['debit', 1, 'A-3', 'blocked', 2],
    ['credit', 70_000, 'A-4', -30_000, 3],
    ['credit', 130_000, 'A-5', 100_000, 4],
    ['credit', 1, 'A-6', 'blocked', 4],
  ]
  for (const [direction, amount_centavos, issue_reference, result, count] of steps) {
    const request = correction(app.id, { direction, amount_centavos, issue_reference, seen_corrections: stored(app).walletCorrections.length })
    if (typeof result === 'string') await refused(app, request, result)
    else {
      assert.equal((await app.wallet.recordCorrection(request)).posted, true, issue_reference)
      assert.deepEqual([net(stored(app), app.id), loadOf(stored(app))], [result, 180_000 + result], issue_reference)
    }
    assert.equal(stored(app).walletCorrections.length, count, issue_reference)
  }
  const [topUpView] = (await app.wallet.getTopUps()).top_ups
  assert.deepEqual([topUpView.amount_centavos, topUpView.net_correction_centavos, topUpView.corrections.map((row) => [row.sequence, row.issue_reference, row.balance_after_centavos])],
    [100_000, 100_000, [[1, 'A-1', 150_000], [2, 'A-2', 80_000], [3, 'A-4', 150_000], [4, 'A-5', 280_000]]])
  assert.deepEqual(topUpView.corrections.map((row) => [row.outbox_event?.payload.net_before_centavos, row.outbox_event?.payload.net_after_centavos, row.outbox_event?.payload.effective_amount_centavos]),
    [[0, -30_000, 70_000], [-30_000, -100_000, 0], [-100_000, -30_000, 70_000], [-30_000, 100_000, 200_000]])
})

test('each top-up has its own limit, and one is never corrected through another', async () => {
  const app = await topped()
  const { top_up_id: other } = await app.wallet.recordTopUp(topUp({ driver_id: DRIVER, amount_centavos: 500, seen_top_ups: 1 }))
  await refused(app, correction(other, { amount_centavos: 501 }), 'blocked', 'amount')
  await app.wallet.recordCorrection(correction(app.id, { amount_centavos: 100_000 }))
  await app.wallet.recordCorrection(correction(other, { amount_centavos: 500, issue_reference: 'A-2' }))
  const records = stored(app)
  assert.deepEqual([loadOf(records), net(records, app.id), net(records, other), records.walletCorrections[1].prior_correction_ids, records.walletCorrections[1].sequence], [80_000, -100_000, -500, [], 1])
  // The list shows each one under its own top-up, without the request ID.
  const { top_ups: views } = await app.wallet.getTopUps()
  assert.deepEqual(new Map(views.map((view) => [view.id, view.corrections.map((row) => row.issue_reference)])), new Map([[app.id, ['A-1']], [other, ['A-2']]]))
  assert.equal(views.some((view) => view.corrections.some((row) => 'request_id' in row)), false)
})

test('limits come from the saved records only: totals, limits or a history that a caller sends along change nothing', async () => {
  // As if the top-up were larger, nothing had been corrected yet and there were plenty of load.
  const claims = {
    original_amount_centavos: 5_000_000, amount_after_centavos: 5_000_000, net_correction_centavos: 0, net_before_centavos: 0, net_after_centavos: 0, effective_amount_centavos: 5_000_000,
    prepaid_load_centavos: 5_000_000, balance_after_centavos: 5_000_000, limit: 5_000_000, limits: { credit: 5_000_000, debit: 5_000_000 }, corrections: [], prior_correction_ids: [], sequence: 1,
    driver_id: 'demo-driver-6', id: 'correction-x', wallet_transaction_id: 'ledger-x', recorded_by: 'store_keeper', created_at: '2020-01-01T00:00:00.000Z', simulated: false,
  }
  const app = await topped()
  await app.wallet.recordCorrection({ ...correction(app.id, { amount_centavos: 70_000 }), ...claims })
  for (const [direction, most] of [['debit', 30_000], ['credit', 170_000]] as const) {
    for (const amount_centavos of [most + 1, 5_000_000]) {
      for (const seen_corrections of [0, 1]) await refused(app, { ...correction(app.id, { direction, amount_centavos, issue_reference: 'A-2', seen_corrections }), ...claims }, 'blocked', seen_corrections === 1 ? 'amount' : undefined)
    }
  }
  // What is saved is exactly what the same requests without the claims lead to.
  await app.wallet.recordCorrection({ ...correction(app.id, { amount_centavos: 30_000, issue_reference: 'A-2', seen_corrections: 1 }), ...claims })
  const records = stored(app)
  const plain = seedRecords(NOW)
  const [original] = records.walletTopUps
  postTopUp(plain, topUp({ ...original, seen_top_ups: 0 }), NOW)
  records.walletCorrections.forEach(({ request_id, top_up_id, direction, amount_centavos, issue_reference, reason }, seen_corrections) => {
    postCorrection(plain, { request_id, top_up_id, direction, amount_centavos, issue_reference, reason, seen_corrections, seen_reversals: 0 }, NOW)
  })
  assert.deepEqual(records, plain)
  assert.deepEqual([loadOf(records), net(records, app.id)], [80_000, -100_000])
  // The load is the saved one too: ₱1,020.00 less the fee of a trip is ₱996.00, below the ₱1,000.00 of the top-up.
  const spent = await topped(100_000, 'demo-driver-6')
  assert.equal((await spent.wallet.settle(await paidTrip(spent))).posted, true)
  await refused(spent, { ...correction(spent.id, { amount_centavos: 99_601 }), ...claims }, 'blocked', 'amount')
  await spent.wallet.recordCorrection({ ...correction(spent.id, { amount_centavos: 99_600 }), ...claims })
  assert.equal(loadOf(stored(spent), 'demo-driver-6'), 0)
})

test('saved corrections are added up again one by one: one step above the limit is refused, although every total, balance and event agrees', async () => {
  // +₱600, then one that brings the sum to the limit of +₱1,000 or above it, then −₱600. The end is always within the limit.
  const build = (second: number) => {
    const records = seedRecords(NOW)
    const { top_up_id: id } = postTopUp(records, topUp({ driver_id: DRIVER, amount_centavos: 100_000 }), NOW)
    postCorrection(records, correction(id, { direction: 'credit', amount_centavos: 60_000 }), NOW)
    postCorrection(records, correction(id, { direction: 'credit', amount_centavos: 40_000, issue_reference: 'A-2', seen_corrections: 1 }), NOW)
    postCorrection(records, correction(id, { amount_centavos: 60_000, issue_reference: 'A-3', seen_corrections: 2 }), NOW)
    const more = second - 40_000
    const [, middle, last] = records.integrationEvents.filter(isAdjustmentEvent).map((event) => event.payload)
    records.walletCorrections[1].amount_centavos = middle.amount_centavos = second
    for (const key of ['net_after_centavos', 'effective_amount_centavos'] as const) middle[key] += more
    for (const key of ['net_before_centavos', 'net_after_centavos', 'effective_amount_centavos'] as const) last[key] += more
    const [entry, after] = records.walletTransactions.slice(-2)
    entry.amount_centavos = second
    entry.balance_after_centavos += more
    after.balance_after_centavos += more
    records.driverWallets[1].prepaid_load_centavos += more
    return records
  }
  for (const [second, allowed] of [[39_999, true], [40_000, true], [40_001, false], [60_000, false]] as const) {
    const records = build(second)
    assert.ok(ledgerAgrees(records.driverWallets, records.walletTransactions) && topUpsAgree(records), 'only the limit can be wrong')
    assert.deepEqual([correctionsAgree(records), isDemoRecords(records)], [allowed, allowed], `${second}`)
    // The same through the app: such a document is neither shown nor changed, and nothing can write one.
    const app = setup()
    app.saved.set(RECORDS_KEY, JSON.stringify({ schemaVersion: 7, data: records }))
    if (allowed) assert.equal((await app.wallet.getTopUps()).top_ups[0].net_correction_centavos, second)
    else {
      await assert.rejects(app.wallet.getTopUps(), refuses('corrupt'))
      await assert.rejects(app.wallet.recordCorrection(correction(records.walletTopUps[0].id, { issue_reference: 'A-4', seen_corrections: 3 })), refuses('corrupt'))
      const clean = setup()
      await clean.wallet.getTopUps()
      const text = clean.saved.get(RECORDS_KEY)
      await assert.rejects(createRecordsStore(clean.documents, clean.store, () => NOW).update((target) => { Object.assign(target, records) }), refuses('blocked'))
      assert.equal(clean.saved.get(RECORDS_KEY), text)
    }
  }
})

// ---- One correction ----

test('a correction adds one record, one entry, one queued event and the change of the load, together, and touches nothing else', async () => {
  const app = await topped()
  const before = stored(app)
  const [original] = before.walletTopUps
  const first = correction(app.id, { amount_centavos: 10_000, issue_reference: 'A-0' })
  await app.wallet.recordCorrection(first)
  const middle = stored(app)
  const request = correction(app.id, { direction: 'credit', amount_centavos: 4_000, issue_reference: '  Case   7 ', reason: '  Wrong amount ', seen_corrections: 1 })
  const id = `correction-${request.request_id}`
  assert.deepEqual(await app.wallet.recordCorrection(request), { posted: true, correction_id: id })

  const after = stored(app)
  const at = NOW.toISOString()
  assert.deepEqual(after.walletCorrections[1], {
    id, request_id: request.request_id, sequence: 2, top_up_id: app.id, original_wallet_transaction_id: original.wallet_transaction_id,
    prior_correction_ids: [`correction-${first.request_id}`], driver_id: DRIVER, direction: 'credit', amount_centavos: 4_000, currency: 'PHP',
    issue_reference: 'Case 7', reason: 'Wrong amount', wallet_transaction_id: `ledger-${id}`, outbox_event_id: `event-wallet-${id}`,
    recorded_by: 'administrator', created_at: at, simulated: true,
  })
  assert.deepEqual(after.walletTransactions.at(-1), {
    id: `ledger-${id}`, driver_id: DRIVER, wallet_kind: 'prepaid_load', transaction_type: 'correction_credit', direction: 'credit', amount_centavos: 4_000, trip_id: null,
    description: 'Simulated top-up correction: load added. No money moved.', created_at: at, balance_after_centavos: 174_000,
  })
  assert.deepEqual([middle.walletTransactions.at(-1)!.transaction_type, middle.walletTransactions.at(-1)!.direction, loadOf(middle)], ['correction_debit', 'debit', 170_000])
  assert.deepEqual(after.integrationEvents[1], {
    id: `event-wallet-${id}`, direction: 'outbound', source_team: 'team9', target_team: 'team5', event_type: 'wallet.adjustment.posted', schema_version: '1.0',
    correlation_id: app.id, idempotency_key: `wallet-${id}`, occurred_at: at,
    payload: {
      correction_id: id, sequence: 2, original_type: 'top_up', original_id: app.id, original_created_at: at, original_amount_centavos: 100_000, original_notified_to_team5: false,
      direction: 'credit', amount_centavos: 4_000, net_before_centavos: -10_000, net_after_centavos: -6_000, effective_amount_centavos: 94_000,
      driver_id: DRIVER, currency: 'PHP', wallet_kind: 'prepaid_load', wallet_transaction_id: `ledger-${id}`, simulated: true,
    },
    simulated: true, provisional: true, status: 'queued', attempts: 0, created_at: at,
  })
  // Undo those and the records are the old ones: the top-up, the earned balance and everything else are untouched.
  const rest = structuredClone(after)
  rest.walletCorrections.length = rest.integrationEvents.length = 0
  rest.walletTransactions.length -= 2
  Object.assign(rest.driverWallets[1], before.driverWallets[1])
  assert.deepEqual(rest, before)
  assert.equal(after.driverWallets[1].earned_payout_centavos, 250_000)
})

test('no typed text reaches the Team 5 event, and a top-up itself still queues none', async () => {
  const app = await topped()
  assert.deepEqual(stored(app).integrationEvents, [])
  await app.wallet.recordCorrection(correction(app.id, { issue_reference: 'TYPED-ISSUE', reason: 'TYPED-REASON' }))
  const { integrationEvents } = stored(app)
  assert.equal(integrationEvents.length, 1)
  assert.doesNotMatch(JSON.stringify(integrationEvents), /TYPED|OR 1|Top-up reason/)
})

test('what is typed has to be complete: amount, direction, issue reference and reason', async () => {
  const app = await topped()
  const bad: [string, Partial<Record<keyof CorrectionRequest, unknown>>[]][] = [
    ['amount', [0, -0, -1, 0.5, 100.5, Number.NaN, Infinity, -Infinity, '500', null, undefined].map((amount_centavos) => ({ amount_centavos }))],
    ['direction', ['', 'Credit', 'reverse', null, undefined].map((direction) => ({ direction }))],
    ['issue_reference', ['', '  ', null, undefined, 5].map((issue_reference) => ({ issue_reference }))],
    ['reason', ['', '\n', null, undefined, 5].map((reason) => ({ reason }))],
  ]
  for (const [field, changes] of bad) for (const change of changes) await refused(app, { ...correction(app.id), ...change } as CorrectionRequest, 'invalid', field)
  assert.equal((await app.wallet.recordCorrection(correction(app.id, { amount_centavos: 1 }))).posted, true) // one centavo is the least
})

test('a correction never takes more than the load the driver has now, and is refused in full', async () => {
  const app = await topped(50_000, 'demo-driver-6') // ₱20.00 before, ₱520.00 now
  const { top_up_id: second } = await app.wallet.recordTopUp(topUp({ amount_centavos: 10_000, seen_top_ups: 1 })) // ₱620.00
  const trip = await app.dispatch.assign('demo-booking-4', 'demo-driver-6', 'demo-vehicle-1')
  for (const status of ['driver_en_route', 'arrived', 'passenger_onboard', 'in_progress'] as const) await app.dispatch.advance(trip, status)
  await app.dispatch.complete(trip, 99_999)
  await app.wallet.simulatePayment(trip)
  assert.equal((await app.wallet.settle(trip)).posted, true) // ₱24.00 is spent: ₱596.00
  await app.wallet.recordCorrection(correction(app.id, { amount_centavos: 50_000 })) // ₱96.00
  await refused(app, correction(second, { amount_centavos: 9_601, issue_reference: 'A-2' }), 'blocked', 'amount')
  await app.wallet.recordCorrection(correction(second, { amount_centavos: 9_600, issue_reference: 'A-2' }))
  assert.equal(loadOf(stored(app), 'demo-driver-6'), 0)
  await refused(app, correction(second, { amount_centavos: 1, issue_reference: 'A-3', seen_corrections: 1 }), 'blocked', 'amount')
})

test('a correction can leave a cash trip without load, and one that adds load lets it be settled, only when asked', async () => {
  const app = await topped(400, 'demo-driver-6') // ₱24.00, the fee of the trip
  const trip = await app.dispatch.assign('demo-booking-4', 'demo-driver-6', 'demo-vehicle-1')
  for (const status of ['driver_en_route', 'arrived', 'passenger_onboard', 'in_progress'] as const) await app.dispatch.advance(trip, status)
  await app.dispatch.complete(trip, 99_999)
  await app.wallet.simulatePayment(trip)
  await app.wallet.recordCorrection(correction(app.id, { amount_centavos: 1 }))
  assert.deepEqual(await app.wallet.settle(trip), { posted: false, state: 'insufficient_prepaid_load' })
  await app.wallet.recordCorrection(correction(app.id, { direction: 'credit', amount_centavos: 1, issue_reference: 'A-2', seen_corrections: 1 }))
  assert.equal(stored(app).tripSettlements.length, 0)
  assert.deepEqual(await app.wallet.settle(trip), { posted: true, state: 'settled' })
  const overview = (await app.wallet.getOverview()).wallets[5]
  assert.deepEqual([overview.prepaid_load_centavos, overview.settled_trips, overview.digital_share_centavos, overview.cash_share_centavos], [0, 1, 0, 13_600]) // no correction is an earning
  // Both kinds of outbound event are side by side, each with its own owner.
  assert.deepEqual(stored(app).integrationEvents.map((event) => event.event_type), ['payment.cash_collected', 'wallet.adjustment.posted', 'wallet.adjustment.posted', 'trip.settlement.posted'])
  const [row] = (await app.wallet.listCompletedTrips()).filter((candidate) => candidate.trip_id === trip)
  assert.equal(row.outbox_event?.event_type, 'trip.settlement.posted')
})

test('a settlement and a correction asked for at the same time: whichever is saved first, the other one sees it', async () => {
  // A fee of ₱24. With ₱74 of load, only one of the fee and −₱54 fits; with ₱23, the fee fits only after +₱1.
  const cases = [
    { amount: 5_400, direction: 'debit', change: 5_400, first: 'settlement', settled: true, corrected: false, load: 5_000 },
    { amount: 5_400, direction: 'debit', change: 5_400, first: 'correction', settled: false, corrected: true, load: 2_000 },
    { amount: 300, direction: 'credit', change: 100, first: 'settlement', settled: false, corrected: true, load: 2_400 },
    { amount: 300, direction: 'credit', change: 100, first: 'correction', settled: true, corrected: true, load: 0 },
  ] as const
  for (const { amount, direction, change, first, settled, corrected, load } of cases) {
    const name = `${direction}, ${first} first`
    const app = await topped(amount, 'demo-driver-6')
    const trip = await paidTrip(app)
    const before = stored(app)
    // Both are started before either has run. They run in the order in which they were started.
    const settle = () => app.open().wallet.settle(trip)
    const correct = () => app.open().wallet.recordCorrection(correction(app.id, { direction, amount_centavos: change })).catch((error: RecordsError) => [error.code, Object.keys(error.fields)])
    const [one, two] = first === 'settlement' ? [settle(), correct()] : [correct(), settle()]
    const [settlement, result] = first === 'settlement' ? [await one, await two] : [await two, await one]
    assert.deepEqual(settlement, settled ? { posted: true, state: 'settled' } : { posted: false, state: 'insufficient_prepaid_load' }, name)
    if (corrected) assert.equal((result as { posted: boolean }).posted, true, name)
    else assert.deepEqual(result, ['blocked', ['amount']], name)
    const after = stored(app)
    const added = [...(settled ? ['settlement'] : []), ...(corrected ? ['correction'] : [])]
    if (first === 'correction') added.reverse()
    assert.deepEqual(after.walletTransactions.slice(before.walletTransactions.length).map((entry) => (entry.transaction_type === 'cash_commission_debit' ? 'settlement' : 'correction')), added, name)
    assert.deepEqual([loadOf(after, 'demo-driver-6'), after.tripSettlements.length, after.walletCorrections.length, after.integrationEvents.length - before.integrationEvents.length],
      [load, Number(settled), Number(corrected), added.length], name)
  }
})

test('a driver of any status can be corrected, and stays as ineligible as before', async () => {
  for (const [id, status] of Object.entries({ 'demo-driver-10': 'suspended', 'demo-driver-11': 'inactive', 'demo-driver-12': 'disqualified' })) {
    const app = await topped(5_000, id)
    const driver = await app.drivers.get(id)
    const options = await app.dispatch.assignmentOptions('demo-booking-4')
    await app.wallet.recordCorrection(correction(app.id, { amount_centavos: 5_000 }))
    assert.deepEqual([driver!.status, await app.drivers.get(id), await app.dispatch.assignmentOptions('demo-booking-4')], [status, driver, options])
    await assert.rejects(app.drivers.remove(id), refuses('blocked')) // the load is zero again, but the history stays
  }
})

test('a load below zero: adding makes up for it first, and nothing can be taken away', () => {
  // Nothing that is built can cause such a balance, and saved records with one are still refused, so this is the function alone.
  const records = seedRecords(NOW)
  const { top_up_id: id } = postTopUp(records, topUp({ driver_id: DRIVER, amount_centavos: 100_000 }), NOW)
  const wallet = records.driverWallets[1]
  wallet.prepaid_load_centavos = -3_000
  assert.throws(() => postCorrection(records, correction(id, { amount_centavos: 1 }), NOW), refuses('blocked', 'amount'))
  postCorrection(records, correction(id, { direction: 'credit', amount_centavos: 10_000 }), NOW)
  assert.deepEqual([wallet.prepaid_load_centavos, records.walletTransactions.at(-1)!.balance_after_centavos], [7_000, 7_000])
})

// ---- What can be corrected, and how often ----

test('only a top-up can be corrected: no trip, settlement, ledger entry, opening balance or correction', async () => {
  const app = await topped()
  const trip = await app.dispatch.assign('demo-booking-10', DRIVER, 'demo-vehicle-1')
  for (const status of ['driver_en_route', 'arrived', 'passenger_onboard', 'in_progress'] as const) await app.dispatch.advance(trip, status)
  await app.dispatch.complete(trip, 99_999)
  await app.wallet.simulatePayment(trip)
  await app.wallet.settle(trip)
  const { correction_id } = await app.wallet.recordCorrection(correction(app.id))
  const records = stored(app)
  const ids = [
    trip, records.tripSettlements[0].id, correction_id, DRIVER, 'nothing', '', undefined, null,
    ...records.walletTransactions.map((entry) => entry.id), ...records.integrationEvents.map((event) => event.id), records.walletTopUps[0].request_id,
  ]
  for (const id of ids) await refused(app, correction(id as string, { issue_reference: 'A-2' }), 'not_found')
})

test('an issue is corrected once per driver, whatever its spelling or the top-up, also after it was undone', async () => {
  const app = await topped()
  const { top_up_id: second } = await app.wallet.recordTopUp(topUp({ driver_id: DRIVER, seen_top_ups: 1 }))
  const { top_up_id: other } = await app.wallet.recordTopUp(topUp({ driver_id: 'demo-driver-6' }))
  // A refused attempt does not use the reference up.
  await refused(app, correction(app.id, { amount_centavos: 100_001, issue_reference: 'Case 7' }), 'blocked', 'amount')
  await app.wallet.recordCorrection(correction(app.id, { issue_reference: 'Case 7' }))
  await app.wallet.recordCorrection(correction(app.id, { direction: 'credit', issue_reference: 'Undo of case 7', seen_corrections: 1 }))
  for (const issue_reference of ['Case 7', ' case   7 ', 'CASE\t7', '\ncAsE\u00a07\r\n', 'UNDO OF  CASE 7']) {
    for (const direction of ['debit', 'credit'] as const) {
      await refused(app, correction(app.id, { direction, issue_reference, seen_corrections: 2 }), 'invalid', 'issue_reference')
      await refused(app, correction(second, { direction, issue_reference }), 'invalid', 'issue_reference')
    }
  }
  assert.equal((await app.wallet.recordCorrection(correction(other, { issue_reference: 'case 7' }))).posted, true)
  assert.equal((await app.wallet.recordCorrection(correction(second, { issue_reference: 'Case 8' }))).posted, true)
})

test('the same request is recorded once, from one instance or several, at once or later', async () => {
  const app = await topped()
  const request = correction(app.id)
  const results = await Promise.all(Array.from({ length: 6 }, () => app.open().wallet.recordCorrection(request)))
  assert.deepEqual([results.filter((result) => result.posted).length, new Set(results.map((result) => result.correction_id)).size], [1, 1])
  const text = app.saved.get(RECORDS_KEY)
  assert.equal((await app.wallet.recordCorrection({ ...request, seen_corrections: 1 })).posted, false)
  assert.equal((await app.wallet.recordCorrection({ ...request, issue_reference: ' A-1 ', reason: ' Sample mistake ' })).posted, false)
  assert.equal(app.saved.get(RECORDS_KEY), text)
  assert.deepEqual([loadOf(stored(app)), stored(app).integrationEvents.length], [150_000, 1])
})

test('a request ID that was used cannot carry other details, and one that is missing or malformed is refused', async () => {
  const app = await topped()
  const { top_up_id: other } = await app.wallet.recordTopUp(topUp({ driver_id: 'demo-driver-6' }))
  const request = correction(app.id)
  await app.wallet.recordCorrection(request)
  for (const change of [{ amount_centavos: 30_001 }, { direction: 'credit' as const }, { issue_reference: 'A-2' }, { reason: 'Another' }, { top_up_id: other }]) {
    for (const seen_corrections of [0, 1]) await refused(app, { ...request, ...change, seen_corrections }, 'blocked')
  }
  for (const id of ['', 'x', `${newRequestId()} `, null, undefined]) await refused(app, correction(app.id, { request_id: id as string, issue_reference: 'A-2', seen_corrections: 1 }), 'invalid')
  // Top-ups and corrections share one set of request IDs.
  await refused(app, correction(app.id, { request_id: stored(app).walletTopUps[0].request_id, issue_reference: 'A-2', seen_corrections: 1 }), 'blocked')
  const text = app.saved.get(RECORDS_KEY)
  await assert.rejects(app.wallet.recordTopUp(topUp({ request_id: request.request_id })), refuses('blocked'))
  assert.equal(app.saved.get(RECORDS_KEY), text)
})

test('a second correction from a screen that did not know of the first is refused, and accepted once it does', async () => {
  const app = await topped()
  const requests = ['A-1', 'A-2'].map((issue_reference) => correction(app.id, { issue_reference }))
  const results = await Promise.allSettled(requests.map((request) => app.open().wallet.recordCorrection(request)))
  assert.deepEqual(results.map((result) => result.status).sort(), ['fulfilled', 'rejected'])
  const late = requests[results.findIndex((result) => result.status === 'rejected')]
  for (const seen of [0, 2, undefined, '1']) await refused(app, { ...late, seen_corrections: seen as number }, 'blocked')
  assert.equal((await app.wallet.recordCorrection({ ...late, seen_corrections: 1 })).posted, true)
  assert.equal(loadOf(stored(app)), 120_000)
})

// ---- Failures ----

test('a save that fails leaves everything unchanged, and the same request then works once', async () => {
  const app = await topped()
  const text = app.saved.get(RECORDS_KEY)
  const request = correction(app.id)
  app.fail.write = true
  for (let n = 0; n < 3; n += 1) await assert.rejects(app.wallet.recordCorrection(request), refuses('storage'))
  assert.equal(app.saved.get(RECORDS_KEY), text)
  app.fail.write = false
  assert.deepEqual([(await app.wallet.recordCorrection(request)).posted, (await app.wallet.recordCorrection(request)).posted], [true, false])
})

test('a correction that stops halfway, or lacks one of its four parts, is not saved', async () => {
  const app = await topped()
  const text = app.saved.get(RECORDS_KEY)
  const store = createRecordsStore(app.documents, app.store, () => NOW)
  const parts = (r: DemoRecords) => [loadOf(r), r.walletTransactions.length, r.integrationEvents.length, r.walletCorrections.length]
  // Each stop comes after the parts before it.
  for (const [list, reached] of [['walletTransactions', [150_000, 47, 0, 0]], ['integrationEvents', [150_000, 48, 0, 0]], ['walletCorrections', [150_000, 48, 1, 0]]] as const) {
    let halfway: number[] = []
    await assert.rejects(store.update((records) => {
      Object.defineProperty(records[list], 'push', { value: () => { halfway = parts(records); throw new Error('stopped') } })
      postCorrection(records, correction(app.id), NOW)
    }), /stopped/)
    assert.deepEqual([halfway, app.saved.get(RECORDS_KEY)], [[...reached], text], list)
  }
  for (const undo of [
    (r: DemoRecords) => { r.walletCorrections.pop() }, (r: DemoRecords) => { r.walletTransactions.pop() }, (r: DemoRecords) => { r.integrationEvents.pop() },
    (r: DemoRecords) => { r.driverWallets[1].prepaid_load_centavos = 180_000 },
  ]) {
    await assert.rejects(store.update((records) => { postCorrection(records, correction(app.id), NOW); undo(records) }), refuses('blocked'))
    assert.equal(app.saved.get(RECORDS_KEY), text)
  }
})

test('the role is checked again when the correction is written', async () => {
  const app = await topped()
  const text = app.saved.get(RECORDS_KEY)
  const waiting = app.wallet.recordCorrection(correction(app.id)) // passed the first check, and waits for its transaction
  app.session.role = 'operational_dispatcher'
  await assert.rejects(waiting, refuses('forbidden'))
  assert.equal(app.saved.get(RECORDS_KEY), text)
})

test('a correction is never dated before the top-up or the last correction; the same moment is allowed', async () => {
  const backing = memory()
  let minute = 10
  const app = createRecords(createRecordsStore(backing.documents, backing.store, () => NOW), () => 'administrator', () => new Date(NOW.getTime() + minute * 60_000))
  const { top_up_id: id } = await app.wallet.recordTopUp(topUp({ driver_id: DRIVER }))
  minute = 9
  await assert.rejects(app.wallet.recordCorrection(correction(id)), (error: Error) => refuses('blocked')(error) && /clock/.test(error.message))
  minute = 20
  await app.wallet.recordCorrection(correction(id, { amount_centavos: 1 }))
  const { driverWallets } = JSON.parse(backing.saved.get(RECORDS_KEY)!).data as DemoRecords
  assert.equal(driverWallets[1].updated_at, new Date(NOW.getTime() + 20 * 60_000).toISOString())
  minute = 15
  await assert.rejects(app.wallet.recordCorrection(correction(id, { amount_centavos: 1, issue_reference: 'A-2', seen_corrections: 1 })), /clock/)
  minute = 20
  assert.equal((await app.wallet.recordCorrection(correction(id, { amount_centavos: 1, issue_reference: 'A-2', seen_corrections: 1 }))).posted, true)
})

// ---- What can never be altered ----

/** Valid records: two top-ups of one driver with two corrections and one, and one of another driver with one. */
function withCorrections() {
  const records = seedRecords(NOW)
  const a = postTopUp(records, topUp({ driver_id: DRIVER, amount_centavos: 100_000 }), NOW).top_up_id
  const b = postTopUp(records, topUp({ driver_id: DRIVER, amount_centavos: 100_000, seen_top_ups: 1 }), NOW).top_up_id
  const c = postTopUp(records, topUp({ driver_id: 'demo-driver-6' }), NOW).top_up_id
  postCorrection(records, correction(a, { issue_reference: 'A-1', amount_centavos: 60_000 }), NOW)
  postCorrection(records, correction(a, { issue_reference: 'A-2', direction: 'credit', amount_centavos: 10_000, seen_corrections: 1 }), NOW)
  postCorrection(records, correction(b, { issue_reference: 'A-3', amount_centavos: 5_000 }), NOW)
  postCorrection(records, correction(c, { issue_reference: 'A-1' }), NOW)
  return records
}
const FIRST = 49 // the ledger entry of the first correction: 46 opening entries and 3 top-ups come before it

test('saved corrections, entries, events and balances that do not agree count as damaged', () => {
  assert.ok(isDemoRecords(withCorrections()))
  const entry = (r: DemoRecords, index = 0) => r.walletTransactions[FIRST + index]
  const payload = (r: DemoRecords, index = 0) => (r.integrationEvents[index] as { payload: Record<string, unknown> }).payload
  const broken: Record<string, (r: DemoRecords) => unknown> = {
    'list missing': (r) => { delete (r as Partial<DemoRecords>).walletCorrections },
    'not a record': (r) => { r.walletCorrections[0] = null as never },
    'top-up missing': (r) => { r.walletCorrections[3].top_up_id = 'top-up-x' },
    'record without its entry': (r) => { r.walletTransactions.pop(); r.driverWallets[5].prepaid_load_centavos = 52_000 },
    'record without its event': (r) => { r.integrationEvents.pop() },
    'entry and event without their record': (r) => { r.walletCorrections.pop() },
    'event of an unknown type': (r) => { r.integrationEvents.push({ ...r.integrationEvents[0], id: 'event-x', idempotency_key: 'x', event_type: 'wallet.other' } as never) },
    'event marked as received': (r) => { (r.integrationEvents[0] as { direction: string }).direction = 'inbound' },
    'event marked as sent': (r) => { (r.integrationEvents[0] as { status: string }).status = 'delivered' },
    'event not provisional': (r) => { (r.integrationEvents[0] as { provisional: boolean }).provisional = false },
    'event that claims Team 5 knew the top-up': (r) => { payload(r).original_notified_to_team5 = true },
    'event with another net': (r) => { payload(r, 1).net_before_centavos = 0 },
    'event with another effective amount': (r) => { payload(r).effective_amount_centavos = 1 },
    'other sequence': (r) => { r.walletCorrections[1].sequence = 1 },
    'earlier correction not named': (r) => { r.walletCorrections[1].prior_correction_ids = [] },
    'other original entry': (r) => { r.walletCorrections[0].original_wallet_transaction_id = r.walletTopUps[1].wallet_transaction_id },
    'other driver': (r) => { r.walletCorrections[0].driver_id = 'demo-driver-6' },
    'other amount': (r) => { r.walletCorrections[0].amount_centavos += 1 },
    'other direction': (r) => { r.walletCorrections[0].direction = 'credit' },
    'reason not trimmed': (r) => { r.walletCorrections[0].reason += ' ' },
    'no reason': (r) => { r.walletCorrections[0].reason = '' },
    'issue reference not tidy': (r) => { r.walletCorrections[0].issue_reference = 'A-1 ' },
    'issue reference missing': (r) => { r.walletCorrections[0].issue_reference = '' },
    'other actor': (r) => { r.walletCorrections[0].recorded_by = 'store_keeper' as 'administrator' },
    'not simulated': (r) => { r.walletCorrections[0].simulated = false as true },
    'extra field': (r) => { Object.assign(r.walletCorrections[0], { paid: true }) },
    'entry linked to a trip': (r) => { entry(r).trip_id = r.trips[0].id },
    'entry passed off as a settlement': (r) => { entry(r).transaction_type = 'cash_commission_debit' },
    'entry of a type that is not built': (r) => { entry(r).transaction_type = 'administrative_adjustment' as never },
    'entry with other words': (r) => { entry(r).description = 'Paid' },
    'records in another order': (r) => { r.walletCorrections.reverse() },
    'balance not updated': (r) => { r.driverWallets[1].prepaid_load_centavos += 1 },
  }
  for (const [name, change] of Object.entries(broken)) {
    const records = withCorrections()
    change(records)
    assert.equal(isDemoRecords(records), false, name)
  }
})

test('limits, issue references, request IDs and times are each checked on their own when saved corrections are read', () => {
  const build = (rows: { topUp: number; change?: Partial<CorrectionRequest> }[]) => {
    const records = seedRecords(NOW)
    for (const [driver_id, seen_top_ups] of [[DRIVER, 0], [DRIVER, 1], ['demo-driver-6', 0]] as const) postTopUp(records, topUp({ driver_id, amount_centavos: 100_000, seen_top_ups }), NOW)
    rows.forEach(({ topUp: target, change }, index) => {
      const { id } = records.walletTopUps[target]
      const seen_corrections = records.walletCorrections.filter((row) => row.top_up_id === id).length
      postCorrection(records, correction(id, { issue_reference: `N-${index}`, amount_centavos: 1_000, seen_corrections, ...change }), NOW)
    })
    return records
  }
  const rows = [{ topUp: 0 }, { topUp: 1 }, { topUp: 0 }, { topUp: 2 }]
  assert.equal(correctionsAgree(build(rows)), true)
  const changed = (change: (r: ReturnType<typeof build>) => unknown) => { const records = build(rows); change(records); return correctionsAgree(records) }

  // Issue references: they are in the record only, so changing one leaves entry and event right.
  assert.equal(changed((r) => { r.walletCorrections[1].issue_reference = 'n-0' }), false) // through another top-up of the driver
  assert.equal(changed((r) => { r.walletCorrections[3].issue_reference = 'n-0' }), true) // another driver
  // Request IDs: one that a top-up has.
  const used = build([{ topUp: 0 }])
  assert.equal(correctionsAgree({ ...used, walletTopUps: used.walletTopUps.map((row, index) => (index === 2 ? { ...row, request_id: used.walletCorrections[0].request_id } : row)) }), false)
  // The limit at each turn: +₱600, +₱600 and −₱600 on ₱1,000.00 end within it, but the second step does not.
  const path = build([{ topUp: 0, change: { direction: 'credit', amount_centavos: 60_000 } }, { topUp: 0, change: { direction: 'credit', amount_centavos: 40_000 } }, { topUp: 0, change: { amount_centavos: 60_000 } }])
  assert.equal(correctionsAgree(path), true)
  path.walletCorrections[1].amount_centavos = path.walletTransactions[FIRST + 1].amount_centavos = 60_000
  const payloads = path.integrationEvents.map((event) => event.payload)
  Object.assign(payloads[1], { amount_centavos: 60_000, net_after_centavos: 120_000, effective_amount_centavos: 220_000 })
  Object.assign(payloads[2], { net_before_centavos: 120_000, net_after_centavos: 60_000, effective_amount_centavos: 160_000 })
  assert.equal(correctionsAgree(path), false)
  // Times: a correction before its top-up, and one before the correction before it.
  const date = (r: ReturnType<typeof build>, index: number, at: string) => {
    r.walletCorrections[index].created_at = r.walletTransactions[FIRST + index].created_at = at
    Object.assign(r.integrationEvents[index], { created_at: at, occurred_at: at })
  }
  const move = (r: ReturnType<typeof build>, index: number, minutes: number) => date(r, index, new Date(NOW.getTime() + minutes * 60_000).toISOString())
  assert.equal(changed((r) => { move(r, 2, 5) }), true, 'the helper keeps everything else consistent')
  assert.equal(changed((r) => { move(r, 0, -1) }), false)
  assert.equal(changed((r) => { move(r, 0, 5) }), false) // the third one is of the same top-up, and earlier
  assert.equal(changed((r) => { move(r, 1, 5) }), true) // of another top-up
  // Formats, changed everywhere at once so that all parts still agree.
  for (const at of ['2099-01-01', 'later']) assert.equal(changed((r) => { date(r, 3, at) }), false, at)
  const renamed = (id: string) => { const records = build(rows); return JSON.parse(JSON.stringify(records).replaceAll(records.walletCorrections[3].request_id, id)) as DemoRecords }
  assert.deepEqual([renamed(newRequestId()), renamed('x')].map(correctionsAgree), [true, false])
})

/** Everything but the corrections agrees, so only their check can refuse. */
const othersAgree = (r: DemoRecords) => ledgerAgrees(r.driverWallets, r.walletTransactions) && topUpsAgree(r) && settlementsAgree(r) && reversalsAgree(r)

test('an entry of a correction comes after the entry of its top-up, by position: anywhere earlier is damaged, also with exact balances and later times', async () => {
  // One top-up only: the entries of several top-ups, and of several corrections, also have to keep the order of their records,
  // which would refuse some of these by itself.
  for (const direction of ['debit', 'credit'] as const) {
    const backing = memory()
    let minute = 0
    const clock = () => new Date(NOW.getTime() + (minute += 1) * 60_000) // a later time at every step
    const app = { ...createRecords(createRecordsStore(backing.documents, backing.store, clock), () => 'administrator', clock), ...backing }
    const { top_up_id: id } = await app.wallet.recordTopUp(topUp({ driver_id: DRIVER, amount_centavos: 100_000 }))
    await app.wallet.recordCorrection(correction(id, { direction, amount_centavos: 30_000 }))
    assert.ok(isDemoRecords(stored(app)), `${direction}: one partial correction, as recorded`)
    await app.wallet.recordCorrection(correction(id, { direction, amount_centavos: 20_000, issue_reference: 'A-2', seen_corrections: 1 }))
    const valid = stored(app)
    assert.ok(isDemoRecords(valid), `${direction}: two partial corrections, as recorded`)
    const original = valid.walletTopUps[0].wallet_transaction_id
    const [first, second] = valid.walletCorrections.map((row) => row.wallet_transaction_id)
    const opening = valid.walletTransactions.findLast((row) => row.driver_id === DRIVER && row.wallet_kind === 'prepaid_load' && row.transaction_type === 'opening_balance')!.id
    const early: Record<string, (r: DemoRecords) => void> = {
      'directly before the top-up': (r) => moveEntry(r, first, (rest) => at(rest, original)),
      'directly after the opening balance': (r) => moveEntry(r, first, (rest) => at(rest, opening) + 1),
      'both directly after the opening balance': (r) => { moveEntry(r, second, (rest) => at(rest, opening) + 1); moveEntry(r, first, (rest) => at(rest, opening) + 1) },
      'the top-up moved to the end': (r) => moveEntry(r, original, (rest) => rest.length),
      'the top-up moved between the two': (r) => moveEntry(r, original, (rest) => at(rest, first) + 1),
    }
    for (const [name, change] of Object.entries(early)) {
      const records = structuredClone(valid)
      change(records)
      const label = `${direction}: ${name}`
      // Records, amounts, times, balances and the order of the corrections themselves all agree. The position is what is wrong.
      assert.ok(othersAgree(records) && records.walletTransactions.every((row) => row.balance_after_centavos >= 0), label)
      assert.equal(correctionsAgree(records), false, label)
      await staysDamaged(records, label)
      // Nor can any code save it over good records.
      const saved = app.saved.get(RECORDS_KEY)
      await assert.rejects(createRecordsStore(app.documents, app.store, clock).update(change), refuses('blocked'), label)
      assert.equal(app.saved.get(RECORDS_KEY), saved, label)
    }
  }
})

test('partial and full corrections in the order they were recorded stay valid, with the top-up of another driver between them', async () => {
  const app = await topped()
  await app.wallet.recordCorrection(correction(app.id, { amount_centavos: 40_000 }))
  const { top_up_id: other } = await app.wallet.recordTopUp(topUp({ driver_id: 'demo-driver-6' }))
  await app.wallet.recordCorrection(correction(app.id, { amount_centavos: 60_000, issue_reference: 'A-2', seen_corrections: 1 }))
  await app.wallet.recordCorrection(correction(other, { direction: 'credit', amount_centavos: 50_000 }))
  const records = stored(app)
  assert.deepEqual([isDemoRecords(records), net(records, app.id), net(records, other), loadOf(records)], [true, -100_000, 50_000, 80_000])
  assert.equal((await app.open().wallet.getOverview()).ledger.length, records.walletTransactions.length)
  // An entry of another top-up standing before is not enough.
  moveEntry(records, records.walletTopUps[1].wallet_transaction_id, (rest) => rest.length)
  assert.deepEqual([othersAgree(records), correctionsAgree(records)], [true, false])
})

test('a change that adds a top-up and its correction, but their entries the wrong way round, is not saved', async () => {
  // Only added entries, so `permanent` has nothing to say here: the position has to be refused by itself.
  for (const direction of ['debit', 'credit'] as const) {
    const app = await topped()
    const text = app.saved.get(RECORDS_KEY)
    const store = createRecordsStore(app.documents, app.store, () => NOW)
    const both = (swap: boolean) => (records: DemoRecords) => {
      const before = structuredClone(records)
      const { top_up_id: id } = postTopUp(records, topUp({ driver_id: DRIVER, seen_top_ups: 1 }), NOW)
      postCorrection(records, correction(id, { direction }), NOW)
      if (swap) moveEntry(records, records.walletTransactions.at(-1)!.id, (rest) => rest.length - 1)
      assert.equal(permanent(records, before), permanent(before))
    }
    await assert.rejects(store.update(both(true)), refuses('blocked'), direction)
    assert.equal(app.saved.get(RECORDS_KEY), text)
    await store.update(both(false))
    assert.equal(stored(app).walletCorrections.length, 1)
  }
})

test('an entry of a correction, and the entry of its top-up, are each there once and belong together', async () => {
  const valid = withCorrections() // two of the first top-up of the driver, one of the second, and one of another driver
  const [own, second, another] = valid.walletTopUps.map((row) => row.wallet_transaction_id)
  const entry = (r: DemoRecords, id: string) => r.walletTransactions.find((row) => row.id === id)!
  const book = (r: DemoRecords, row: WalletTransaction, sign: 1 | -1) => {
    r.driverWallets.find((wallet) => wallet.driver_id === row.driver_id)!.prepaid_load_centavos += sign * (row.direction === 'credit' ? row.amount_centavos : -row.amount_centavos)
    replay(r)
  }
  const remove = (r: DemoRecords, id: string) => book(r, r.walletTransactions.splice(at(r.walletTransactions, id), 1)[0], -1)
  const add = (r: DemoRecords, row: WalletTransaction) => { r.walletTransactions.push(row); book(r, row, 1) }
  const firstEntry = valid.walletCorrections[0].wallet_transaction_id
  // Top-ups and settlements are right here, so only the check of the corrections can refuse these.
  const mismatched: Record<string, (r: DemoRecords) => unknown> = {
    'the entry of another top-up of the driver': (r) => { r.walletCorrections[0].original_wallet_transaction_id = second },
    'the entry of a top-up of another driver': (r) => { r.walletCorrections[0].original_wallet_transaction_id = another },
    'another top-up and its entry': (r) => Object.assign(r.walletCorrections[0], { top_up_id: r.walletTopUps[1].id, original_wallet_transaction_id: second }),
    'an entry that does not exist': (r) => { r.walletCorrections[0].original_wallet_transaction_id = 'ledger-x' },
    'the entry of the correction itself': (r) => { r.walletCorrections[0].original_wallet_transaction_id = firstEntry },
    'no entry': (r) => { r.walletCorrections[0].original_wallet_transaction_id = null as never },
    'two corrections with one entry': (r) => { r.walletCorrections[1].wallet_transaction_id = firstEntry },
    'entries of two corrections exchanged': (r) => {
      const [a, b] = r.walletCorrections
      ;[a.wallet_transaction_id, b.wallet_transaction_id] = [b.wallet_transaction_id, a.wallet_transaction_id]
    },
    'entry of a correction missing': (r) => remove(r, valid.walletCorrections[2].wallet_transaction_id),
    'entry of a correction twice, other ID': (r) => add(r, { ...entry(r, firstEntry), id: 'ledger-x' }),
  }
  for (const [name, change] of Object.entries(mismatched)) {
    const records = structuredClone(valid)
    change(records)
    assert.deepEqual([othersAgree(records), correctionsAgree(records)], [true, false], name)
    await staysDamaged(records, name)
  }
  const broken: Record<string, (r: DemoRecords) => unknown> = {
    'entry of the top-up missing': (r) => remove(r, own),
    'entry of the top-up twice, same ID': (r) => add(r, { ...entry(r, own) }),
    'entry of the top-up twice, other ID': (r) => add(r, { ...entry(r, own), id: 'ledger-x' }),
    'entry of a correction twice, same ID': (r) => add(r, { ...entry(r, firstEntry) }),
  }
  for (const [name, change] of Object.entries(broken)) {
    const records = structuredClone(valid)
    change(records)
    assert.ok(ledgerAgrees(records.driverWallets, records.walletTransactions), name) // the balances are right, so they cannot be the reason
    await staysDamaged(records, name)
  }
  // The check of the corrections finds a missing entry of the top-up by itself too.
  for (const id of [own, another]) {
    const records = structuredClone(valid)
    remove(records, id)
    assert.equal(correctionsAgree(records), false)
  }
})

test('no code can change, remove, reorder or replace a saved correction or the top-up it corrects, even consistently', async () => {
  const app = await topped()
  await app.wallet.recordCorrection(correction(app.id))
  await app.wallet.recordCorrection(correction(app.id, { issue_reference: 'A-2', seen_corrections: 1 }))
  const store = createRecordsStore(app.documents, app.store, () => NOW)
  const text = app.saved.get(RECORDS_KEY)
  const pop = (r: DemoRecords) => { r.walletCorrections.pop(); r.walletTransactions.pop(); r.integrationEvents.pop(); r.driverWallets[1].prepaid_load_centavos += 30_000 }
  const changes: Record<string, (r: DemoRecords) => unknown> = {
    reason: (r) => { r.walletCorrections[0].reason = 'Edited' },
    'issue reference': (r) => { r.walletCorrections[0].issue_reference = 'Edited' },
    'reason of the top-up': (r) => { r.walletTopUps[0].reason = 'Edited' },
    removed: pop,
    replaced: (r) => { pop(r); postCorrection(r, correction(app.id, { issue_reference: 'A-3', seen_corrections: 1 }), NOW) },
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
  for (const change of [(r: DemoRecords) => { r.walletCorrections.pop() }, (r: DemoRecords) => { r.walletCorrections.reverse() }]) {
    const copy = structuredClone(records)
    change(copy)
    assert.notEqual(permanent(copy, records), permanent(records))
  }
  const added = structuredClone(records)
  postCorrection(added, correction(app.id, { issue_reference: 'A-3', amount_centavos: 1, seen_corrections: 2 }), NOW)
  assert.equal(permanent(added, records), permanent(records)) // adding is allowed
})

test('a reset starts without corrections and keeps the old ones in a copy', async () => {
  const app = await topped()
  await app.drivers.create(driverInput())
  await app.wallet.recordCorrection(correction(app.id))
  const text = app.saved.get(RECORDS_KEY)
  await app.reset()
  assert.deepEqual([stored(app).walletCorrections, stored(app).walletTopUps, app.saved.get('records.reset-1')], [[], [], text])
})
