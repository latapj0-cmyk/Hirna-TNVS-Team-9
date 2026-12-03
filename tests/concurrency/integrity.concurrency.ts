// Tests on a real local PostgreSQL 17 (embedded-postgres, the live project's major version), not on Supabase.
// Each race is forced: the first transaction stays open until the second is seen waiting on its lock.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import EmbeddedPostgres from 'embedded-postgres'
import type { Client } from 'pg'
import { liveState, migration, MIGRATIONS, ROLES, rollback, testHelpers, usersSql, type Role } from '../support/liveReplica.ts'
import { difference, MAINTENANCE_NOT_RESTORED, SNAPSHOT } from '../support/snapshot.ts'

const directory = mkdtempSync(join(tmpdir(), 'hirna-pg-'))
const server = new EmbeddedPostgres({
  databaseDir: join(directory, 'data'), user: 'postgres', password: 'x', port: 54_329, persistent: false,
  onLog: () => {}, onError: () => {},
})
const clients: Client[] = []
const ids: Record<string, string> = {}
let admin: Client
let rollbackResult: ReturnType<typeof difference>
let serverVersion = ''
let database = 'postgres'

type Who = Role | 'service_role'

async function connect(who?: Who): Promise<Client> {
  const client = server.getPgClient(database)
  await client.connect()
  clients.push(client)
  if (who) {
    await client.query(`set test.uid = '${ids[who] ?? ''}'`)
    await client.query(`set role ${who === 'service_role' ? 'service_role' : 'authenticated'}`)
  }
  return client
}

const rows = async (client: Client, sql: string) => (await client.query<Record<string, string>>(sql)).rows
const value = async (client: Client, sql: string) => Object.values((await rows(client, sql))[0])[0]

/** Runs `first` in an open transaction, starts `second`, proves it is blocked, then commits `first`. */
async function race(firstWho: Who, first: string, secondWho: Who, second: string) {
  const a = await connect(firstWho)
  const b = await connect(secondWho)
  const pid = await value(b, 'select pg_backend_pid()')
  await a.query('begin')
  const firstRows = await rows(a, first)
  const pending = rows(b, second).then((result) => ({ result, error: null }), (error: Error) => ({ result: null, error }))
  const deadline = Date.now() + 10_000
  while ((await value(admin, `select wait_event_type from pg_stat_activity where pid = ${pid}`)) !== 'Lock') {
    assert.ok(Date.now() < deadline, 'the second transaction never waited, so no race was exercised')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  await a.query('commit')
  return { first: firstRows, ...(await pending) }
}

before(async () => {
  await server.initialise()
  await server.start()
  admin = await connect()
  serverVersion = await value(admin, 'show server_version')
  for (const sql of liveState()) await admin.query(sql)

  // Whole chain up and down first, then up again on a second database for the other tests.
  const snapshot = async (client: Client) => new Map((await rows(client, SNAPSHOT)).map((row) => [row.key, row.value]))
  const beforeState = await snapshot(admin)
  for (const name of Object.values(MIGRATIONS)) await admin.query(migration(name))
  for (const name of Object.values(MIGRATIONS).reverse()) await admin.query(rollback(name))
  rollbackResult = difference(beforeState, await snapshot(admin))

  // Roles are cluster-wide, so the second database reuses them.
  await admin.query('create database races')
  database = 'races'
  admin = server.getPgClient(database)
  await admin.connect()
  clients.push(admin)
  const [stub, ...rest] = liveState()
  await admin.query(stub.replace(/create role \w+( bypassrls)?;/g, ''))
  for (const sql of rest) await admin.query(sql)
  for (const name of Object.values(MIGRATIONS)) await admin.query(migration(name))
  await admin.query(testHelpers + usersSql())
  for (const role of ROLES) ids[role] = await value(admin, `select id from public.profiles where role = '${role}'`)
})

after(async () => {
  await Promise.all(clients.map((client) => client.end()))
  await server.stop()
  rmSync(directory, { recursive: true, force: true })
})

async function activeTrip(payment: 'cash' | 'gcash' = 'cash') {
  const [row] = await rows(admin, `select * from public.test_new_booking('${payment}', 1000)`)
  const dispatcher = await connect('operational_dispatcher')
  const trip = await value(dispatcher, `select public.assign_booking('${row.booking_id}', '${row.driver_id}', '${row.vehicle_id}')`)
  await dispatcher.query(`select public.advance_trip_status('${trip}', 'in_progress')`)
  return { trip, external: row.external_id, driver: row.driver_id, vehicle: row.vehicle_id }
}

async function requisition(sku: string, quantity: number) {
  const id = await value(admin, `insert into public.maintenance_requisitions (requisition_number, vehicle_id, reason)
    select gen_random_uuid()::text, id, 'r' from public.vehicles limit 1 returning id`)
  await admin.query(`insert into public.requisition_items (requisition_id, inventory_item_id, quantity)
    select '${id}', id, ${quantity} from public.inventory_items where sku = '${sku}'`)
  return id
}

const completeSql = (trip: string) => `select public.complete_trip('${trip}', 1010) as state`
const confirmSql = (external: string) => `select public.record_team10_payment_confirmation(
  '${external}', 1000, 'PHP', 'ref-${external}', 'pay-${external}', now()) as state`
const settlements = (trip: string) => value(admin, `select (select count(*) from public.trip_settlements where trip_id = '${trip}') || '/' ||
  (select count(*) from public.wallet_transactions where trip_id = '${trip}')`)

test('runs on the live project\'s major version, and the full rollback chain behaves as documented', () => {
  assert.match(serverVersion, /^17\./)
  assert.deepEqual(rollbackResult.changed, MAINTENANCE_NOT_RESTORED)
  assert.ok(!rollbackResult.left.some((key) => /^(function|trigger|column grant) /.test(key)), rollbackResult.left.join())
})

test('two simultaneous completions end the ride once', async () => {
  const { trip, driver } = await activeTrip()
  const outcome = await race('operational_dispatcher', completeSql(trip), 'administrator', completeSql(trip))
  assert.equal(outcome.error, null)
  assert.equal(await value(admin, `select count(*) from public.vehicle_odometer_logs where trip_id = '${trip}'`), '1')
  assert.equal(await value(admin, `select total_trips from public.drivers where id = '${driver}'`), 1)
})

test('two simultaneous cash collections settle once', async () => {
  const { trip, driver } = await activeTrip()
  await (await connect('operational_dispatcher')).query(completeSql(trip))
  const collect = `select public.record_cash_collection('${trip}', 1000) as state`
  const outcome = await race('operational_dispatcher', collect, 'administrator', collect)
  assert.equal(outcome.error, null)
  assert.deepEqual(outcome.result, [{ state: 'settled' }])
  assert.equal(await settlements(trip), '1/1')
  assert.equal(await value(admin, `select prepaid_load_balance from public.driver_wallets where driver_id = '${driver}'`), '350.00')
})

test('completion and payment confirmation racing in either order settle exactly once', async () => {
  for (const completionFirst of [true, false]) {
    const { trip, external, driver } = await activeTrip('gcash')
    const outcome = completionFirst
      ? await race('operational_dispatcher', completeSql(trip), 'service_role', confirmSql(external))
      : await race('service_role', confirmSql(external), 'operational_dispatcher', completeSql(trip))
    assert.equal(outcome.error, null, `completionFirst=${completionFirst}`)
    assert.deepEqual(outcome.result, [{ state: 'settled' }])
    assert.equal(await settlements(trip), '1/1')
    assert.equal(await value(admin, `select earned_payout_balance from public.driver_wallets where driver_id = '${driver}'`), '850.00')
  }
})

test('the same payment confirmation delivered twice at once credits once', async () => {
  const { trip, external } = await activeTrip('gcash')
  await (await connect('operational_dispatcher')).query(completeSql(trip))
  const outcome = await race('service_role', confirmSql(external), 'service_role', confirmSql(external))
  assert.equal(outcome.error, null)
  assert.deepEqual(outcome.result, [{ state: 'settled' }])
  assert.equal(await settlements(trip), '1/1')
})

test('cash conversion and a payment confirmation racing: exactly one wins, in either order', async () => {
  for (const conversionFirst of [true, false]) {
    const [row] = await rows(admin, `select * from public.test_new_booking('gcash', 1000)`)
    const convert = `select public.convert_booking_to_cash('${row.booking_id}', 'r', 'e')`
    const outcome = conversionFirst
      ? await race('administrator', convert, 'service_role', confirmSql(row.external_id))
      : await race('service_role', confirmSql(row.external_id), 'administrator', convert)
    assert.match(String(outcome.error), conversionFirst ? /paid in cash/ : /already confirmed/)
    assert.equal(await value(admin, `select (select count(*) from public.booking_payment_conversions where booking_id = '${row.booking_id}')
      || '/' || (select count(*) from public.booking_payment_confirmations where booking_id = '${row.booking_id}')`),
    conversionFirst ? '1/0' : '0/1')
  }
})

test('an assignment waiting on a cash conversion creates a cash trip', async () => {
  const [row] = await rows(admin, `select * from public.test_new_booking('gcash', 100)`)
  const outcome = await race('administrator', `select public.convert_booking_to_cash('${row.booking_id}', 'r', 'e')`,
    'operational_dispatcher', `select public.assign_booking('${row.booking_id}', '${row.driver_id}', '${row.vehicle_id}')`)
  assert.equal(outcome.error, null)
  assert.equal(await value(admin, `select payment_method from public.trips where booking_id = '${row.booking_id}'`), 'cash')
})

test('grounding and completion or cancellation racing leave the vehicle grounded', async () => {
  const filter = await value(admin, `select id from public.inventory_items where sku = 'CAB-FILTER'`)
  const groundSql = (vehicle: string) => `select public.ground_vehicle_with_requisition('${vehicle}', 'Defect',
    '[{"inventory_item_id":"${filter}","quantity":1}]')`
  const endings = [completeSql, (trip: string) => `select public.advance_trip_status('${trip}', 'cancelled')`]
  for (const ending of endings) {
    for (const groundFirst of [true, false]) {
      const { trip, vehicle } = await activeTrip()
      const outcome = groundFirst
        ? await race('store_keeper', groundSql(vehicle), 'operational_dispatcher', ending(trip))
        : await race('operational_dispatcher', ending(trip), 'store_keeper', groundSql(vehicle))
      assert.equal(outcome.error, null)
      assert.equal(await value(admin, `select status from public.vehicles where id = '${vehicle}'`), 'grounded', `groundFirst=${groundFirst}`)
    }
  }
})

test('two simultaneous assignments of one driver: only one succeeds', async () => {
  const fixture = async () => (await rows(admin, `select * from public.test_new_booking('cash', 100)`))[0]
  const a = await fixture()
  const b = await fixture()
  const assign = (x: typeof a, driver: string) => `select public.assign_booking('${x.booking_id}', '${driver}', '${x.vehicle_id}') as trip`
  const outcome = await race('operational_dispatcher', assign(a, a.driver_id), 'administrator', assign(b, a.driver_id))
  assert.match(String(outcome.error), /trips_one_active_per_driver_idx/)
  assert.equal(await value(admin, `select count(*) from public.trips where driver_id = '${a.driver_id}'`), '1')
  assert.equal(await value(admin, `select status from public.vehicles where id = '${b.vehicle_id}'`), 'available')
  assert.equal(await value(admin, `select status from public.bookings where id = '${b.booking_id}'`), 'new')
})

test('eight unsynchronised assignments of one driver: exactly one succeeds', async () => {
  const fixtures = []
  for (let i = 0; i < 8; i++) fixtures.push((await rows(admin, `select * from public.test_new_booking('cash', 100)`))[0])
  const driver = fixtures[0].driver_id
  const sessions = await Promise.all(fixtures.map(() => connect('operational_dispatcher')))
  const results = await Promise.allSettled(fixtures.map((x, i) =>
    sessions[i].query(`select public.assign_booking('${x.booking_id}', '${driver}', '${x.vehicle_id}')`)))
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  for (const result of results) {
    if (result.status === 'rejected') assert.match(String(result.reason), /trips_one_active_per_driver_idx/)
  }
  assert.equal(await value(admin, `select count(*) from public.trips where driver_id = '${driver}'`), '1')
})

test('concurrent issues cannot overdraw stock', async () => {
  const [a, b] = [await requisition('TIRE-15', 4), await requisition('TIRE-15', 4)] // 6 on hand
  const issue = (id: string) => `select public.issue_requisition_stock('${id}')`
  const outcome = await race('store_keeper', issue(a), 'administrator', issue(b))
  assert.match(String(outcome.error), /Insufficient stock/)
  assert.equal(await value(admin, `select quantity_on_hand from public.inventory_items where sku = 'TIRE-15'`), '2.00')
  assert.equal(await value(admin, `select count(*) from public.stock_movements where requisition_id in ('${a}', '${b}')`), '1')
  assert.equal(await value(admin, `select status from public.maintenance_requisitions where id = '${b}'`), 'draft')
})

test('the same receipt sent twice at once is applied once', async () => {
  const id = await value(admin, `select id from public.inventory_items where sku = 'OIL-5W30'`)
  const before = Number(await value(admin, `select quantity_on_hand from public.inventory_items where id = '${id}'`))
  const receive = `select public.receive_stock('${id}', 5, '44444444-4444-4444-8444-444444444444', null, 'Counter purchase') as id`
  const outcome = await race('store_keeper', receive, 'store_keeper', receive)
  assert.equal(outcome.error, null)
  assert.deepEqual(outcome.result, outcome.first)
  assert.equal(Number(await value(admin, `select quantity_on_hand from public.inventory_items where id = '${id}'`)), before + 5)
})
