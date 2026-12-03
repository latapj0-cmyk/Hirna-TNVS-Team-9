import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { seedRecords } from '../src/app/backend/mock/seed.ts'
import { RECORDS_KEY, SCHEMA_VERSION } from '../src/app/backend/mock/storage.ts'
import type { AdvanceStatus } from '../src/features/dispatch/types.ts'
import { NOW, refuses, setup } from './support/records.ts'

type Data = ReturnType<typeof seedRecords>

/** A signed-in setup with direct access to what is stored, for arranging and checking. */
async function dispatchSetup() {
  const context = setup()
  await context.dispatch.listBookings() // writes the seed
  const stored = (): Data => (JSON.parse(context.saved.get(RECORDS_KEY)!) as { data: Data }).data
  const change = (edit: (data: Data) => void) => {
    const data = stored()
    edit(data)
    context.saved.set(RECORDS_KEY, JSON.stringify({ schemaVersion: SCHEMA_VERSION, data }))
  }
  const raw = () => context.saved.get(RECORDS_KEY)
  const booking = (n: number) => stored().bookings.find((b) => b.id === `demo-booking-${n}`)!
  const trip = (id: string) => stored().trips.find((t) => t.id === id)!
  const vehicle = (n: number) => stored().vehicles.find((v) => v.id === `demo-vehicle-${n}`)!
  const events = (id: string) => stored().tripEvents.filter((e) => e.trip_id === id)
  return { ...context, stored, change, raw, booking, trip, vehicle, events }
}
const assignArgs = (booking: number, driver: number, vehicle: number) =>
  [`demo-booking-${booking}`, `demo-driver-${driver}`, `demo-vehicle-${vehicle}`] as const

/** Refused with exactly these fields, leaving storage as it was. */
async function refusedAssignment(
  context: Awaited<ReturnType<typeof dispatchSetup>>, args: readonly [string, string, string], fields: string[], message?: RegExp,
) {
  const before = context.raw()
  await assert.rejects(context.dispatch.assign(...args), (error: unknown) => {
    assert.ok(refuses('blocked')(error), String(error))
    const reasons = (error as { fields: Record<string, string> }).fields
    assert.deepEqual(Object.keys(reasons), fields)
    if (message) assert.match(Object.values(reasons).join(' '), message)
    return true
  })
  assert.equal(context.raw(), before)
}

test('assignment saves the trip, booking, vehicle and event together, and survives a reload', async () => {
  const t = await dispatchSetup()
  const id = await t.dispatch.assign(...assignArgs(4, 2, 1))
  const trip = t.trip(id)
  assert.deepEqual(
    [trip.booking_id, trip.driver_id, trip.vehicle_id, trip.status, trip.assigned_at, trip.start_odometer_km, trip.end_odometer_km, trip.pickup_label],
    ['demo-booking-4', 'demo-driver-2', 'demo-vehicle-1', 'assigned', NOW.toISOString(), 24_600, null, 'Demo pickup 4'])
  assert.equal(t.booking(4).status, 'assigned')
  assert.equal(t.vehicle(1).status, 'assigned')
  assert.deepEqual(t.events(id).map((e) => [e.from_status, e.to_status, e.changed_by]), [[null, 'assigned', 'administrator']])
  const reopened = await t.open().dispatch.getTrip(id)
  assert.equal(reopened?.booking?.trip_id, id)
  assert.equal(reopened?.events.length, 1)
})

test('the mock-confirmed digital booking can be assigned and says it is mock data', async () => {
  const t = await dispatchSetup()
  assert.equal((await t.dispatch.getBooking('demo-booking-10'))?.payment, 'demo_confirmed')
  await t.dispatch.assign(...assignArgs(10, 2, 1))
  assert.equal(t.booking(10).status, 'assigned')
})

test('unconfirmed digital bookings are held, and other statuses cannot be assigned', async () => {
  const t = await dispatchSetup()
  for (const n of [6, 7]) {
    assert.equal((await t.dispatch.getBooking(`demo-booking-${n}`))?.payment, 'held')
    assert.match((await t.dispatch.assignmentOptions(`demo-booking-${n}`)).booking.blockers.join(), /on hold/i)
    await refusedAssignment(t, assignArgs(n, 2, 1), ['booking'], /on hold/i)
  }
  await refusedAssignment(t, assignArgs(8, 2, 1), ['booking'], /cancelled/)
  await refusedAssignment(t, assignArgs(9, 2, 1), ['booking'], /expired/)
  await assert.rejects(t.dispatch.assign('nothing', 'demo-driver-2', 'demo-vehicle-1'), refuses('not_found'))
  await assert.rejects(t.dispatch.assign('demo-booking-4', 'nobody', 'demo-vehicle-1'), refuses('not_found'))
  await assert.rejects(t.dispatch.assign('demo-booking-4', 'demo-driver-2', 'nothing'), refuses('not_found'))
})

test('a duplicate submission creates one trip', async () => {
  const t = await dispatchSetup()
  const before = t.stored().trips.length
  const results = await Promise.allSettled([t.dispatch.assign(...assignArgs(4, 2, 1)), t.dispatch.assign(...assignArgs(4, 2, 1))])
  assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'rejected'])
  assert.equal(t.stored().trips.length, before + 1)
  await refusedAssignment(t, assignArgs(4, 14, 2), ['booking'], /already has a trip/)
})

test('a driver or vehicle never holds two active trips', async () => {
  const t = await dispatchSetup()
  await t.dispatch.assign(...assignArgs(4, 2, 1))
  await refusedAssignment(t, assignArgs(5, 2, 2), ['driver'], /active trip/)
  await refusedAssignment(t, assignArgs(5, 14, 1), ['vehicle'], /active trip/)
  await refusedAssignment(t, assignArgs(5, 3, 4), ['driver', 'vehicle'], /active trip/) // held by a seeded trip
  // Even if the stored vehicle status wrongly says available.
  t.change((data) => { data.vehicles[0].status = 'available' })
  await refusedAssignment(t, assignArgs(5, 14, 1), ['vehicle'], /active trip/)
})

test('a selection that went stale is refused at submission', async () => {
  const stale: [string, (data: Data) => void, string][] = [
    ['driver suspended', (d) => { d.drivers[1].status = 'suspended' }, 'driver'],
    ['license expired', (d) => { d.drivers[1].license_valid_until = '2020-01-01' }, 'driver'],
    ['driver document unverified', (d) => { d.drivers[1].documents[1].is_verified = false }, 'driver'],
    ['vehicle grounded', (d) => { d.vehicles[0].status = 'grounded' }, 'vehicle'],
    ['vehicle in maintenance', (d) => { d.vehicles[0].status = 'maintenance' }, 'vehicle'],
    ['vehicle document expired', (d) => { d.vehicles[0].documents[0].valid_until = '2020-01-01' }, 'vehicle'],
    ['booking cancelled', (d) => { d.bookings[3].status = 'cancelled' }, 'booking'],
  ]
  for (const [name, edit, field] of stale) {
    const t = await dispatchSetup()
    const options = await t.dispatch.assignmentOptions('demo-booking-4')
    assert.deepEqual(options.drivers.find((d) => d.id === 'demo-driver-2')!.blockers, [], name)
    assert.deepEqual(options.vehicles.find((v) => v.id === 'demo-vehicle-1')!.blockers, [], name)
    t.change(edit)
    await refusedAssignment(t, assignArgs(4, 2, 1), [field])
  }
  // Another session takes the same driver first.
  const t = await dispatchSetup()
  await t.dispatch.assignmentOptions('demo-booking-4')
  await t.open().dispatch.assign(...assignArgs(5, 2, 2))
  await refusedAssignment(t, assignArgs(4, 2, 1), ['driver'], /active trip/)
})

test('a trip advances one step at a time to completion, keeping its history', async () => {
  const t = await dispatchSetup()
  const id = await t.dispatch.assign(...assignArgs(4, 2, 1))
  await assert.rejects(t.dispatch.advance(id, 'arrived'), refuses('blocked'))
  await assert.rejects(t.dispatch.complete(id, 25_000), refuses('blocked'))
  const steps: [AdvanceStatus, string][] = [['driver_en_route', 'assigned'], ['arrived', 'assigned'], ['passenger_onboard', 'on_trip'], ['in_progress', 'on_trip']]
  for (const [to, vehicleStatus] of steps) {
    await t.dispatch.advance(id, to)
    const saved = t.raw()
    await t.dispatch.advance(id, to) // a repeated submission changes nothing
    assert.equal(t.raw(), saved)
    assert.equal(t.trip(id).status, to)
    assert.equal(t.vehicle(1).status, vehicleStatus)
    assert.equal(t.trip(id).started_at !== null, vehicleStatus === 'on_trip')
  }
  const before = t.raw()
  await assert.rejects(t.dispatch.advance(id, 'arrived'), refuses('blocked'))
  for (const to of ['completed', 'cancelled', 'no_show', 'assigned']) await assert.rejects(t.dispatch.advance(id, to as AdvanceStatus), refuses('blocked'), to)
  assert.equal(t.raw(), before)

  await t.dispatch.complete(id, 24_650)
  assert.deepEqual([t.trip(id).status, t.trip(id).end_odometer_km, t.trip(id).completed_at], ['completed', 24_650, NOW.toISOString()])
  assert.equal(t.booking(4).status, 'assigned') // there is no completed booking status
  assert.equal((await t.dispatch.getBooking('demo-booking-4'))?.trip_id, id)
  assert.deepEqual([t.vehicle(1).status, t.vehicle(1).current_odometer_km], ['available', 24_650])
  assert.deepEqual(t.vehicle(1).odometer_logs.map((l) => [l.previous_km, l.new_km]), [[24_600, 24_650]])
  assert.deepEqual(t.events(id).map((e) => e.to_status), ['assigned', 'driver_en_route', 'arrived', 'passenger_onboard', 'in_progress', 'completed'])

  const done = t.raw()
  await t.dispatch.complete(id, 99_999) // repeat-safe: the first reading stands
  await assert.rejects(t.dispatch.advance(id, 'in_progress'), refuses('blocked'))
  await assert.rejects(t.dispatch.close(id, 'cancelled', 'x'), refuses('blocked'))
  assert.equal(t.raw(), done)
  await refusedAssignment(t, assignArgs(4, 2, 1), ['booking'])
})

test('completion needs a valid end reading', async () => {
  const t = await dispatchSetup() // demo-trip-3 is in progress, on vehicle 6 at 12,900 km
  const before = t.raw()
  for (const end of [null, Number.NaN, -1, 12_899, '13000' as unknown as number]) {
    await assert.rejects(t.dispatch.complete('demo-trip-3', end), refuses('invalid', 'end_odometer_km'), String(end))
  }
  assert.equal(t.raw(), before)
  await assert.rejects(t.dispatch.complete('demo-trip-2', 99_999), refuses('blocked')) // only just boarded
  await t.dispatch.complete('demo-trip-3', 12_900)
  assert.deepEqual(t.vehicle(6).odometer_logs, []) // unchanged reading, nothing to log
  assert.equal(t.events('demo-trip-3').at(-1)!.note, 'Ride completed.')
})

test('a trip without a starting reading completes against the vehicle reading, and says so', async () => {
  const t = await dispatchSetup()
  t.change((data) => { data.trips[2].start_odometer_km = null })
  await assert.rejects(t.dispatch.complete('demo-trip-3', 12_899), refuses('invalid', 'end_odometer_km'))
  await t.dispatch.complete('demo-trip-3', 12_950)
  assert.equal(t.trip('demo-trip-3').start_odometer_km, null)
  assert.match(t.events('demo-trip-3').at(-1)!.note!, /starting odometer reading was unavailable/)
})

test('a reading raised during the trip is never lowered', async () => {
  const t = await dispatchSetup()
  t.change((data) => { data.vehicles[5].current_odometer_km = 13_500 })
  await t.dispatch.complete('demo-trip-3', 13_000) // above the starting reading
  assert.equal(t.vehicle(6).current_odometer_km, 13_500)
})

test('cancellation and no-show need a reason and happen only before boarding', async () => {
  for (const outcome of ['cancelled', 'no_show'] as const) {
    const t = await dispatchSetup()
    const id = await t.dispatch.assign(...assignArgs(4, 2, 1))
    for (const reason of ['', '   ']) await assert.rejects(t.dispatch.close(id, outcome, reason), refuses('invalid', 'reason'))
    for (const boarded of ['demo-trip-2', 'demo-trip-3']) await assert.rejects(t.dispatch.close(boarded, outcome, 'Sample'), refuses('blocked'))
    await t.dispatch.close(id, outcome, '  Sample reason  ')
    assert.equal(t.trip(id).status, outcome)
    assert.equal(t.booking(4).status, 'cancelled')
    assert.equal(t.vehicle(1).status, 'available')
    assert.deepEqual(t.events(id).map((e) => [e.to_status, e.note]).at(-1), [outcome, 'Sample reason'])
    assert.equal(t.events(id).length, 2)

    const closed = t.raw()
    await t.dispatch.close(id, outcome, 'again') // repeat-safe
    await assert.rejects(t.dispatch.close(id, outcome === 'cancelled' ? 'no_show' : 'cancelled', 'other'), refuses('blocked'))
    await assert.rejects(t.dispatch.advance(id, 'driver_en_route'), refuses('blocked'))
    await assert.rejects(t.dispatch.complete(id, 99_999), refuses('blocked'))
    await assert.rejects(t.dispatch.close(id, 'completed' as 'cancelled', 'x'), refuses('blocked'))
    assert.equal(t.raw(), closed)
    await refusedAssignment(t, assignArgs(4, 2, 1), ['booking'])
    // The driver and vehicle are free again.
    await t.dispatch.assign(...assignArgs(5, 2, 1))
  }
})

test('release holds a noncompliant vehicle in maintenance and leaves a grounded one grounded', async () => {
  const t = await dispatchSetup() // demo-trip-1: vehicle 4, driver en route
  t.change((data) => { data.vehicles[3].documents[0].valid_until = '2020-01-01' })
  await t.dispatch.close('demo-trip-1', 'cancelled', 'Sample')
  assert.equal(t.vehicle(4).status, 'maintenance')

  t.change((data) => { data.vehicles[5].documents[1].is_verified = false })
  await t.dispatch.complete('demo-trip-3', 13_000)
  assert.equal(t.vehicle(6).status, 'maintenance')

  t.change((data) => { data.vehicles[4].status = 'grounded' })
  await t.dispatch.advance('demo-trip-2', 'in_progress') // already on board
  await t.dispatch.complete('demo-trip-2', 31_000)
  assert.equal(t.vehicle(5).status, 'grounded')
})

test('losing eligibility during a trip warns and does not end it', async () => {
  const t = await dispatchSetup()
  assert.deepEqual((await t.dispatch.getTrip('demo-trip-1'))!.review, [])
  t.change((data) => { data.drivers[2].status = 'suspended'; data.vehicles[3].documents[0].valid_until = '2020-01-01' })
  const view = (await t.dispatch.getTrip('demo-trip-1'))!
  assert.equal(view.review.length, 2)
  assert.equal(view.status, 'driver_en_route')
  await t.dispatch.advance('demo-trip-1', 'arrived')
  assert.equal(t.trip('demo-trip-1').status, 'arrived')
})

test('a vehicle set aside before boarding stops progress but can still be cancelled', async () => {
  const t = await dispatchSetup()
  t.change((data) => { data.vehicles[3].status = 'grounded' })
  await assert.rejects(t.dispatch.advance('demo-trip-1', 'arrived'), refuses('blocked'))
  await t.dispatch.close('demo-trip-1', 'cancelled', 'Sample')
  assert.equal(t.vehicle(4).status, 'grounded')
})

test('the auditor reads history but not typed reasons; no role receives passenger data', async () => {
  const t = await dispatchSetup()
  const data0TripId = t.stored().tripEvents[0].trip_id
  await t.dispatch.close('demo-trip-1', 'no_show', 'MARK-REASON Juan, 0917 000 0000')
  t.change((data) => {
    for (const row of [...data.bookings, ...data.trips, ...data.tripEvents]) {
      Object.assign(row, { passenger_reference: 'MARK-PASSENGER', passenger_name: 'MARK-PASSENGER', passenger_mobile: 'MARK-PASSENGER' })
    }
    for (const driver of data.drivers) driver.mobile_number = 'MARK-MOBILE'
  })
  const read = async () => [
    await t.dispatch.listBookings(), await t.dispatch.getBooking('demo-booking-1'), await t.dispatch.listTrips(), await t.dispatch.getTrip('demo-trip-1'),
  ]
  for (const role of ['administrator', 'operational_dispatcher', 'fleet_auditor'] as const) {
    t.session.role = role
    const results: unknown[] = await read()
    if (role !== 'fleet_auditor') results.push(await t.dispatch.assignmentOptions('demo-booking-4'))
    const text = JSON.stringify(results)
    assert.doesNotMatch(text, /MARK-PASSENGER|MARK-MOBILE|passenger_(reference|name|mobile)|mobile_number|lto_license/, role)
    assert.equal(text.includes('MARK-REASON'), role !== 'fleet_auditor', role)
    // The auditor gets no stored note text at all, whichever event it belongs to.
    t.change((data) => { data.tripEvents[0].note = 'MARK-NOTE' })
    const noted = (await t.dispatch.getTrip(data0TripId))!.events
    assert.equal(JSON.stringify(noted).includes('MARK-NOTE'), role !== 'fleet_auditor', role)
    if (role === 'fleet_auditor') assert.ok(noted.every((e) => e.note === null && e.to_status && e.created_at))
    const last = (await t.dispatch.getTrip('demo-trip-1'))!.events.at(-1)!
    assert.deepEqual([last.to_status, last.note_withheld, last.note === null], ['no_show', role === 'fleet_auditor', role === 'fleet_auditor'])
  }
  t.session.role = 'store_keeper'
  await assert.rejects(t.dispatch.listBookings(), refuses('forbidden'))
})

test('simultaneous repeats of a change record it once', async () => {
  const t = await dispatchSetup()
  const twice = async (run: () => Promise<unknown>) => Promise.all([run(), run()])
  const eventCount = (id: string) => t.events(id).length
  let before = eventCount('demo-trip-1')
  await twice(() => t.dispatch.advance('demo-trip-1', 'arrived'))
  assert.equal(eventCount('demo-trip-1'), before + 1)
  await twice(() => t.dispatch.close('demo-trip-1', 'cancelled', 'Sample'))
  assert.equal(eventCount('demo-trip-1'), before + 2)
  before = eventCount('demo-trip-3')
  await twice(() => t.dispatch.complete('demo-trip-3', 13_000))
  assert.equal(eventCount('demo-trip-3'), before + 1)
  assert.equal(t.vehicle(6).odometer_logs.length, 1)
})

test('only dispatch roles receive payment details, and no role receives document or license numbers', async () => {
  const t = await dispatchSetup()
  t.change((data) => {
    for (const driver of data.drivers) {
      Object.assign(driver, { lto_license_number: 'MARK-DOC', ltfrb_accreditation_number: 'MARK-DOC', notes: 'MARK-DOC', email: 'MARK-DOC' })
      for (const document of driver.documents) document.document_number = 'MARK-DOC'
    }
    for (const vehicle of data.vehicles) {
      vehicle.notes = 'MARK-DOC'
      for (const document of vehicle.documents) document.document_number = 'MARK-DOC'
    }
    data.drivers[2].status = 'suspended' // so review warnings are present
  })
  const read = async () => {
    const bookings = await t.dispatch.listBookings()
    const trips = await t.dispatch.listTrips()
    return [
      bookings, await Promise.all(bookings.map((b) => t.dispatch.getBooking(b.id))),
      trips, await Promise.all(trips.map((trip) => t.dispatch.getTrip(trip.id))),
    ] as const
  }
  for (const role of ['administrator', 'operational_dispatcher', 'fleet_auditor'] as const) {
    t.session.role = role
    const results = await read()
    assert.doesNotMatch(JSON.stringify(results), /MARK-DOC|document_number|license_number|accreditation_number/, role)
  }
  const [bookings, , , trips] = await read()
  const all = [...bookings, ...trips.flatMap((trip) => trip?.booking ?? [])]
  for (const b of all) assert.deepEqual([b.payment_method, b.payment, b.quoted_fare, b.currency], [null, null, null, null])
  assert.doesNotMatch(JSON.stringify([bookings, trips]), /gcash|maya|"card"|"cash"|demo_confirmed|payment is confirmed|digital payment/i)
  await assert.rejects(t.dispatch.assignmentOptions('demo-booking-4'), refuses('forbidden'))
  t.session.role = 'operational_dispatcher'
  const held = (await t.dispatch.getBooking('demo-booking-6'))!
  assert.deepEqual([held.payment, typeof held.quoted_fare, held.blockers.length], ['held', 'number', 1])
})

test('storage failures and damaged data leave everything as it was', async () => {
  const t = await dispatchSetup()
  const actions: [string, () => Promise<unknown>][] = [
    ['assign', () => t.dispatch.assign(...assignArgs(4, 2, 1))],
    ['advance', () => t.dispatch.advance('demo-trip-1', 'arrived')],
    ['close', () => t.dispatch.close('demo-trip-1', 'cancelled', 'Sample')],
    ['complete', () => t.dispatch.complete('demo-trip-3', 13_000)],
  ]
  const before = t.raw()
  t.fail.write = true
  for (const [name, run] of actions) await assert.rejects(run(), refuses('storage'), name)
  assert.equal(t.raw(), before)
  t.fail.write = false
  t.fail.read = true
  for (const [name, run] of [...actions, ['listTrips', () => t.dispatch.listTrips()] as const]) await assert.rejects(run(), refuses('storage'), name)
  t.fail.read = false
  t.saved.set(RECORDS_KEY, '{broken')
  for (const [name, run] of actions) await assert.rejects(run(), refuses('corrupt'), name)
  assert.equal(t.raw(), '{broken')
})
