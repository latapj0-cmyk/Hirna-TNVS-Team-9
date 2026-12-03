// Role authorization against a local replica of the live project (PGlite): schema.sql, the observed live
// differences, and the live default privileges. Every access check runs as `authenticated` or `anon`,
// never as the owner. This is not a test against the hosted project.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { createDatabase } from './support/db.ts'

const SUPABASE_STUB = `
  create role anon; create role authenticated; create role service_role bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}');
  create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  grant usage on schema auth, public to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
  -- Default privileges observed on the live project.
  alter default privileges for role postgres in schema public grant all on tables to authenticated;
  alter default privileges for role postgres in schema public grant truncate, references, trigger, maintain on tables to anon;
`
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const MIGRATION = read('../supabase/migrations/20261203000003_authorization_hardening.sql')
const PROVISIONING = read('../supabase/migrations/20261203000001_secure_profile_provisioning.sql')
const ROLLBACK = read('../supabase/rollback/20261203000003_authorization_hardening_rollback.sql')
const ROLES = ['administrator', 'operational_dispatcher', 'store_keeper', 'fleet_auditor'] as const
type Who = (typeof ROLES)[number] | 'inactive' | 'anon'

const db = await createDatabase()
const ids: Record<string, string> = {}

async function as(who: Who, sql: string): Promise<Record<string, unknown>[]> {
  const role = who === 'anon' ? 'anon' : 'authenticated'
  await db.exec(`set test.uid = '${ids[who] ?? ''}'; set role ${role};`)
  try {
    return (await db.query<Record<string, unknown>>(sql)).rows
  } finally {
    await db.exec('reset role; reset test.uid;')
  }
}
const countAs = async (who: Who, table: string) => (await as(who, `select * from public.${table}`)).length
const owner = async (sql: string) => (await db.query<Record<string, string>>(sql)).rows
const one = async (sql: string) => (await owner(sql))[0]

async function accessState() {
  return {
    policies: await owner(`select tablename, policyname, cmd, qual, with_check from pg_policies order by 1, 2`),
    tables: await owner(`select c.relname, coalesce(r.rolname, 'PUBLIC') as grantee, a.privilege_type
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      cross join lateral aclexplode(c.relacl) a left join pg_roles r on r.oid = a.grantee
      where n.nspname = 'public' and coalesce(r.rolname, 'PUBLIC') in ('anon', 'authenticated', 'PUBLIC') order by 1, 2, 3`),
    functions: await owner(`select p.proname, has_function_privilege('anon', p.oid, 'execute') as anon,
      has_function_privilege('authenticated', p.oid, 'execute') as authenticated
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e') order by 1`),
  }
}

let before_: Awaited<ReturnType<typeof accessState>>
let storeKeeperSawDriversBefore = 0

before(async () => {
  await db.exec(SUPABASE_STUB)
  await db.exec(read('../schema.sql'))
  await db.exec(read('./fixtures/live-delta-2026-12-03.sql'))
  await db.exec(PROVISIONING) // 000003 requires it
  for (const who of [...ROLES, 'inactive']) {
    const { id } = await one(`insert into auth.users (email) values ('${who}@example.com') returning id`)
    ids[who] = id
    if (who !== 'inactive') await db.exec(`update public.profiles set role = '${who}', is_active = true where id = '${id}'`)
  }
  before_ = await accessState()
  storeKeeperSawDriversBefore = await countAs('store_keeper', 'drivers')

  // The rollback must restore exactly the previous access state, then the migration is applied for real.
  await db.exec(MIGRATION)
  await db.exec(ROLLBACK)
  assert.deepEqual(await accessState(), before_, 'rollback does not restore the previous access state')
  await db.exec(MIGRATION)
})

after(() => db.close())

test('the replica reproduces the live exposure before the migration', () => {
  assert.equal(before_.policies.length, 41)
  assert.equal(storeKeeperSawDriversBefore, 3)
})

test('store keeper cannot read drivers, payout accounts, trips or financial data', async () => {
  for (const table of ['drivers', 'driver_documents', 'driver_payout_accounts', 'vehicle_documents', 'bookings',
    'trips', 'trip_status_events', 'driver_wallets', 'wallet_transactions', 'trip_settlements', 'fare_split_rules']) {
    assert.equal(await countAs('store_keeper', table), 0, table)
  }
  assert.equal(await countAs('store_keeper', 'inventory_items'), 4)
  assert.equal(await countAs('store_keeper', 'vehicles'), 3)
})

test('dispatcher reads what dispatch needs and no unrestricted financial records', async () => {
  for (const [table, rows] of [['drivers', 3], ['vehicles', 3], ['bookings', 3], ['driver_documents', 7]] as const) {
    assert.equal(await countAs('operational_dispatcher', table), rows, table)
  }
  for (const table of ['driver_wallets', 'wallet_transactions', 'fare_split_rules', 'driver_payout_accounts',
    'inventory_items', 'suppliers', 'integration_logs']) {
    assert.equal(await countAs('operational_dispatcher', table), 0, table)
  }
})

test('dispatcher cannot edit maintenance configuration or driver qualification', async () => {
  const snapshot = () => owner(`select vehicle_code, service_interval_km, last_service_odometer_km, last_service_at from public.vehicles order by 1`)
  const unchanged = await snapshot()
  for (const change of ['service_interval_km = 99999', 'last_service_odometer_km = 99999', 'last_service_at = now()']) {
    assert.deepEqual(await as('operational_dispatcher', `update public.vehicles set ${change} returning id`), [], change)
  }
  assert.deepEqual(await snapshot(), unchanged)
  assert.deepEqual(await as('operational_dispatcher', `update public.drivers set status = 'qualified' returning id`), [])
  assert.deepEqual(await as('operational_dispatcher', 'delete from public.drivers returning id'), [])
  await assert.rejects(as('operational_dispatcher', `insert into public.vehicle_maintenance_records (vehicle_id, service_type, odometer_km)
    select id, 'x', 1 from public.vehicles limit 1`), /row-level security/)
})

test('fleet auditor reads operational data and cannot change any table', async () => {
  for (const table of ['drivers', 'vehicles', 'driver_documents', 'bookings', 'inventory_items']) {
    assert.ok(await countAs('fleet_auditor', table) > 0, table)
  }
  const tables = await owner(`select t.table_name, (select column_name from information_schema.columns c
    where c.table_schema = 'public' and c.table_name = t.table_name and c.is_generated = 'NEVER' order by ordinal_position limit 1) as col
    from information_schema.tables t where t.table_schema = 'public'`)
  assert.equal(tables.length, 27)
  for (const { table_name, col } of tables) {
    for (const sql of [`delete from public.${table_name} returning 1`, `update public.${table_name} set ${col} = ${col} returning 1`]) {
      try {
        assert.deepEqual(await as('fleet_auditor', sql), [], sql)
      } catch (error) {
        assert.match(String(error), /permission denied|row-level security/, sql)
      }
    }
    await assert.rejects(as('fleet_auditor', `truncate public.${table_name} cascade`), /permission denied/, table_name)
  }
})

test('anonymous and unauthorized callers cannot run the RPCs', async () => {
  const nil = `'00000000-0000-0000-0000-000000000000'`
  const calls = {
    assign: `select public.assign_booking(${nil}, ${nil}, ${nil})`,
    advance: `select public.advance_trip_status(${nil}, 'arrived')`,
    settle: `select public.complete_trip_and_settle(${nil}, 1, null, 'k')`,
    issue: `select public.issue_requisition_stock(${nil})`,
    ground: `select public.ground_vehicle_with_requisition(${nil}, 'r', '[]')`,
    simulate: `select public.simulate_team10_booking('city_ride', 'a', 'b', 'cash', 1)`,
  }
  const eligibility = `select public.driver_is_dispatch_eligible(id) as ok from public.drivers`
  for (const sql of [...Object.values(calls), `select public.vehicle_is_dispatch_eligible(${nil})`, 'select public.current_team9_role()']) {
    await assert.rejects(as('anon', sql), /permission denied/, sql)
  }
  const denied: Partial<Record<Who, (keyof typeof calls)[]>> = {
    fleet_auditor: ['assign', 'advance', 'settle', 'issue', 'ground', 'simulate'],
    inactive: ['assign', 'advance', 'settle', 'issue', 'ground', 'simulate'],
    store_keeper: ['assign', 'advance', 'settle', 'simulate'],
    operational_dispatcher: ['issue', 'ground'],
  }
  for (const [who, names] of Object.entries(denied) as [Who, (keyof typeof calls)[]][]) {
    for (const name of names) await assert.rejects(as(who, calls[name]), /Not authorized/, `${who} ${name}`)
  }
  const { id } = await one(`select id from public.drivers where driver_code = 'DRV-0001'`)
  for (const who of ['store_keeper', 'inactive'] as const) {
    assert.equal((await as(who, `select public.driver_is_dispatch_eligible('${id}') as ok`))[0].ok, false, who)
  }
  assert.ok((await as('operational_dispatcher', eligibility)).some((row) => row.ok === true))
})

test('dispatcher can assign, advance and settle card and cash trips', async () => {
  const flows = [['T10-DEMO-0001', 'DRV-0001', 'VH-0001'], ['T10-DEMO-0002', 'DRV-0002', 'VH-0002']]
  for (const [index, [booking, driver, vehicle]] of flows.entries()) {
    const args = await one(`select (select id from public.bookings where team10_booking_id = '${booking}') as b,
      (select id from public.drivers where driver_code = '${driver}') as d,
      (select id from public.vehicles where vehicle_code = '${vehicle}') as v,
      (select current_odometer_km from public.vehicles where vehicle_code = '${vehicle}') as km`)
    const [{ trip }] = await as('operational_dispatcher', `select public.assign_booking('${args.b}', '${args.d}', '${args.v}') as trip`)
    await as('operational_dispatcher', `select public.advance_trip_status('${trip}', 'in_progress')`)
    await as('operational_dispatcher', `select public.complete_trip_and_settle('${trip}', 500, ${Number(args.km) + 12}, 'settle-${index}')`)
  }
  assert.equal(await countAs('operational_dispatcher', 'trip_settlements'), 2)
  assert.equal(await countAs('administrator', 'wallet_transactions'), 2)
  assert.equal((await owner(`select 1 from public.integration_logs where event_type = 'trip.settlement.posted'`)).length, 2)
  await db.exec(`update public.trip_settlements set settled_by = '${ids.administrator}'`)
  assert.equal(await countAs('operational_dispatcher', 'trip_settlements'), 0, 'sees only own settlements')
})

test('store keeper can ground a vehicle and issue requisitions, with reorder outbox', async () => {
  const { v, brake, oil } = await one(`select (select id from public.vehicles where vehicle_code = 'VH-0003') as v,
    (select id from public.inventory_items where sku = 'BP-SEDAN') as brake,
    (select id from public.inventory_items where sku = 'OIL-5W30') as oil`)
  await as('store_keeper', `select public.ground_vehicle_with_requisition('${v}', 'Brake wear',
    '[{"inventory_item_id":"${brake}","quantity":2}]')`)
  const [{ id }] = await as('store_keeper', `insert into public.maintenance_requisitions (requisition_number, vehicle_id, reason)
    values ('T-1', '${v}', 'Oil') returning id`)
  await as('store_keeper', `insert into public.requisition_items (requisition_id, inventory_item_id, quantity) values ('${id}', '${oil}', 1)`)
  await as('store_keeper', `select public.issue_requisition_stock('${id}')`)

  assert.equal((await one(`select status::text from public.vehicles where id = '${v}'`)).status, 'grounded')
  assert.equal(await countAs('store_keeper', 'stock_movements'), 2)
  assert.equal(await countAs('store_keeper', 'purchase_orders'), 1)
  assert.equal((await owner(`select 1 from public.integration_logs where target_team = 'team6'`)).length, 1)
})

test('administrator keeps access', async () => {
  for (const table of ['drivers', 'driver_payout_accounts', 'driver_wallets', 'fare_split_rules', 'trips', 'integration_logs']) {
    assert.ok(await countAs('administrator', table) > 0, table)
  }
  assert.equal((await as('administrator', 'update public.vehicles set service_interval_km = 6000 returning id')).length, 3)
  assert.equal((await as('administrator', `update public.drivers set notes = 'ok' returning id`)).length, 3)
  assert.equal((await as('administrator', `insert into public.vehicle_maintenance_records (vehicle_id, service_type, odometer_km)
    select id, 'x', 1 from public.vehicles limit 1 returning id`)).length, 1)
  assert.equal((await as('administrator', `update public.profiles set full_name = full_name returning id`)).length, 5)
})
