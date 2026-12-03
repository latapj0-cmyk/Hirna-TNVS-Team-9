import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMockBackend, DEMO_ACCOUNTS, DEMO_SESSION_KEY } from '../src/app/backend/mock/mockBackend.ts'
import { MOCK_CONFIRMED_BOOKING_ID, seedRecords } from '../src/app/backend/mock/seed.ts'
import { RECORDS_KEY, SCHEMA_VERSION } from '../src/app/backend/mock/storage.ts'
import { addDays, manilaDate } from '../src/utils/datetime.ts'
import type { Team9Role } from '../src/types/database.ts'
import { memory, NOW, refuses, setup } from './support/records.ts'

type Data = ReturnType<typeof seedRecords>

async function dashboardSetup() {
  const { store, values, documents, saved } = memory()
  const signIn = (role: Team9Role) => values.set(DEMO_SESSION_KEY, DEMO_ACCOUNTS.find((a) => a.role === role)!.email)
  signIn('administrator')
  const backend = createMockBackend(store, documents)
  const records = backend.records!
  await records.dispatch.listBookings() // writes the seed
  const stored = (): Data => (JSON.parse(saved.get(RECORDS_KEY)!) as { data: Data }).data
  const change = (edit: (data: Data) => void) => {
    const data = stored()
    edit(data)
    saved.set(RECORDS_KEY, JSON.stringify({ schemaVersion: SCHEMA_VERSION, data }))
  }
  const today = manilaDate(new Date())
  const rides = async (from = addDays(today, -29), to = today) =>
    (await backend.data.loadTrend(from, to)).filter((point) => point.rides > 0).map((point) => [point.date, point.rides, point.revenue])
  const summary = () => backend.data.loadDispatchSummary!()
  return { values, signIn, backend, records, stored, change, today, rides, summary }
}

test('dashboard counts follow the saved records and agree with the queues', async () => {
  const t = await dashboardSetup()
  const start = await t.summary()
  assert.deepEqual(start, { unassigned: 5, ready: 3, held: 2, active: 3, needsReview: 0, completed: 2, cancelled: 1, noShow: 0, undated: 2 })
  assert.equal(await t.backend.data.metrics.trips(), start.active)

  await t.records.dispatch.complete('demo-trip-3', 99_999)
  await t.records.dispatch.close('demo-trip-1', 'no_show', 'Sample')
  const id = await t.records.dispatch.assign('demo-booking-4', 'demo-driver-2', 'demo-vehicle-1')
  await t.records.dispatch.close(id, 'cancelled', 'Sample')
  assert.deepEqual(await t.summary(), { ...start, unassigned: 4, ready: 2, active: 1, completed: 3, cancelled: 2, noShow: 1 })
  assert.equal(await t.backend.data.metrics.trips(), 1)
  const trips = await t.records.dispatch.listTrips()
  for (const [status, count] of [['completed', 3], ['cancelled', 2], ['no_show', 1]] as const) {
    assert.equal(trips.filter((trip) => trip.status === status).length, count, status)
  }
  // Only the completed trip with a date is charted; cancelled and no-show never are.
  assert.deepEqual(await t.rides(), [[t.today, 1, null]])
})

test('the trend uses the Manila completion date and invents none', async () => {
  const t = await dashboardSetup()
  assert.deepEqual(await t.rides(), []) // the starting completed trips have no completion date
  const points = await t.backend.data.loadTrend('2026-01-01', '2026-01-03')
  assert.deepEqual(points.map((p) => [p.date, p.rides, p.revenue]), [['2026-01-01', 0, null], ['2026-01-02', 0, null], ['2026-01-03', 0, null]])

  const past = (data: Data) => data.trips.filter((trip) => trip.status === 'completed')
  t.change((data) => { past(data)[0].completed_at = '2026-01-01T16:30:00Z' }) // 12:30 AM on 2 January in Manila
  assert.deepEqual(await t.rides('2026-01-01', '2026-01-03'), [['2026-01-02', 1, null]])
  t.change((data) => { past(data)[1].completed_at = 'not a date' })
  assert.deepEqual(await t.rides('2026-01-01', '2026-01-03'), [['2026-01-02', 1, null]])
  const summary = await t.summary()
  assert.deepEqual([summary.completed, summary.undated], [2, 1])
})

test('dashboard responses give the auditor nothing restricted, and the store keeper nothing', async () => {
  const t = await dashboardSetup()
  await t.records.dispatch.close('demo-trip-1', 'cancelled', 'MARK-REASON')
  t.change((data) => {
    for (const row of [...data.bookings, ...data.trips]) Object.assign(row, { passenger_name: 'MARK-PASSENGER', passenger_reference: 'MARK-PASSENGER' })
    for (const event of data.tripEvents) event.note = 'MARK-NOTE'
  })
  t.signIn('fleet_auditor')
  const summary = await t.summary()
  assert.deepEqual([summary.ready, summary.held, summary.unassigned, summary.cancelled], [null, null, 5, 2])
  const { queues } = t.backend.data
  const responses = [summary, await t.backend.data.loadTrend(addDays(t.today, -29), t.today), await queues.trips(), await queues.bookings()]
  assert.doesNotMatch(JSON.stringify(responses), /MARK-|gcash|maya|"card"|"cash"|payment|fare|₱|demo_confirmed/i)
  t.signIn('store_keeper')
  await assert.rejects(t.summary(), refuses('forbidden'))
  await assert.rejects(t.backend.data.loadTrend(t.today, t.today), refuses('forbidden'))
})

test('reset restores every collection, and opening the app again changes nothing saved', async () => {
  const t = setup()
  await t.dispatch.listBookings()
  const seeded = (JSON.parse(t.saved.get(RECORDS_KEY)!) as { data: Data }).data
  assert.deepEqual(seeded, seedRecords(NOW))

  await t.dispatch.assign('demo-booking-4', 'demo-driver-2', 'demo-vehicle-1')
  await t.dispatch.complete('demo-trip-3', 99_999)
  await t.dispatch.close('demo-trip-1', 'cancelled', 'Sample')
  await t.drivers.remove('demo-driver-12')
  await t.vehicles.remove('demo-vehicle-9')
  await t.wallet.setRate('city_ride', 8000)
  const changed = t.saved.get(RECORDS_KEY)

  for (let reload = 0; reload < 3; reload++) {
    const app = t.open()
    await app.dispatch.listBookings()
    await app.dispatch.listTrips()
    assert.equal(t.saved.get(RECORDS_KEY), changed)
  }
  await t.reset()
  await t.open().dispatch.listBookings()
  const restored = (JSON.parse(t.saved.get(RECORDS_KEY)!) as { data: Data }).data
  assert.deepEqual(restored, seedRecords(NOW))
  assert.deepEqual([restored.drivers.length, restored.vehicles.length, restored.bookings.length, restored.trips.length], [30, 9, 10, 6])
  assert.equal(restored.bookings.filter((b) => b.id === MOCK_CONFIRMED_BOOKING_ID).length, 1)
})
