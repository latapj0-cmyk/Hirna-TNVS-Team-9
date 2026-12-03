// What each rollback restores, and which migrations apply on their own, on a local replica of the live
// project. Not a test of the hosted project.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { liveState, migration, MIGRATIONS as M, rollback, testHelpers, usersSql } from './support/liveReplica.ts'
import { createDatabase, type TestDb } from './support/db.ts'
import { difference, MAINTENANCE_NOT_RESTORED, SNAPSHOT } from './support/snapshot.ts'

async function database(...applied: string[]) {
  const db = await createDatabase()
  for (const sql of liveState()) await db.exec(sql)
  for (const name of applied) await db.exec(migration(name))
  return db
}
const snapshot = async (db: TestDb) =>
  new Map((await db.query<{ key: string; value: string }>(SNAPSHOT)).rows.map((row) => [row.key, row.value]))

const ORDER = Object.values(M)
const EXACT = [M.provisioning, M.maintenanceBaseline, M.authorization, M.vehicleState, M.driverLimit, M.digitalPause]
// New tables, columns and types that a rollback keeps on purpose, because they hold data.
const KEPT: Record<string, RegExp> = {
  [M.inventory]: /stock_movements/,
  [M.maintenance]: /service_config_|vehicle_maintenance_records|maintenance_verified/,
  [M.fares]: /trip_fare_adjustments|trip_meter_readings/,
  [M.completion]: /cash_collections|payment_status|trips_unsettled_idx/,
  [M.digitalPayments]: /booking_payment_confirmations/,
}

for (const [index, name] of ORDER.entries()) {
  test(`rollback of ${name}`, async () => {
    const db = await database(...ORDER.slice(0, index))
    try {
      const before = await snapshot(db)
      await db.exec(migration(name))
      await db.exec(rollback(name))
      const { changed, left } = difference(before, await snapshot(db))
      assert.deepEqual(changed, name === M.maintenance ? MAINTENANCE_NOT_RESTORED : [])
      if (EXACT.includes(name as (typeof EXACT)[number])) assert.deepEqual(left, [], 'expected an exact restore')
      else {
        assert.ok(left.length > 0)
        for (const key of left) assert.match(key, KEPT[name], `unexpected leftover: ${key}`)
        assert.ok(!left.some((key) => key.startsWith('function ') || key.startsWith('trigger ')), left.join())
      }
    } finally {
      await db.close()
    }
  })
}

test('rolling everything back, newest first, leaves only kept data structures and the maintenance defaults', async () => {
  const db = await database()
  try {
    const before = await snapshot(db)
    for (const name of ORDER) await db.exec(migration(name))
    for (const name of [...ORDER].reverse()) await db.exec(rollback(name))
    const { changed, left } = difference(before, await snapshot(db))
    assert.deepEqual(changed, MAINTENANCE_NOT_RESTORED)
    assert.ok(!left.some((key) => /^(function|trigger|column grant) /.test(key)), left.join())
  } finally {
    await db.close()
  }
})

test('inventory, maintenance and fare migrations each apply without the others', async () => {
  for (const name of [M.vehicleState, M.inventory, M.maintenance, M.fares]) {
    const db = await database(M.provisioning, M.maintenanceBaseline, M.authorization, name)
    await db.close()
  }
})

test('dependent migrations refuse to run out of order', async () => {
  const db = await database(M.maintenanceBaseline)
  const refuses = async (name: string) => {
    await assert.rejects(db.exec(migration(name)), /Apply 2026/, name)
    await db.exec('rollback')
  }
  try {
    await refuses(M.authorization) // without 000001
    await db.exec(migration(M.provisioning))
    for (const name of [M.vehicleState, M.inventory, M.maintenance, M.fares]) await refuses(name)
    await db.exec(migration(M.authorization))
    await refuses(M.completion)
    await refuses(M.digitalPayments)
  } finally {
    await db.close()
  }
})

test('rollbacks refuse to run out of order or over unsettled trips', async () => {
  const db = await database(...ORDER)
  const refuses = async (name: string, reason: RegExp) => {
    await assert.rejects(db.exec(rollback(name)), reason, name)
    await db.exec('rollback')
  }
  try {
    await refuses(M.authorization, /Roll back 20261203000004/)
    await refuses(M.vehicleState, /Roll back 20261203000008/)
    await refuses(M.fares, /Roll back 20261203000008/)
    await refuses(M.completion, /Roll back 20261203000009/)
    await db.exec(rollback(M.digitalPayments))
    await db.exec(testHelpers)
    await db.exec(`insert into public.trips (booking_id, driver_id, vehicle_id, payment_method, status)
      select booking_id, driver_id, vehicle_id, 'gcash', 'completed' from public.test_new_booking('gcash', 1)`)
    await refuses(M.completion, /still unsettled/)
  } finally {
    await db.close()
  }
})

test('the full chain leaves no overlapping write policy or duplicate index', async () => {
  const db = await database(...ORDER)
  try {
    const overlaps = await db.query(`select tablename, cmd from (
        select tablename, unnest(case cmd when 'ALL' then array['INSERT','UPDATE','DELETE'] else array[cmd] end) as cmd
        from pg_policies where schemaname = 'public' and permissive = 'PERMISSIVE') p
      where cmd <> 'SELECT' group by tablename, cmd having count(*) > 1`)
    assert.deepEqual(overlaps.rows, [])
    const duplicates = await db.query(`select indrelid::regclass::text from pg_index i
      join pg_class c on c.oid = i.indrelid where c.relnamespace = 'public'::regnamespace
      group by indrelid, indkey::text, coalesce(pg_get_expr(indpred, indrelid), '') having count(*) > 1`)
    assert.deepEqual(duplicates.rows, [])
  } finally {
    await db.close()
  }
})

test('with only 000004, the existing settlement function no longer releases a grounded vehicle', async () => {
  const db = await database(M.provisioning, M.maintenanceBaseline, M.authorization, M.vehicleState)
  try {
    await db.exec(testHelpers + usersSql())
    const one = async (sql: string) => (await db.query<Record<string, string>>(sql)).rows[0]
    const { id: admin } = await one(`select id from public.profiles where role = 'administrator'`)
    await db.exec(`set test.uid = '${admin}'`)
    const row = await one(`select * from public.test_new_booking('gcash', 100)`)
    const { trip } = await one(`select public.assign_booking('${row.booking_id}', '${row.driver_id}', '${row.vehicle_id}') as trip`)
    await db.exec(`select public.advance_trip_status('${trip}', 'in_progress')`)
    await db.exec(`update public.vehicles set status = 'grounded' where id = '${row.vehicle_id}'`)
    await db.exec(`select public.complete_trip_and_settle('${trip}', 100, 1005, 'k')`)
    assert.equal((await one(`select status::text from public.vehicles where id = '${row.vehicle_id}'`)).status, 'grounded')
  } finally {
    await db.close()
  }
})
