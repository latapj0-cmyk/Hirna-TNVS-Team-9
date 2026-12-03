// Runs schema.sql and the migrations in an in-process Postgres (PGlite) with a minimal stand-in for
// Supabase's auth schema and roles. This checks the SQL; it is not a test of the hosted project.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { createDatabase } from './support/db.ts'
import { ROLE_PERMISSIONS } from '../src/lib/permissions/permissions.ts'

const SUPABASE_STUB = `
  create role anon; create role authenticated; create role service_role;
  create schema auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}');
  create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  grant usage on schema auth, public to anon, authenticated;
  grant execute on function auth.uid() to authenticated;
`

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const db = await createDatabase()
const ids: Record<string, string> = {}

async function addUser(email: string, metadata: object = {}) {
  const { rows } = await db.query<{ id: string }>(
    'insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id', [email, JSON.stringify(metadata)])
  return rows[0].id
}

const profileOf = async (id: string) =>
  (await db.query<{ role: string; is_active: boolean; email: string }>(
    'select role, is_active, email from public.profiles where id = $1', [id])).rows

/** Runs a statement as a signed-in user, so RLS applies. */
async function as<Row>(user: string, sql: string) {
  await db.exec(`set test.uid = '${ids[user]}'; set role authenticated;`)
  try {
    return (await db.query<Row>(sql)).rows
  } finally {
    await db.exec('reset role; reset test.uid;')
  }
}

let vulnerableRole = ''

before(async () => {
  await db.exec(SUPABASE_STUB)
  await db.exec(read('../schema.sql'))
  // Baseline behaviour, recorded to prove the migration is what closes the hole.
  vulnerableRole = (await profileOf(await addUser('before@example.com', { role: 'administrator' })))[0].role
  const folder = '../supabase/migrations/'
  for (const file of readdirSync(new URL(folder, import.meta.url)).sort()) await db.exec(read(folder + file))
  // Stand-in for the table privileges the hosted project grants to signed-in users.
  await db.exec('grant select on all tables in schema public to authenticated')

  for (const role of ['administrator', 'operational_dispatcher', 'store_keeper', 'fleet_auditor']) {
    ids[role] = await addUser(`${role}@example.com`)
    await db.query('update public.profiles set role = $1, is_active = true where id = $2', [role, ids[role]])
  }
  ids.inactive = await addUser('inactive@example.com')
})

after(() => db.close())

test('new users are inactive dispatchers whatever role they request', async () => {
  assert.equal(vulnerableRole, 'administrator')
  const id = await addUser('mallory@example.com', { role: 'administrator', is_active: true })
  assert.deepEqual(await profileOf(id), [{ role: 'operational_dispatcher', is_active: false, email: 'mallory@example.com' }])
  // An unknown role value must not break user creation either.
  assert.equal((await profileOf(await addUser('junk@example.com', { role: 'superuser' }))).length, 1)
})

test('a repeated trigger run does not duplicate or overwrite a profile', async () => {
  await db.exec('create trigger zz_repeat after insert on auth.users for each row execute function public.handle_new_auth_user()')
  const id = await addUser('twice@example.com')
  await db.exec('drop trigger zz_repeat on auth.users')
  assert.equal((await profileOf(id)).length, 1)
})

test('the provisioning function is SECURITY DEFINER with an empty search_path', async () => {
  const { rows } = await db.query<{ prosecdef: boolean; proconfig: string[] }>(
    "select prosecdef, proconfig from pg_proc where proname = 'handle_new_auth_user'")
  assert.equal(rows[0].prosecdef, true)
  assert.deepEqual(rows[0].proconfig, ['search_path=""'])
})

test('inactive users read no operational data', async () => {
  assert.deepEqual(await as('inactive', 'select id from public.drivers'), [])
  assert.ok((await as('operational_dispatcher', 'select id from public.drivers')).length > 0)
})

test('frontend roles and permissions match the database', async () => {
  const roles = await db.query<{ role: string }>('select unnest(enum_range(null::public.team9_role))::text as role')
  assert.deepEqual(roles.rows.map((r) => r.role).sort(), Object.keys(ROLE_PERMISSIONS).sort())

  const seed = await db.query<{ role: string; permissions: string[] }>(
    'select role::text, array_agg(permission order by permission) as permissions from public.role_permissions group by role')
  const fromDatabase = Object.fromEntries(seed.rows.map((r) => [r.role, r.permissions]))
  const fromApp = Object.fromEntries(Object.entries(ROLE_PERMISSIONS)
    .map(([role, granted]) => [role, granted === '*' ? ['*'] : [...granted].sort()]))
  assert.deepEqual(fromApp, fromDatabase)
})

test('only the administrator can read integration logs', async () => {
  await db.exec(`insert into public.integration_logs (direction, source_team, target_team, event_type, idempotency_key)
    values ('outbound', 'team9', 'team5', 'trip.settlement.posted', 'test-1')`)
  assert.equal((await as('administrator', 'select id from public.integration_logs')).length, 1)
  for (const role of ['operational_dispatcher', 'store_keeper', 'fleet_auditor', 'inactive']) {
    assert.equal((await as(role, 'select id from public.integration_logs')).length, 0, role)
  }
})

test('maintenance records: staff read, nobody writes directly, constraints hold', async () => {
  const insert = (odometer: number, due: number) => `insert into public.vehicle_maintenance_records
    (vehicle_id, service_type, performed_at, odometer_km, next_service_due_km)
    select id, 'service', now(), ${odometer}, ${due} from public.vehicles order by vehicle_code limit 1 returning id`

  await db.exec(insert(1000, 6000))
  assert.equal((await as('fleet_auditor', 'select id from public.vehicle_maintenance_records')).length, 1)
  assert.equal((await as('inactive', 'select id from public.vehicle_maintenance_records')).length, 0)
  for (const role of ['administrator', 'operational_dispatcher', 'store_keeper', 'fleet_auditor']) {
    await assert.rejects(as(role, insert(2000, 7000)), /permission denied/, role)
  }
  await assert.rejects(db.exec(insert(5000, 4000)), /check constraint/)

  await db.exec(`insert into public.vehicles (vehicle_code, make, model, plate_number, vehicle_class, service_tier, seating_capacity, ownership_type)
    values ('VH-NEW', 'Toyota', 'Vios', 'NEW-0001', 'Sedan', 'City Ride', 4, 'operator_owned')`)
  const added = await db.query('select service_interval_km, last_service_odometer_km from public.vehicles where vehicle_code = $1', ['VH-NEW'])
  assert.deepEqual(added.rows, [{ service_interval_km: null, last_service_odometer_km: null }])
})
