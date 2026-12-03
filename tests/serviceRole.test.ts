// Which functions server code (service_role) can execute before and after 000001 and 000003, and that both
// rollbacks give them back. Local replica of the live function grants; not a test of the hosted project.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDatabase } from './support/db.ts'
import { liveState, migration, MIGRATIONS, rollback } from './support/liveReplica.ts'

test('000001 and 000003 remove exactly these functions from service_role, reversibly', async () => {
  const db = await createDatabase()
  try {
    for (const sql of liveState()) await db.exec(sql)
    const executable = async () => (await db.query<{ name: string }>(`select proname as name from pg_proc
      where pronamespace = 'public'::regnamespace and has_function_privilege('service_role', oid, 'execute')
        and not exists (select 1 from pg_depend d where d.objid = pg_proc.oid and d.deptype = 'e')
      order by proname`)).rows.map((row) => row.name)
    const tables = async () => (await db.query(`select c.relname, a.privilege_type from pg_class c
      cross join lateral aclexplode(c.relacl) a join pg_roles r on r.oid = a.grantee and r.rolname = 'service_role'
      where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' order by 1, 2`)).rows

    const before = await executable()
    const tablesBefore = await tables()
    assert.deepEqual(before, ['advance_trip_status', 'current_team9_role', 'driver_is_dispatch_eligible',
      'handle_new_auth_user', 'has_team9_role', 'set_updated_at', 'simulate_team10_booking', 'vehicle_is_dispatch_eligible'])
    for (const name of [MIGRATIONS.provisioning, MIGRATIONS.authorization]) await db.exec(migration(name))
    assert.deepEqual(await executable(), [])
    assert.deepEqual(await tables(), tablesBefore, 'service_role table privileges are not changed')
    for (const name of [MIGRATIONS.authorization, MIGRATIONS.provisioning]) await db.exec(rollback(name))
    assert.deepEqual(await executable(), before)
  } finally {
    await db.close()
  }
})
