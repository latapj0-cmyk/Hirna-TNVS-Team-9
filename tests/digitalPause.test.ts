// Review evidence for the digital booking hold (000011) on a local replica of the live project. Not a test of
// the hosted project. "Existing" bookings mirror the two live ones; they carry no personal data.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDatabase, type TestDb } from './support/db.ts'
import { liveState, migration, MIGRATIONS, ROLES, rollback, testHelpers, usersSql, type Role } from './support/liveReplica.ts'

type Fixture = { booking_id: string; external_id: string; driver_id: string; vehicle_id: string }
type Who = Role | 'service_role' | 'anon'
const HELD = /on hold until its digital payment is confirmed/
const ALONE = [MIGRATIONS.digitalPause]
const FULL = Object.values(MIGRATIONS)

/** Bookings made by `fixture` before `apply()` predate the pause: the helpers load before the migrations. */
async function setup(names: string[]) {
  const db: TestDb = await createDatabase()
  for (const sql of liveState()) await db.exec(sql)
  await db.exec(testHelpers)
  await db.exec(usersSql())
  const rows = async (sql: string) => (await db.query<Record<string, string>>(sql)).rows
  const one = async (sql: string) => (await rows(sql))[0]
  const ids: Record<string, string> = {}
  for (const role of ROLES) ids[role] = (await one(`select id from public.profiles where role = '${role}'`)).id
  const fixture = async (method: string, fare = 100, service = 'city_ride') =>
    (await one(`select * from public.test_new_booking('${method}', ${fare}, '${service}')`)) as Fixture
  /** The two bookings observed on the live project. */
  const existing = async () => {
    const gcash = await fixture('gcash', 1250, 'airport_transfer')
    await db.exec(`update public.bookings set status = 'queued' where id = '${gcash.booking_id}'`)
    return { gcash, card: await fixture('card', 350) }
  }
  const apply = async () => { for (const name of names) await db.exec(migration(name)) }
  async function as(who: Who, sql: string) {
    const role = who === 'service_role' || who === 'anon' ? who : 'authenticated'
    await db.exec(`set test.uid = '${ids[who] ?? ''}'; set role ${role};`)
    try {
      return await rows(sql)
    } finally {
      await db.exec('reset role; reset test.uid;')
    }
  }
  const call = async (who: Who, expression: string) => (await as(who, `select ${expression} as result`))[0].result
  const assign = (f: Fixture, who: Who = 'operational_dispatcher') =>
    call(who, `public.assign_booking('${f.booking_id}', '${f.driver_id}', '${f.vehicle_id}')`)
  const confirm = (f: Fixture, amount: number | string, ref: string, currency = 'PHP') => call('service_role',
    `public.record_team10_payment_confirmation('${f.external_id}', ${amount}, '${currency}', '${ref}', 'idem-${ref}', now())`)
  const convert = (f: Fixture, who: Who = 'administrator', reason = 'Passenger agreed to pay cash', evidence = 'CS-123') =>
    call(who, `public.convert_booking_to_cash('${f.booking_id}', '${reason}', '${evidence}')`)
  const money = (f: Fixture) => one(`select earned_payout_balance::text as earned, prepaid_load_balance::text as load,
    (select count(*) from public.wallet_transactions w where w.driver_id = d.driver_id)::text as entries
    from public.driver_wallets d where driver_id = '${f.driver_id}'`)
  const records = () => rows(`select 'booking' as kind, id::text, payment_method::text as method, status::text, quoted_fare::text as amount
      from public.bookings union all
    select 'settlement', id::text, payment_method::text, '', gross_fare::text from public.trip_settlements order by 1, 2`)
  const complete = async (trip: string, end = 1005) => {
    await call('operational_dispatcher', `public.advance_trip_status('${trip}', 'in_progress')`)
    return call('operational_dispatcher', `public.complete_trip('${trip}', ${end})`)
  }
  return { db, rows, one, fixture, existing, apply, as, call, assign, confirm, convert, money, records, complete }
}

test('existing GCash and card bookings are held, unchanged, and nothing is marked paid', async () => {
  const t = await setup(ALONE)
  try {
    const { gcash, card } = await t.existing()
    const before = await t.records()
    await t.apply()
    assert.deepEqual(await t.records(), before)
    for (const f of [gcash, card]) {
      for (const who of ['operational_dispatcher', 'administrator'] as const) await assert.rejects(t.assign(f, who), HELD)
      assert.equal((await t.one(`select status::text from public.vehicles where id = '${f.vehicle_id}'`)).status, 'available')
    }
    assert.deepEqual(await t.records(), before)
    assert.equal((await t.rows('select * from public.trips')).length, 0)
  } finally {
    await t.db.close()
  }
})

test('new GCash, Maya and card bookings are accepted but cannot be assigned; cash can', async () => {
  const t = await setup(ALONE)
  try {
    await t.apply()
    for (const method of ['gcash', 'maya', 'card']) {
      const f = await t.fixture(method) // booking creation is not blocked
      await assert.rejects(t.assign(f), HELD, method)
    }
    const cash = await t.fixture('cash')
    const trip = await t.assign(cash)
    await t.call('operational_dispatcher', `public.advance_trip_status('${trip}', 'in_progress')`)
    await t.call('operational_dispatcher', `public.complete_trip_and_settle('${trip}', 100, 1005, 'cash-1')`)
    assert.equal((await t.money(cash)).entries, '1')
  } finally {
    await t.db.close()
  }
})

test('unauthorized assignment is refused, and the hold also applies to direct writes', async () => {
  const t = await setup(ALONE)
  try {
    await t.apply()
    const cash = await t.fixture('cash')
    const held = await t.fixture('gcash')
    for (const who of ['store_keeper', 'fleet_auditor'] as const) await assert.rejects(t.assign(cash, who), /Not authorized/)
    await assert.rejects(t.assign(cash, 'anon'), /permission denied/)
    const insert = (f: Fixture, method: string) => `insert into public.trips (booking_id, driver_id, vehicle_id, payment_method)
      values ('${f.booking_id}', '${f.driver_id}', '${f.vehicle_id}', '${method}')`
    await assert.rejects(t.as('administrator', insert(cash, 'cash')), /row-level security/)
    await assert.rejects(t.as('service_role', insert(held, 'gcash')), /permission denied|on hold/)
    // The database owner is refused too, even when claiming the trip is cash.
    for (const method of ['gcash', 'cash']) await assert.rejects(t.db.exec(insert(held, method)), HELD)
    const trip = await t.assign(cash)
    await assert.rejects(t.db.exec(`update public.trips set booking_id = '${held.booking_id}' where id = '${trip}'`), HELD)
  } finally {
    await t.db.close()
  }
})

test('unauthorized settlement is refused and no wallet changes', async () => {
  const t = await setup(ALONE)
  try {
    const f = await t.fixture('gcash')
    await t.apply()
    // A trip that got in despite the hold (owner with the trigger off), to reach the settlement guard.
    await t.db.exec('alter table public.trips disable trigger trips_refuse_held_digital')
    const { id: trip } = await t.one(`insert into public.trips (booking_id, driver_id, vehicle_id, payment_method, status, driver_share_rate, start_odometer_km)
      values ('${f.booking_id}', '${f.driver_id}', '${f.vehicle_id}', 'gcash', 'in_progress', 0.85, 1000) returning id`)
    await t.db.exec('alter table public.trips enable trigger trips_refuse_held_digital')
    const before = await t.money(f)
    const settle = `public.complete_trip_and_settle('${trip}', 100, 1005, 'k')`
    for (const who of ['operational_dispatcher', 'administrator'] as const) {
      await assert.rejects(t.call(who, settle), /digital payment is not confirmed/)
    }
    for (const who of ['store_keeper', 'fleet_auditor'] as const) await assert.rejects(t.call(who, settle), /Not authorized/)
    for (const who of ['anon', 'service_role'] as const) await assert.rejects(t.call(who, settle), /permission denied/)
    await assert.rejects(t.db.exec(`insert into public.trip_settlements (trip_id, gross_fare, driver_net_share, platform_fee, payment_method)
      values ('${trip}', 100, 85, 15, 'gcash')`), /digital payment is not confirmed/)
    await t.as('administrator', 'update public.driver_wallets set earned_payout_balance = 9999') // no write policy: no rows
    await assert.rejects(t.as('administrator', `insert into public.wallet_transactions (driver_id, wallet_kind, transaction_type, amount, balance_after, description)
      values ('${f.driver_id}', 'earned_payout', 'trip_credit', 1, 1, 'x')`), /row-level security/)
    assert.deepEqual(await t.money(f), before)
    assert.equal((await t.rows('select * from public.integration_logs')).length, 0)
  } finally {
    await t.db.close()
  }
})

test('only the server role can record a payment confirmation', async () => {
  const t = await setup(FULL)
  try {
    await t.apply()
    const f = await t.fixture('gcash')
    const record = `public.record_team10_payment_confirmation('${f.external_id}', 100, 'PHP', 'R', 'i', now())`
    for (const who of [...ROLES, 'anon'] as const) await assert.rejects(t.call(who, record), /permission denied/, who)
    await assert.rejects(t.as('administrator', `insert into public.booking_payment_confirmations (booking_id, amount, provider_reference, confirmed_at, integration_log_id)
      values ('${f.booking_id}', 100, 'R', now(), gen_random_uuid())`), /permission denied/)
    await assert.rejects(t.assign(f), HELD)
  } finally {
    await t.db.close()
  }
})

test('invalid or wrong amounts never release a booking', async () => {
  const t = await setup(FULL)
  try {
    await t.apply()
    const f = await t.fixture('maya')
    for (const amount of [-1, 100.001, 'null']) await assert.rejects(t.confirm(f, amount, 'R'), /Invalid amount/, String(amount))
    await assert.rejects(t.confirm(f, 100, 'R', 'USD'), /Only PHP/)
    assert.equal(await t.confirm(f, 99.99, 'R-short'), 'awaiting_trip')
    await assert.rejects(t.assign(f), HELD)
    await assert.rejects(t.confirm(f, 100, 'R-second'), /different payment is already confirmed/)
    await assert.rejects(t.convert(f), /already confirmed/)
  } finally {
    await t.db.close()
  }
})

test('a metered fare is unknown before the ride, so a confirmation of the quote does not release it', async () => {
  const t = await setup(FULL)
  try {
    await t.apply()
    const f = await t.fixture('gcash', 200, 'metered_taxi')
    assert.equal(await t.confirm(f, 200, 'R-meter'), 'awaiting_trip')
    await assert.rejects(t.assign(f), HELD)
  } finally {
    await t.db.close()
  }
})

test('an exact confirmation releases the booking, and repeats credit the driver once', async () => {
  const t = await setup(FULL)
  try {
    const { gcash } = await t.existing()
    await t.apply()
    assert.equal(await t.confirm(gcash, 1250, 'R1'), 'awaiting_trip')
    assert.equal(await t.confirm(gcash, 1250, 'R1'), 'awaiting_trip')
    const trip = String(await t.assign(gcash))
    assert.equal(await t.confirm(gcash, 1250, 'R1'), 'not_completed')
    assert.equal(await t.complete(trip), 'settled')
    const after = await t.money(gcash)
    assert.equal(await t.confirm(gcash, 1250, 'R1'), 'settled')
    assert.deepEqual(await t.money(gcash), after)
    assert.equal(after.entries, '1')
    assert.equal((await t.rows('select * from public.trip_settlements')).length, 1)
    assert.equal((await t.rows('select * from public.booking_payment_confirmations')).length, 1)
  } finally {
    await t.db.close()
  }
})

test('a fare adjusted after confirmation completes the ride without crediting or stranding the driver', async () => {
  const t = await setup(FULL)
  try {
    await t.apply()
    const f = await t.fixture('gcash', 300)
    await t.confirm(f, 300, 'R')
    const trip = String(await t.assign(f))
    await t.call('administrator', `public.adjust_trip_fare('${trip}', 320, 'Toll added')`)
    const before = await t.money(f)
    assert.equal(await t.complete(trip), 'payment_mismatch')
    assert.deepEqual(await t.money(f), before)
    const next = await t.fixture('cash')
    await t.assign({ ...next, driver_id: f.driver_id })
  } finally {
    await t.db.close()
  }
})

test('only an administrator with a reason and evidence converts to cash, and a later digital confirmation is refused', async () => {
  const t = await setup(FULL)
  try {
    const { card } = await t.existing()
    await t.apply()
    for (const who of ['operational_dispatcher', 'store_keeper', 'fleet_auditor'] as const) {
      await assert.rejects(t.convert(card, who), /Not authorized/)
    }
    await assert.rejects(t.convert(card, 'anon'), /permission denied/)
    await assert.rejects(t.convert(card, 'service_role'), /permission denied/)
    await assert.rejects(t.convert(card, 'administrator', ' '), /required/)
    await assert.rejects(t.convert(card, 'administrator', 'reason', ' '), /required/)
    await t.convert(card)
    await t.convert(card) // repeat changes nothing
    assert.deepEqual(await t.rows('select original_method::text, reason, evidence_reference from public.booking_payment_conversions'),
      [{ original_method: 'card', reason: 'Passenger agreed to pay cash', evidence_reference: 'CS-123' }])
    await assert.rejects(t.confirm(card, 350, 'LATE'), /paid in cash/)

    const trip = String(await t.assign(card))
    assert.equal(await t.complete(trip), 'awaiting_payment')
    await assert.rejects(t.confirm(card, 350, 'LATE'), /paid in cash/)
    assert.equal(await t.call('operational_dispatcher', `public.record_cash_collection('${trip}', 350)`), 'settled')
    await assert.rejects(t.confirm(card, 350, 'LATE'), /paid in cash/)
    const money = await t.money(card)
    assert.equal(money.earned, '0.00') // cash: commission debited, nothing credited
    assert.equal(money.entries, '1')
    assert.equal((await t.rows('select * from public.booking_payment_confirmations')).length, 0)
    await assert.rejects(t.as('administrator', 'update public.dispatch_payment_pauses set lifted_at = now()'), /permission denied/)
    await assert.rejects(t.call('administrator', `public.booking_payment_hold('${card.booking_id}', true)`), /permission denied/)
  } finally {
    await t.db.close()
  }
})

test('lifting the pause frees later bookings only, and an unpaid one is still not credited', async () => {
  const t = await setup(FULL)
  try {
    const before = await t.fixture('card')
    await t.apply()
    await t.db.exec(`update public.dispatch_payment_pauses set lifted_at = now() where payment_method = 'card'`)
    const later = await t.fixture('card')
    const money = await t.money(later)
    assert.equal(await t.complete(String(await t.assign(later))), 'awaiting_payment')
    assert.deepEqual(await t.money(later), money)
    await assert.rejects(t.assign(before), HELD)
    await assert.rejects(t.assign(await t.fixture('gcash')), HELD)
  } finally {
    await t.db.close()
  }
})

test('rollback keeps the records and reopens the old exposure', async () => {
  const t = await setup(ALONE)
  try {
    const { gcash } = await t.existing()
    const before = await t.records()
    await t.apply()
    await t.db.exec(rollback(MIGRATIONS.digitalPause))
    assert.deepEqual(await t.records(), before)
    const trip = await t.assign(gcash)
    await t.call('operational_dispatcher', `public.advance_trip_status('${trip}', 'in_progress')`)
    await t.call('operational_dispatcher', `public.complete_trip_and_settle('${trip}', 1250, 1005, 'k')`)
    assert.notEqual((await t.money(gcash)).earned, '0.00', 'credited with no payment confirmation')
  } finally {
    await t.db.close()
  }
})

test('rollback refuses while a cash conversion is recorded, and the hold stays in force', async () => {
  const t = await setup(ALONE)
  try {
    const { gcash, card } = await t.existing()
    await t.apply()
    await t.convert(card)
    await assert.rejects(t.db.exec(rollback(MIGRATIONS.digitalPause)), /Cash conversions are recorded/)
    await t.db.exec('rollback')
    await assert.rejects(t.assign(gcash), HELD)
    assert.equal((await t.rows('select * from public.booking_payment_conversions')).length, 1)
  } finally {
    await t.db.close()
  }
})

test('000011 refuses to run while a digital trip is open', async () => {
  const t = await setup([])
  try {
    const f = await t.fixture('gcash')
    await t.db.exec(`insert into public.trips (booking_id, driver_id, vehicle_id, payment_method)
      values ('${f.booking_id}', '${f.driver_id}', '${f.vehicle_id}', 'gcash')`)
    await assert.rejects(t.db.exec(migration(MIGRATIONS.digitalPause)), /open digital trip/)
  } finally {
    await t.db.close()
  }
})
