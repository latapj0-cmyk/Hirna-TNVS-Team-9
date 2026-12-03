// Runs the verification queries and the order written in docs/deployment-rehearsal.md against a local replica
// of the live project, so the checklist cannot drift from the migrations. Not a hosted rehearsal.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDatabase } from './support/db.ts'
import { liveState, migration, MIGRATIONS, read, rollback } from './support/liveReplica.ts'

const document = read('../../docs/deployment-rehearsal.md').replaceAll('\r\n', '\n')
const checks = [...document.matchAll(/```sql\n-- verify (\w+)\n([\s\S]*?)```/g)].map(([, name, sql]) => ({ name, sql }))
const numbered = (list: string) => list.split(',').map((part) => {
  const name = Object.values(MIGRATIONS).find((value) => Number(value.split('_')[0].slice(-6)) === Number(part))
  assert.ok(name, `unknown migration ${part}`)
  return name
})

test('the rehearsal order, its checks and its rollback order work on a local replica', async () => {
  const order = numbered(document.match(/Order: \*\*([\d, ]+)\.\*\*/)?.[1] ?? '')
  assert.deepEqual(order, Object.values(MIGRATIONS))
  assert.deepEqual(checks.map((check) => check.name), order)
  const rollbackOrder = numbered(document.match(/Roll back in this order: \*\*([\d, ]+)\*\*/)?.[1] ?? '')
  assert.equal(new Set(rollbackOrder).size, order.length)

  const db = await createDatabase()
  try {
    for (const sql of liveState()) await db.exec(sql)
    for (const check of checks) {
      await db.exec(migration(check.name))
      assert.deepEqual((await db.query(check.sql)).rows, [{ ok: true }], check.name)
    }
    const open = await db.query(`select oid::regprocedure::text from pg_proc
      where pronamespace = 'public'::regnamespace and has_function_privilege('anon', oid, 'execute')
        and not exists (select 1 from pg_depend d where d.objid = pg_proc.oid and d.deptype = 'e')`)
    assert.deepEqual(open.rows, [], 'no function is executable by anon after the last step')
    for (const name of rollbackOrder) await db.exec(rollback(name))
  } finally {
    await db.close()
  }
})
