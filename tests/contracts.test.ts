// src/types/database.ts is written by hand; this compares it with the schema after every migration.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createDatabase } from './support/db.ts'
import { liveState, migration, MIGRATIONS, read } from './support/liveReplica.ts'

const db = await createDatabase()
const source = read('../../src/types/database.ts').replace(/\/\/[^\n]*/g, '')
const keys = (body: string) => [...body.matchAll(/(\w+)\??:/g)].map((match) => match[1]).sort()

before(async () => {
  for (const sql of liveState()) await db.exec(sql)
  for (const name of Object.values(MIGRATIONS)) await db.exec(migration(name))
})
after(() => db.close())

test('table types list exactly the database columns', async () => {
  const rowTypes = new Map([...source.matchAll(/type (\w+Row) = \{([^}]*)\}/g)].map((match) => [match[1], keys(match[2])]))
  const typed = Object.fromEntries([...source.matchAll(/^ {6}(\w+): Table<(\w+Row)/gm)].map((match) => [match[1], rowTypes.get(match[2])]))
  const { rows } = await db.query<{ table_name: string; column_name: string }>(
    `select table_name, column_name from information_schema.columns where table_schema = 'public'`)
  const actual: Record<string, string[]> = {}
  for (const row of rows) (actual[row.table_name] ??= []).push(row.column_name)
  for (const columns of Object.values(actual)) columns.sort()
  assert.deepEqual(typed, actual)
})

test('function types match argument names, and every function a signed-in user can run is typed', async () => {
  const section = source.slice(source.indexOf('Functions: {'), source.indexOf('Enums:'))
  const typed = new Map([...section.matchAll(/(\w+): \{\s*Args: (?:Record<never, never>|\{([^}]*)\})/g)]
    .map((match) => [match[1], keys(match[2] ?? '')]))
  const { rows } = await db.query<{ name: string; args: string; callable: boolean; server: boolean }>(
    `select p.proname as name, coalesce(array_to_string(p.proargnames, ','), '') as args,
        has_function_privilege('authenticated', p.oid, 'execute') as callable,
        has_function_privilege('service_role', p.oid, 'execute') as server
      from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prorettype <> 'trigger'::regtype
        and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')`)
  const reachable = rows.filter((row) => row.callable || (row.server && row.name.startsWith('record_')))
  assert.deepEqual([...typed.keys()].sort(), reachable.map((row) => row.name).sort())
  for (const row of reachable) assert.deepEqual(typed.get(row.name), row.args ? row.args.split(',').sort() : [], row.name)
})
