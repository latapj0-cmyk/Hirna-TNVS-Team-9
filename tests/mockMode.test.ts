import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { resolveAppMode, supabaseDefines } from '../src/app/backend/appMode.ts'
import { createMockBackend, DEMO_ACCOUNTS } from '../src/app/backend/mock/mockBackend.ts'
import { seedRecords } from '../src/app/backend/mock/seed.ts'
import { isOpenTrip } from '../src/app/backend/mock/storage.ts'
import { QUEUES } from '../src/features/dashboard/queues.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

test('mock is the default and unknown modes are rejected', () => {
  for (const enable of [undefined, 'false', 'true']) {
    for (const value of [undefined, '', '  ', 'mock']) assert.equal(resolveAppMode(value, enable), 'mock')
    for (const value of ['Supabase', 'live', 'supbase']) assert.throws(() => resolveAppMode(value, enable), /Unknown VITE_APP_MODE/)
  }
})

test('supabase mode needs the explicit confirmation and never falls back', () => {
  assert.equal(resolveAppMode('supabase', 'true'), 'supabase')
  for (const enable of [undefined, '', 'false', 'TRUE', '1', 'yes']) {
    assert.throws(() => resolveAppMode('supabase', enable), /VITE_ENABLE_SUPABASE=true/)
  }
})

test('supabase settings are blanked unless supabase mode is confirmed', () => {
  const settings = { VITE_SUPABASE_URL: 'x', VITE_SUPABASE_OTHER_KEY: 'x', VITE_PUBLIC_TITLE: 'x' }
  const blanked = {
    'import.meta.env.VITE_SUPABASE_URL': '""',
    'import.meta.env.VITE_SUPABASE_ANON_KEY': '""',
    'import.meta.env.VITE_SUPABASE_OTHER_KEY': '""',
  }
  for (const [VITE_APP_MODE, VITE_ENABLE_SUPABASE] of [[undefined, undefined], ['mock', 'true'], ['supabase', undefined], ['supabase', 'false'], ['supbase', 'true']]) {
    assert.deepEqual(supabaseDefines({ ...settings, VITE_APP_MODE, VITE_ENABLE_SUPABASE }), blanked)
  }
  assert.deepEqual(supabaseDefines({ ...settings, VITE_APP_MODE: 'supabase', VITE_ENABLE_SUPABASE: 'true' }), {})
})

test('the example configuration does not enable supabase', () => {
  const example = readFileSync(resolve(ROOT, '.env.example'), 'utf8')
  assert.match(example, /^VITE_APP_MODE=mock\r?$/m)
  assert.match(example, /^VITE_ENABLE_SUPABASE=false\r?$/m)
  assert.match(example, /^VITE_SUPABASE_URL=\r?$/m)
  assert.match(example, /^VITE_SUPABASE_ANON_KEY=\r?$/m)
})

/** Every module reachable through static, value-carrying imports. Dynamic import() is not followed. */
function staticGraph(entry: string, seen = new Set<string>(), packages = new Set<string>()) {
  const file = resolve(ROOT, entry)
  if (seen.has(file) || !/\.tsx?$/.test(file) || !existsSync(file)) return { seen, packages }
  seen.add(file)
  const source = readFileSync(file, 'utf8')
  for (const [, clause, specifier] of source.matchAll(/^(?:import|export)\s+([^'"]*?from\s+)?['"]([^'"]+)['"]/gm)) {
    if (clause?.startsWith('type ')) continue
    if (specifier.startsWith('.')) staticGraph(resolve(dirname(file), specifier), seen, packages)
    else packages.add(specifier)
  }
  return { seen, packages }
}

test('neither app startup nor the mock backend statically reaches Supabase', () => {
  for (const entry of ['src/main.tsx', 'src/app/backend/mock/mockBackend.ts']) {
    const { seen, packages } = staticGraph(entry)
    assert.ok(seen.size > 3, `${entry}: import graph was not walked`)
    assert.ok(!packages.has('@supabase/supabase-js'), `${entry} imports supabase-js`)
    const offending = [...seen].filter((file) => /lib[\\/]supabase|[\\/]services[\\/]|supabaseBackend/.test(file))
    assert.deepEqual(offending, [], entry)
  }
  // The walker does find the client where it is expected.
  assert.ok(staticGraph('src/app/backend/supabaseBackend.ts').packages.has('@supabase/supabase-js'))
})

function memoryStore() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
  }
}

test('demo sign-in covers the four roles, restores and signs out', async () => {
  const store = memoryStore()
  const { auth } = createMockBackend(store)
  assert.deepEqual(DEMO_ACCOUNTS.map((a) => a.role), ['administrator', 'operational_dispatcher', 'store_keeper', 'fleet_auditor'])
  assert.equal(await auth.signIn('someone@example.com', 'x'), 'Unknown demo account.')

  const seen: (string | null)[] = []
  const unsubscribe = auth.subscribe((id) => seen.push(id))
  await Promise.resolve()
  for (const account of DEMO_ACCOUNTS) {
    assert.equal(await auth.signIn(account.email, ''), null)
    assert.equal((await auth.loadProfile(account.email)).profile?.role, account.role)
  }
  // A new instance, as after a reload, restores the last session.
  let restored: string | null = null
  createMockBackend(store).auth.subscribe((id) => { restored = id })
  await Promise.resolve()
  assert.equal(restored, DEMO_ACCOUNTS[3].email)

  await auth.signOut()
  unsubscribe()
  assert.deepEqual([seen[0], seen.at(-1), seen.length], [null, null, 6])
})

test('demo queues are populated, fictional and agree with their counts', async () => {
  const { auth, data } = createMockBackend(memoryStore())
  await auth.signIn(DEMO_ACCOUNTS[0].email, '')
  for (const queue of QUEUES) {
    const table = await data.queues[queue.key]()
    assert.ok(table.rows.length > 0, `${queue.key} is empty`)
    assert.equal(await data.metrics[queue.key](), table.total)
    assert.equal(new Set(table.rows.map((row) => row.id)).size, table.rows.length)
    for (const row of table.rows) assert.equal(row.cells.length, table.columns.length)
  }
  for (const row of (await data.queues.drivers()).rows) {
    assert.match(row.cells[0], /^DEMO-/)
    assert.equal(row.cells[2], '—') // no phone numbers
  }
  for (const row of (await data.queues.vehicles()).rows) assert.match(row.cells[1], /^DEMO /)
  // Active trips use demo vehicles that exist and are not listed as available.
  const records = seedRecords(new Date())
  for (const trip of records.trips.filter(isOpenTrip)) {
    const vehicle = records.vehicles.find((v) => v.id === trip.vehicle_id)
    assert.ok(vehicle, `unknown vehicle ${trip.vehicle_id}`)
    assert.notEqual(vehicle.status, 'available', `${vehicle.plate_number} is both available and on a trip`)
    assert.ok(records.drivers.some((d) => d.id === trip.driver_id), `unknown driver ${trip.driver_id}`)
  }
  assert.deepEqual((await data.loadIntegrationHealth()).map((row) => row.team), ['team5', 'team6', 'team10'])
})
