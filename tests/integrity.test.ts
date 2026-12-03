// Settlement, vehicle-state, inventory and maintenance integrity on a local replica of the live project
// (PGlite). Access checks run as `authenticated` or `service_role`. Not a test of the hosted project.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { liveState, migration, MIGRATIONS, ROLES, testHelpers, usersSql, type Role } from './support/liveReplica.ts'
import { createDatabase } from './support/db.ts'

type Row = Record<string, unknown>
type Who = Role | 'service_role'

const db = await createDatabase()
const ids: Record<string, string> = {}

const owner = async (sql: string) => (await db.query<Row>(sql)).rows
const value = async (sql: string) => Object.values((await owner(sql))[0])[0]

async function as(who: Who, sql: string): Promise<Row[]> {
  await db.exec(`set test.uid = '${ids[who] ?? ''}'; set role ${who === 'service_role' ? 'service_role' : 'authenticated'};`)
  try {
    return (await db.query<Row>(sql)).rows
  } finally {
    await db.exec('reset role; reset test.uid;')
  }
}
const call = async (who: Who, expression: string) => (await as(who, `select ${expression} as result`))[0].result
const denied = (who: Who, sql: string) => assert.rejects(as(who, sql), /permission denied|row-level security/, `${who}: ${sql}`)

async function newTrip(payment: 'cash' | 'gcash', fare = 1000, advanceTo: string | null = 'in_progress', service = 'city_ride') {
  const [row] = await owner(`select * from public.test_new_booking('${payment}', ${fare}, '${service}')`)
  const { booking_id, external_id, driver_id, vehicle_id } = row as Record<string, string>
  const trip = String(await call('operational_dispatcher', `public.assign_booking('${booking_id}', '${driver_id}', '${vehicle_id}')`))
  if (advanceTo) await advance(trip, advanceTo)
  return { trip, booking: booking_id, external: external_id, driver: driver_id, vehicle: vehicle_id }
}
const advance = (trip: string, status: string) => call('operational_dispatcher', `public.advance_trip_status('${trip}', '${status}')`)
const complete = (trip: string, km = 1010) => call('operational_dispatcher', `public.complete_trip('${trip}', ${km})`)
const collect = (trip: string, amount: number) => call('operational_dispatcher', `public.record_cash_collection('${trip}', ${amount})`)
const count = async (table: string, trip: string) => Number(await value(`select count(*) from public.${table} where trip_id = '${trip}'`))
const tripState = async (trip: string) => (await owner(`select status::text, payment_status::text as payment,
  settlement_id is not null as settled, final_gross_fare::float as fare from public.trips where id = '${trip}'`))[0]
const confirmPayment = (external: string, amount: number, reference = `ref-${external}`) => call('service_role',
  `public.record_team10_payment_confirmation('${external}', ${amount}, 'PHP', '${reference}', 'pay-${reference}', now())`)
const vehicleStatus = (id: string) => value(`select status::text from public.vehicles where id = '${id}'`)
const wallet = async (driver: string) => (await owner(`select earned_payout_balance::float as earned,
  prepaid_load_balance::float as prepaid from public.driver_wallets where driver_id = '${driver}'`))[0]
const item = async (sku: string) => String(await value(`select id from public.inventory_items where sku = '${sku}'`))
const stock = async (id: string) => Number(await value(`select quantity_on_hand from public.inventory_items where id = '${id}'`))
const part = async (quantity: number, sku = 'CAB-FILTER') => `'[{"inventory_item_id":"${await item(sku)}","quantity":${quantity}}]'`
const ground = async (vehicle: string) =>
  call('store_keeper', `public.ground_vehicle_with_requisition('${vehicle}', 'Defect', ${await part(1)})`)

let recordsBefore: Row[] = []
let openingStock: Row[] = []

before(async () => {
  for (const sql of liveState()) await db.exec(sql)
  recordsBefore = await owner('select id, service_type, odometer_km, notes from public.vehicle_maintenance_records order by id')
  openingStock = await owner('select id, quantity_on_hand::float as quantity from public.inventory_items')
  for (const name of Object.values(MIGRATIONS)) await db.exec(migration(name))
  await db.exec(testHelpers + usersSql())
  for (const role of ROLES) ids[role] = String(await value(`select id from public.profiles where role = '${role}'`))
})

after(() => db.close())

// --- Provisioning and baseline ---------------------------------------------------------------

test('provisioning keeps a single trigger and ignores role metadata', async () => {
  await db.exec(migration(MIGRATIONS.provisioning)) // safe to repeat
  assert.equal(Number(await value(`select count(*) from pg_trigger where tgrelid = 'auth.users'::regclass and not tgisinternal`)), 1)
  await db.exec(`insert into auth.users (email, raw_user_meta_data) values ('m@example.com', '{"role":"administrator","is_active":true}')`)
  assert.deepEqual(await owner(`select role::text, is_active from public.profiles where email = 'm@example.com'`),
    [{ role: 'operational_dispatcher', is_active: false }])
})

test('provisioning creates the trigger when it is missing', async () => {
  await db.exec('drop trigger on_auth_user_created on auth.users')
  await db.exec(migration(MIGRATIONS.provisioning))
  assert.equal(Number(await value(`select count(*) from pg_trigger where tgname = 'on_auth_user_created'`)), 1)
})

// --- Authority and forgery -------------------------------------------------------------------

test('the dispatcher cannot supply a fare, forge a payment or call internal functions', async () => {
  const { trip, booking, external } = await newTrip('gcash')
  for (const sql of [
    `select public.complete_trip_and_settle('${trip}', 9999, 1010, 'k')`,
    `select public.settle_trip_if_ready('${trip}')`,
    `select public.trip_paid_amount('${trip}')`,
    `select public.trip_authoritative_fare('${trip}')`,
    `select public.record_team10_payment_confirmation('${external}', 1000, 'PHP', 'a', 'b', now())`,
    `update public.bookings set quoted_fare = 9999 where id = '${booking}'`,
    `update public.trips set payment_status = 'confirmed' where id = '${trip}'`,
    `update public.trips set final_gross_fare = 9999 where id = '${trip}'`,
    `insert into public.booking_payment_confirmations (booking_id, amount, provider_reference, confirmed_at, integration_log_id)
      values ('${booking}', 1000, 'x', now(), gen_random_uuid())`,
    `insert into public.cash_collections (trip_id, amount, recorded_by) values ('${trip}', 1000, auth.uid())`,
    `insert into public.trip_fare_adjustments (trip_id, previous_fare, adjusted_fare, reason, adjusted_by)
      values ('${trip}', 1000, 9999, 'x', auth.uid())`,
    `update public.trip_meter_readings set verified_at = now()`,
  ]) await denied('operational_dispatcher', sql)
  await denied('administrator', `select public.record_team10_payment_confirmation('${external}', 1000, 'PHP', 'a', 'b', now())`)
  await assert.rejects(call('operational_dispatcher', `public.adjust_trip_fare('${trip}', 9999, 'x')`), /Not authorized/)
  await assert.rejects(call('operational_dispatcher', `public.simulate_team10_booking('city_ride','a','b','cash',9999)`), /Not authorized/)
  for (const who of ['store_keeper', 'fleet_auditor'] as const) {
    await assert.rejects(call(who, `public.complete_trip('${trip}', 1010)`), /Not authorized/)
    await assert.rejects(call(who, `public.record_cash_collection('${trip}', 1000)`), /Not authorized/)
    await assert.rejects(call(who, `public.settle_trip('${trip}')`), /Not authorized/)
  }
})

// --- Completion, payment and settlement ------------------------------------------------------

test('a digital trip completes and frees the vehicle while payment is pending', async () => {
  const { trip, driver, vehicle } = await newTrip('gcash')
  assert.equal(await complete(trip), 'awaiting_payment')
  assert.equal(await complete(trip, 5000), 'awaiting_payment') // duplicate request
  assert.deepEqual(await tripState(trip), { status: 'completed', payment: 'pending', settled: false, fare: null })
  assert.equal(await vehicleStatus(vehicle), 'available')
  assert.deepEqual(await wallet(driver), { earned: 0, prepaid: 500 })
  assert.equal(await count('trip_settlements', trip) + await count('wallet_transactions', trip), 0)
  assert.equal(await count('vehicle_odometer_logs', trip), 1)
  assert.equal(await value(`select total_trips from public.drivers where id = '${driver}'`), 1)
})

test('a confirmation settles a completed trip exactly once', async () => {
  const { trip, external, driver } = await newTrip('gcash', 1250)
  await complete(trip)
  await assert.rejects(call('service_role', `public.record_team10_payment_confirmation('${external}', 1250, 'USD', 'u', 'u', now())`), /PHP/)
  assert.equal(await confirmPayment(external, 1250), 'settled')
  assert.equal(await confirmPayment(external, 1250), 'settled') // duplicate delivery
  await assert.rejects(confirmPayment(external, 1250, 'other'), /different payment/)
  assert.equal(await complete(trip), 'settled')
  assert.equal(await call('operational_dispatcher', `public.settle_trip('${trip}')`), 'settled')
  assert.deepEqual(await wallet(driver), { earned: 1062.5, prepaid: 500 })
  assert.deepEqual([await count('trip_settlements', trip), await count('wallet_transactions', trip)], [1, 1])
  assert.deepEqual(await tripState(trip), { status: 'completed', payment: 'confirmed', settled: true, fare: 1250 })
  assert.deepEqual(await owner(`select s.driver_net_share::float as net, s.platform_fee::float as fee, l.target_team,
      l.payload->>'wallet_transaction_id' = w.id::text as linked
    from public.trip_settlements s join public.integration_logs l on l.id = s.team5_outbox_event_id
    join public.wallet_transactions w on w.trip_id = s.trip_id where s.trip_id = '${trip}'`),
    [{ net: 1062.5, fee: 187.5, target_team: 'team5', linked: true }])
  await assert.rejects(owner(`insert into public.wallet_transactions (driver_id, wallet_kind, transaction_type, amount, balance_after, trip_id, description)
    values ('${driver}', 'earned_payout', 'trip_credit', 1, 1, '${trip}', 'dup')`), /wallet_transactions_trip_once_idx/)
})

test('a payment confirmed before completion waits for the ride to finish', async () => {
  const { trip, external, driver } = await newTrip('gcash')
  assert.equal(await confirmPayment(external, 1000), 'not_completed')
  assert.deepEqual(await wallet(driver), { earned: 0, prepaid: 500 })
  assert.equal(await complete(trip), 'settled')
  assert.deepEqual(await wallet(driver), { earned: 850, prepaid: 500 })
})

test('a booking paid before assignment starts its trip as confirmed', async () => {
  const [row] = await owner(`select * from public.test_new_booking('gcash', 300)`)
  const { booking_id, external_id, driver_id, vehicle_id } = row as Record<string, string>
  assert.equal(await confirmPayment(external_id, 300), 'awaiting_trip')
  const trip = String(await call('operational_dispatcher', `public.assign_booking('${booking_id}', '${driver_id}', '${vehicle_id}')`))
  assert.equal((await tripState(trip)).payment, 'confirmed')
})

test('a mismatched payment is held until an audited administrator adjustment', async () => {
  const { trip, external, driver } = await newTrip('gcash', 1000)
  await complete(trip)
  assert.equal(await confirmPayment(external, 800), 'payment_mismatch')
  assert.equal((await tripState(trip)).payment, 'mismatch')
  assert.deepEqual(await wallet(driver), { earned: 0, prepaid: 500 })
  await assert.rejects(call('administrator', `public.adjust_trip_fare('${trip}', 800, ' ')`), /reason/)
  await call('administrator', `public.adjust_trip_fare('${trip}', 800, 'Passenger shortened the route')`)
  assert.equal(await call('operational_dispatcher', `public.settle_trip('${trip}')`), 'settled')
  assert.deepEqual(await wallet(driver), { earned: 680, prepaid: 500 })
  assert.equal(Number(await value(`select count(*) from public.activity_logs where entity_id = '${trip}' and action = 'trip.fare_adjusted'`)), 1)
  await assert.rejects(call('administrator', `public.adjust_trip_fare('${trip}', 900, 'late')`), /settled trip/)
})

test('cash is settled only after an auditable collection of exactly the fare', async () => {
  const { trip, driver, vehicle } = await newTrip('cash', 1000)
  await assert.rejects(collect(trip, 1000), /Complete the trip first/)
  assert.equal(await complete(trip), 'awaiting_payment')
  assert.equal(await vehicleStatus(vehicle), 'available')
  await assert.rejects(collect(trip, 900), /must equal/)
  await assert.rejects(collect(trip, 1100), /must equal/)
  assert.equal(await collect(trip, 1000), 'settled')
  assert.equal(await collect(trip, 1000), 'settled')
  await assert.rejects(collect(trip, 900), /different collection/)
  assert.deepEqual(await wallet(driver), { earned: 0, prepaid: 350 })
  assert.equal(await count('wallet_transactions', trip), 1)
  assert.deepEqual(await owner(`select amount::float as amount, recorded_by = '${ids.operational_dispatcher}' as by_dispatcher
    from public.cash_collections where trip_id = '${trip}'`), [{ amount: 1000, by_dispatcher: true }])
  assert.equal(Number(await value(`select count(*) from public.activity_logs where entity_id = '${trip}' and action = 'trip.cash_collected'`)), 1)
  const digital = await newTrip('gcash')
  await complete(digital.trip)
  await assert.rejects(collect(digital.trip, 1000), /not paid in cash/)
})

test('short prepaid load keeps the collection on record and settlement pending', async () => {
  const { trip, driver, vehicle } = await newTrip('cash', 10000)
  await complete(trip)
  assert.equal(await collect(trip, 10000), 'insufficient_prepaid_load')
  assert.deepEqual(await wallet(driver), { earned: 0, prepaid: 500 })
  assert.equal(await count('cash_collections', trip), 1)
  assert.equal(await count('trip_settlements', trip), 0)
  assert.equal(await vehicleStatus(vehicle), 'available')
  await owner(`update public.driver_wallets set prepaid_load_balance = 2000 where driver_id = '${driver}'`)
  assert.equal(await call('operational_dispatcher', `public.settle_trip('${trip}')`), 'settled')
  assert.deepEqual(await wallet(driver), { earned: 0, prepaid: 500 })
})

test('a payment for a cancelled trip never settles', async () => {
  const { trip, external, driver } = await newTrip('gcash', 500)
  await advance(trip, 'cancelled')
  assert.equal(await confirmPayment(external, 500), 'not_completed')
  assert.deepEqual(await wallet(driver), { earned: 0, prepaid: 500 })
  await assert.rejects(complete(trip), /not ready/)
})

// --- Fare categories -------------------------------------------------------------------------

test('city ride and airport trips settle at the booking quote', async () => {
  for (const [service, fare] of [['city_ride', 220], ['airport_transfer', 650]] as const) {
    const { trip } = await newTrip('cash', fare, 'in_progress', service)
    await complete(trip)
    assert.equal(await collect(trip, fare), 'settled', service)
    assert.equal((await tripState(trip)).fare, fare, service)
  }
})

test('a metered trip uses only a reading verified by a second person', async () => {
  const { trip, driver } = await newTrip('cash', 100, 'in_progress', 'metered_taxi')
  assert.equal(await complete(trip), 'awaiting_fare')
  await assert.rejects(collect(trip, 100), /not final/)
  await assert.rejects(call('administrator', `public.adjust_trip_fare('${trip}', 200, 'x')`), /Verify the meter/)
  const read = (who: Role, amount: number, evidence: string, end = 240) => call(who,
    `public.record_meter_reading('${trip}', 40, ${end}, ${amount}, now(), '${evidence}')`)
  await assert.rejects(read('operational_dispatcher', 240, ''), /evidence/)
  await assert.rejects(read('operational_dispatcher', 240, 'R-1', 10), /check constraint/)
  await assert.rejects(read('store_keeper', 240, 'R-1'), /Not authorized/)
  const wrong = String(await read('administrator', 999, 'R-0'))
  const right = String(await read('operational_dispatcher', 240, 'R-1'))
  assert.equal(await read('operational_dispatcher', 240, 'R-1'), right) // repeated request
  await assert.rejects(call('administrator', `public.verify_meter_reading('${wrong}')`), /own reading/)
  await assert.rejects(call('operational_dispatcher', `public.verify_meter_reading('${right}')`), /Not authorized/)
  assert.equal(await call('operational_dispatcher', `public.settle_trip('${trip}')`), 'awaiting_fare')
  await call('administrator', `public.verify_meter_reading('${right}')`)
  await call('administrator', `public.verify_meter_reading('${right}')`)
  await assert.rejects(read('operational_dispatcher', 300, 'R-2'), /fare adjustment/)
  await assert.rejects(collect(trip, 100), /must equal/) // the quote is not the metered fare
  assert.equal(await collect(trip, 240), 'settled')
  assert.equal((await tripState(trip)).fare, 240)
  assert.deepEqual(await wallet(driver), { earned: 0, prepaid: 488 }) // 5% of 240 at the stored 95% share
  assert.equal(Number(await value(`select count(*) from public.activity_logs where entity_id = '${trip}' and action like 'trip.meter%'`)), 3)

  const city = await newTrip('cash')
  await assert.rejects(call('operational_dispatcher', `public.record_meter_reading('${city.trip}', 1, 2, 3, now(), 'e')`), /metered taxi trips only/)
})

test('a digital metered payment waits for verification, then settles on retry', async () => {
  const { trip, external } = await newTrip('gcash', 100, 'in_progress', 'metered_taxi')
  await complete(trip)
  assert.equal(await confirmPayment(external, 310), 'awaiting_fare')
  const reading = await call('operational_dispatcher', `public.record_meter_reading('${trip}', 0, 310, 310, now(), 'R-9')`)
  await call('administrator', `public.verify_meter_reading('${reading}')`)
  assert.equal(await call('operational_dispatcher', `public.settle_trip('${trip}')`), 'settled')
})

// --- Vehicle state ---------------------------------------------------------------------------

test('a vehicle grounded mid-trip stays grounded after completion', async () => {
  for (const payment of ['cash', 'gcash'] as const) {
    const { trip, vehicle } = await newTrip(payment)
    await ground(vehicle)
    await complete(trip)
    assert.equal(await vehicleStatus(vehicle), 'grounded', payment)
  }
})

test('a grounded vehicle cannot proceed, and cancelling leaves it grounded', async () => {
  for (const outcome of ['cancelled', 'no_show']) {
    const { trip, vehicle } = await newTrip('cash', 100, null)
    await ground(vehicle)
    await assert.rejects(advance(trip, 'driver_en_route'), /cannot continue/)
    await advance(trip, outcome)
    await advance(trip, outcome) // duplicate request
    assert.equal(await vehicleStatus(vehicle), 'grounded', outcome)
    assert.equal(Number(await value(`select count(*) from public.trip_status_events where trip_id = '${trip}' and to_status = '${outcome}'`)), 1)
  }
})

test('maintenance, inactive and lapsed-document vehicles are not released', async () => {
  for (const status of ['maintenance', 'inactive']) {
    const { trip, vehicle } = await newTrip('cash')
    await owner(`update public.vehicles set status = '${status}' where id = '${vehicle}'`)
    await complete(trip)
    assert.equal(await vehicleStatus(vehicle), status)
  }
  const lapsed = await newTrip('cash')
  await owner(`update public.vehicle_documents set valid_until = current_date - 1 where vehicle_id = '${lapsed.vehicle}' and document_type = 'mvir'`)
  await complete(lapsed.trip)
  assert.equal(await vehicleStatus(lapsed.vehicle), 'maintenance')
})

test('trip status cannot move backwards or reopen', async () => {
  const { trip } = await newTrip('cash', 100, 'arrived')
  await assert.rejects(advance(trip, 'driver_en_route'), /backwards/)
  await advance(trip, 'cancelled')
  await assert.rejects(advance(trip, 'assigned'), /closed trip/)
})

// --- Inventory -------------------------------------------------------------------------------

test('the store keeper cannot change quantities or issued records directly', async () => {
  const id = await item('TIRE-15')
  await denied('store_keeper', `update public.inventory_items set quantity_on_hand = 500 where id = '${id}'`)
  await denied('administrator', `update public.inventory_items set quantity_on_hand = 500 where id = '${id}'`)
  await denied('store_keeper', `insert into public.inventory_items (sku, name, quantity_on_hand) values ('X', 'x', 5)`)
  await denied('store_keeper', `delete from public.inventory_items where id = '${id}'`)
  await denied('store_keeper', `insert into public.stock_movements (inventory_item_id, movement_type, quantity_delta) values ('${id}', 'receipt', 5)`)
  assert.equal((await as('store_keeper', `update public.inventory_items set reorder_threshold = 4 where id = '${id}' returning id`)).length, 1)
  assert.equal((await as('store_keeper', `insert into public.inventory_items (sku, name) values ('NEW-1', 'New part') returning quantity_on_hand`)).length, 1)

  const [{ id: requisition }] = await as('store_keeper', `insert into public.maintenance_requisitions (requisition_number, vehicle_id, reason)
    select 'T-LOCK', id, 'r' from public.vehicles where vehicle_code = 'VH-0001' returning id`)
  const [{ id: line }] = await as('store_keeper', `insert into public.requisition_items (requisition_id, inventory_item_id, quantity)
    values ('${requisition}', '${id}', 1) returning id`)
  await denied('store_keeper', `update public.requisition_items set issued_quantity = 1 where id = '${line}'`)
  await denied('store_keeper', `update public.maintenance_requisitions set status = 'issued' where id = '${requisition}'`)
  await call('store_keeper', `public.issue_requisition_stock('${requisition}')`)
  assert.deepEqual(await as('store_keeper', `update public.maintenance_requisitions set status = 'draft' where id = '${requisition}' returning id`), [])
  assert.deepEqual(await as('store_keeper', `delete from public.requisition_items where id = '${line}' returning id`), [])
})

test('repeat issues below the threshold work and keep one draft order and one Team 6 event', async () => {
  const id = await item('BP-SEDAN')
  for (const number of ['R-1', 'R-2']) {
    const [{ id: requisition }] = await as('store_keeper', `insert into public.maintenance_requisitions (requisition_number, vehicle_id, reason)
      select '${number}', id, 'brakes' from public.vehicles where vehicle_code = 'VH-0001' returning id`)
    await as('store_keeper', `insert into public.requisition_items (requisition_id, inventory_item_id, quantity) values ('${requisition}', '${id}', 2)`)
    await call('store_keeper', `public.issue_requisition_stock('${requisition}')`)
  }
  assert.equal(await stock(id), 1)
  assert.equal(Number(await value(`select count(*) from public.purchase_order_items where inventory_item_id = '${id}'`)), 1)
  assert.equal(Number(await value(`select count(*) from public.integration_logs where target_team = 'team6' and payload->>'sku' = 'BP-SEDAN'`)), 1)
})

test('insufficient stock leaves no partial grounding', async () => {
  const [{ vehicle_id }] = await owner(`select * from public.test_new_booking('cash', 1)`)
  const brake = await item('BP-SEDAN')
  const filter = await item('CAB-FILTER')
  const before = [await stock(brake), await stock(filter)]
  const requisitions = await value('select count(*) from public.maintenance_requisitions')
  await assert.rejects(call('store_keeper', `public.ground_vehicle_with_requisition('${vehicle_id}', 'r',
    '[{"inventory_item_id":"${filter}","quantity":1},{"inventory_item_id":"${brake}","quantity":99}]')`), /Insufficient stock/)
  assert.deepEqual([await stock(brake), await stock(filter)], before)
  assert.equal(await vehicleStatus(String(vehicle_id)), 'available')
  assert.equal(await value('select count(*) from public.maintenance_requisitions'), requisitions)
})

test('receiving against a purchase order is atomic, bounded and repeat-safe', async () => {
  const id = await item('BP-SEDAN')
  const order = String(await value(`select purchase_order_id from public.purchase_order_items where inventory_item_id = '${id}'`))
  const request = '11111111-1111-4111-8111-111111111111'
  const receive = (quantity: number, requestId: string) =>
    call('store_keeper', `public.receive_stock('${id}', ${quantity}, '${requestId}', '${order}')`)

  await assert.rejects(receive(1, request), /not open for receiving/)
  await as('store_keeper', `update public.purchase_orders set status = 'submitted_to_team6' where id = '${order}'`)
  const before = await stock(id)
  const movement = await receive(1, request)
  assert.equal(await receive(1, request), movement)
  await assert.rejects(receive(2, request), /already used/)
  assert.equal(await stock(id), before + 1)
  const status = () => value(`select status::text from public.purchase_orders where id = '${order}'`)
  assert.equal(await status(), 'partially_received')

  const ordered = Number(await value(`select quantity from public.purchase_order_items where purchase_order_id = '${order}' and inventory_item_id = '${id}'`))
  await assert.rejects(receive(ordered, '22222222-2222-4222-8222-222222222222'), /exceeds/)
  await receive(ordered - 1, '33333333-3333-4333-8333-333333333333')
  assert.equal(await status(), 'received')
  await assert.rejects(call('store_keeper', `public.receive_stock('${id}', 1, gen_random_uuid())`), /note is required/)
  await assert.rejects(call('operational_dispatcher', `public.receive_stock('${id}', 1, gen_random_uuid(), null, 'x')`), /Not authorized/)
})

test('adjustments are administrator-only, need a reason and cannot go negative', async () => {
  const id = await item('OIL-5W30')
  const adjust = (who: Role, delta: number, reason: string) =>
    call(who, `public.adjust_stock('${id}', ${delta}, '${reason}', gen_random_uuid())`)
  await assert.rejects(adjust('store_keeper', -1, 'count'), /Not authorized/)
  await assert.rejects(adjust('administrator', -1, ''), /reason/)
  await assert.rejects(adjust('administrator', -999, 'count'), /negative/)
  const before = await stock(id)
  await adjust('administrator', -2, 'Physical count: 2 bottles damaged')
  assert.equal(await stock(id), before - 2)
  assert.equal(Number(await value(`select count(*) from public.activity_logs where action = 'stock.adjusted' and entity_id = '${id}'`)), 1)
})

test('every quantity change is explained by stock movements', async () => {
  for (const { id, quantity } of openingStock) {
    const moved = Number(await value(`select coalesce(sum(quantity_delta), 0) from public.stock_movements where inventory_item_id = '${id}'`))
    assert.equal(await stock(String(id)), Number(quantity) + moved, String(id))
  }
})

// --- Maintenance data ------------------------------------------------------------------------

test('existing records are preserved, unclassified and unverified; no defaults remain', async () => {
  assert.deepEqual(await owner(`select id, service_type, odometer_km, notes from public.vehicle_maintenance_records order by id`), recordsBefore)
  assert.equal(Number(await value('select count(*) from public.vehicle_maintenance_records where is_verified or service_category is not null')), 0)
  assert.equal(Number(await value('select count(*) from public.vehicles where service_config_verified_at is not null')), 0)
  const [{ vehicle_id }] = await owner(`select * from public.test_new_booking('cash', 1)`)
  assert.deepEqual(await owner(`select service_interval_km, last_service_odometer_km from public.vehicles where id = '${vehicle_id}'`),
    [{ service_interval_km: null, last_service_odometer_km: null }])
})

test('maintenance history and service settings cannot be edited directly', async () => {
  for (const who of ROLES) {
    await denied(who, `insert into public.vehicle_maintenance_records (vehicle_id, service_type, odometer_km)
      select id, 'x', 1 from public.vehicles limit 1`)
    await denied(who, 'update public.vehicle_maintenance_records set is_verified = true')
    await denied(who, 'delete from public.vehicle_maintenance_records')
    await denied(who, 'update public.vehicles set service_interval_km = 1')
    await denied(who, 'update public.vehicles set service_config_verified_at = now()')
  }
  assert.equal((await as('administrator', `update public.vehicles set external_fleet_id = 'x' returning id`)).length > 0, true)
  assert.equal((await as('fleet_auditor', 'select id from public.vehicle_maintenance_records')).length, 3)
})

test('only an administrator with evidence can record or verify maintenance', async () => {
  const record = String(await value('select id from public.vehicle_maintenance_records limit 1'))
  const vehicle = String(await value(`select vehicle_id from public.vehicle_maintenance_records where id = '${record}'`))
  for (const who of ['store_keeper', 'operational_dispatcher', 'fleet_auditor'] as const) {
    await assert.rejects(call(who, `public.verify_maintenance_record('${record}', 'preventive', 'e')`), /Not authorized/)
    await assert.rejects(call(who, `public.record_vehicle_maintenance('${vehicle}', 'repair', 'd', now(), 1, 'e')`), /Not authorized/)
    await assert.rejects(call(who, `public.set_vehicle_service_config('${vehicle}', 5000, null, null, 'e')`), /Not authorized/)
  }
  await assert.rejects(call('administrator', `public.verify_maintenance_record('${record}', 'preventive', '')`), /evidence/)
  await call('administrator', `public.verify_maintenance_record('${record}', 'preventive', 'Job order JO-1')`)
  await assert.rejects(call('administrator', `public.verify_maintenance_record('${record}', 'repair', 'again')`), /already verified/)
  await call('administrator', `public.record_vehicle_maintenance('${vehicle}', 'repair', 'Alternator', now(), 100, 'Invoice 9')`)
  await call('administrator', `public.set_vehicle_service_config('${vehicle}', 10000, null, null, 'Owner manual')`)
  assert.equal(Number(await value(`select count(*) from public.activity_logs where entity_id = '${vehicle}' and action like any (array['maintenance.%', 'vehicle.service%'])`)), 3)
})

// --- The reproduced defect ------------------------------------------------------------------

test('the unmodified issue function fails on a second issue of a low part (the bug 000005 fixes)', async () => {
  const other = await createDatabase()
  try {
    for (const sql of [...liveState(), usersSql()]) await other.exec(sql)
    const admin = (await other.query<{ id: string }>(`select id from public.profiles where role = 'administrator'`)).rows[0].id
    await other.exec(`set test.uid = '${admin}'`)
    const issue = async (number: string) => {
      const { rows } = await other.query<{ id: string }>(`insert into public.maintenance_requisitions (requisition_number, vehicle_id, reason)
        select '${number}', id, 'r' from public.vehicles limit 1 returning id`)
      await other.exec(`insert into public.requisition_items (requisition_id, inventory_item_id, quantity)
        select '${rows[0].id}', id, 2 from public.inventory_items where sku = 'BP-SEDAN'`)
      await other.query(`select public.issue_requisition_stock('${rows[0].id}')`)
    }
    await issue('A')
    await assert.rejects(issue('B'), /integration_logs_idempotency_key_key/)
  } finally {
    await other.close()
  }
})
