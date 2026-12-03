// One open trip per driver (000010). Local replica of the live project; not a test of the hosted project.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createDatabase } from './support/db.ts'
import { liveState, migration, MIGRATIONS, ROLES, testHelpers, usersSql } from './support/liveReplica.ts'

const db = await createDatabase()
const ids: Record<string, string> = {}
const rows = async (sql: string) => (await db.query<Record<string, string>>(sql)).rows
const one = async (sql: string) => (await rows(sql))[0]

async function dispatcher(expression: string) {
  await db.exec(`set test.uid = '${ids.operational_dispatcher}'; set role authenticated;`)
  try {
    return (await one(`select ${expression} as result`)).result
  } finally {
    await db.exec('reset role; reset test.uid;')
  }
}
const fixture = () => one(`select * from public.test_new_booking('gcash', 100)`)
const assign = (booking: string, driver: string, vehicle: string) =>
  dispatcher(`public.assign_booking('${booking}', '${driver}', '${vehicle}')`)

before(async () => {
  for (const sql of liveState()) await db.exec(sql)
  for (const name of Object.values(MIGRATIONS)) await db.exec(migration(name))
  await db.exec(testHelpers + usersSql())
  for (const role of ROLES) ids[role] = (await one(`select id from public.profiles where role = '${role}'`)).id
})
after(() => db.close())

test('a second open trip for the same driver is refused and leaves nothing behind', async () => {
  const a = await fixture()
  const b = await fixture()
  const trip = await assign(a.booking_id, a.driver_id, a.vehicle_id)
  for (const status of ['driver_en_route', 'arrived', 'passenger_onboard', 'in_progress']) {
    await assert.rejects(assign(b.booking_id, a.driver_id, b.vehicle_id), /trips_one_active_per_driver_idx/, status)
    await dispatcher(`public.advance_trip_status('${trip}', '${status}')`)
  }
  assert.equal((await one(`select status::text from public.vehicles where id = '${b.vehicle_id}'`)).status, 'available')
  assert.equal((await one(`select status::text from public.bookings where id = '${b.booking_id}'`)).status, 'new')

  // The rule holds for direct writes too, not only through assign_booking.
  await assert.rejects(db.exec(`insert into public.trips (booking_id, driver_id, vehicle_id, payment_method)
    values ('${b.booking_id}', '${a.driver_id}', '${b.vehicle_id}', 'gcash')`), /trips_one_active_per_driver_idx/)
})

test('completion, even with payment pending, cancellation and no-show free the driver', async () => {
  const driver = (await fixture()).driver_id
  const endings = [
    async (trip: string) => {
      await dispatcher(`public.advance_trip_status('${trip}', 'in_progress')`)
      assert.equal(await dispatcher(`public.complete_trip('${trip}', 1001)`), 'awaiting_payment')
    },
    (trip: string) => dispatcher(`public.advance_trip_status('${trip}', 'cancelled')`),
    (trip: string) => dispatcher(`public.advance_trip_status('${trip}', 'no_show')`),
  ]
  for (const end of endings) {
    const next = await fixture()
    await end(String(await assign(next.booking_id, driver, next.vehicle_id)))
  }
  const last = await fixture()
  assert.ok(await assign(last.booking_id, driver, last.vehicle_id))
})

test('before 000008, a cash trip that cannot settle stays open and keeps its driver busy', async () => {
  const other = await createDatabase()
  try {
    for (const sql of liveState()) await other.exec(sql)
    const { provisioning, maintenanceBaseline, authorization, digitalPause, driverLimit } = MIGRATIONS
    for (const name of [provisioning, maintenanceBaseline, authorization, digitalPause, driverLimit]) {
      await other.exec(migration(name))
    }
    await other.exec(testHelpers + usersSql())
    const get = async (sql: string) => (await other.query<Record<string, string>>(sql)).rows[0]
    const { id } = await get(`select id from public.profiles where role = 'administrator'`)
    await other.exec(`set test.uid = '${id}'`)
    const a = await get(`select * from public.test_new_booking('cash', 100)`)
    const b = await get(`select * from public.test_new_booking('cash', 100)`)
    await other.exec(`update public.driver_wallets set prepaid_load_balance = 0 where driver_id = '${a.driver_id}'`)
    const { trip } = await get(`select public.assign_booking('${a.booking_id}', '${a.driver_id}', '${a.vehicle_id}') as trip`)
    await other.exec(`select public.advance_trip_status('${trip}', 'in_progress')`)
    await assert.rejects(other.exec(`select public.complete_trip_and_settle('${trip}', 100, 1005, 'k')`), /Insufficient prepaid load/)
    await assert.rejects(other.exec(`select public.assign_booking('${b.booking_id}', '${a.driver_id}', '${b.vehicle_id}')`),
      /trips_one_active_per_driver_idx/)
  } finally {
    await other.close()
  }
})

test('the migration refuses to run while a driver already holds two open trips', async () => {
  const other = await createDatabase()
  try {
    for (const sql of liveState()) await other.exec(sql)
    await other.exec(testHelpers)
    await other.exec(`with d as (select driver_id, vehicle_id, booking_id from public.test_new_booking('cash', 1)),
      e as (select booking_id from public.test_new_booking('cash', 1))
      insert into public.trips (booking_id, driver_id, vehicle_id, payment_method)
      select d.booking_id, d.driver_id, d.vehicle_id, 'cash'::public.payment_method from d
      union all select e.booking_id, d.driver_id, d.vehicle_id, 'cash' from d, e`)
    await assert.rejects(other.exec(migration(MIGRATIONS.driverLimit)), /already hold more than one open trip/)
  } finally {
    await other.close()
  }
})
