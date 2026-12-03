import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seedRecords } from '../src/app/backend/mock/seed.ts'
import {
  bookingBlockers, completionNote, driverBlockers, endOdometerError, paymentState, PAYMENT_STATE_LABELS, releasedVehicleStatus, transitionError,
  tripReviewReasons, vehicleBlockers, vehicleStatusDuring,
} from '../src/features/dispatch/rules.ts'
import type { TripStatus } from '../src/types/database.ts'
import { NOW, TODAY } from './support/records.ts'

const STATUSES: TripStatus[] = ['assigned', 'driver_en_route', 'arrived', 'passenger_onboard', 'in_progress', 'completed', 'cancelled', 'no_show']

/** Fresh copies each time. Numbers match the demo codes: driver(1) is demo-driver-1. */
function demo() {
  const records = seedRecords(NOW)
  const driver = (n: number) => records.drivers[n - 1]
  const vehicle = (n: number) => records.vehicles[n - 1]
  const booking = (n: number) => records.bookings[n - 1]
  return { records, driver, vehicle, booking }
}

test('only unassigned bookings without a payment hold can be assigned', () => {
  const { records, booking } = demo()
  const blockers = (n: number) => bookingBlockers(booking(n), records.trips)
  assert.deepEqual([blockers(4), blockers(5)], [[], []]) // new and queued, cash
  for (const n of [6, 7]) assert.match(blockers(n).join(), /on hold/i)
  assert.match(blockers(8).join(), /cancelled/)
  assert.match(blockers(9).join(), /expired/)
  assert.match(blockers(1).join(), /assigned.*already has a trip/)
  // A recorded confirmation lifts the hold.
  booking(6).payment_confirmed_at = NOW.toISOString()
  assert.deepEqual(blockers(6), [])
})

test('the one confirmed digital booking is assignable and labelled as mock data', () => {
  const { records, booking } = demo()
  const confirmed = records.bookings.filter((b) => b.payment_confirmed_at !== null)
  assert.deepEqual(confirmed.map((b) => [b.id, b.payment_method, b.status]), [['demo-booking-10', 'gcash', 'new']])
  assert.deepEqual(bookingBlockers(booking(10), records.trips), [])
  assert.deepEqual([4, 6, 10].map((n) => paymentState(booking(n))), ['cash', 'held', 'demo_confirmed'])
  assert.match(PAYMENT_STATE_LABELS.demo_confirmed, /Mock.*no payment received/)
})

test('a missing starting reading is stated in the completion note', () => {
  assert.match(completionNote({ start_odometer_km: null }), /starting odometer reading was unavailable/)
  assert.equal(completionNote({ start_odometer_km: 0 }), 'Ride completed.')
})

test('driver eligibility and open trips block assignment; police clearance has no effect', () => {
  const { records, driver } = demo()
  const blockers = (n: number) => driverBlockers(driver(n), records.trips, TODAY).join(' | ')
  assert.equal(blockers(2), '')
  assert.match(blockers(1), /license: expired/)
  assert.match(blockers(7), /Pending/i)
  assert.match(blockers(8), /Drug test/)
  assert.match(blockers(9), /NBI clearance: recorded but not verified/)
  assert.match(blockers(10), /suspended/i)
  assert.equal(blockers(3), 'Already on an active trip.')
  for (const expiry of ['2020-01-01', '2030-01-01']) {
    driver(2).documents.push({ document_type: 'police_clearance', document_number: null, issued_at: null, valid_until: expiry, is_verified: false })
    assert.equal(blockers(2), '')
    driver(2).documents.pop()
  }
})

test('vehicle status, compliance and open trips block assignment', () => {
  const { records, vehicle } = demo()
  const blockers = (n: number) => vehicleBlockers(vehicle(n), records.trips, TODAY).join(' | ')
  assert.equal(blockers(1), '')
  assert.match(blockers(3), /MVIR.*no record/i)
  assert.match(blockers(4), /status is assigned.*active trip/)
  assert.match(blockers(7), /status is grounded/)
  assert.match(blockers(8), /status is maintenance/)
  assert.match(blockers(9), /status is inactive/)
  vehicle(1).documents[0].is_verified = false
  assert.match(blockers(1), /not verified/)
  // An open trip blocks even if the status was left as available.
  vehicle(5).status = 'available'
  assert.equal(blockers(5), 'Already on an active trip.')
})

test('statuses advance one step; cancel and no-show only before boarding, with a reason', () => {
  const allowed = new Set([
    'assigned>driver_en_route', 'driver_en_route>arrived', 'arrived>passenger_onboard', 'passenger_onboard>in_progress', 'in_progress>completed',
    ...['assigned', 'driver_en_route', 'arrived'].flatMap((from) => [`${from}>cancelled`, `${from}>no_show`]),
  ])
  for (const from of STATUSES) {
    for (const to of STATUSES) {
      const error = transitionError(from, to, { reason: 'Reason', vehicleStatus: 'assigned' })
      assert.equal(error === null, allowed.has(`${from}>${to}`), `${from}>${to}: ${error}`)
    }
  }
  for (const reason of [undefined, null, '', '   ']) {
    for (const to of ['cancelled', 'no_show'] as const) assert.match(transitionError('arrived', to, { reason, vehicleStatus: 'assigned' })!, /reason is required/)
  }
})

test('a vehicle taken out of service stops progress, except for a passenger already on board', () => {
  for (const vehicleStatus of ['grounded', 'maintenance', 'inactive', 'available'] as const) {
    assert.match(transitionError('assigned', 'driver_en_route', { vehicleStatus })!, /cannot continue/)
    assert.equal(transitionError('passenger_onboard', 'in_progress', { vehicleStatus }), null)
    assert.equal(transitionError('in_progress', 'completed', { vehicleStatus }), null)
    assert.equal(transitionError('arrived', 'cancelled', { vehicleStatus, reason: 'x' }), null)
  }
  assert.equal(vehicleStatusDuring('driver_en_route', 'assigned'), 'assigned')
  assert.equal(vehicleStatusDuring('passenger_onboard', 'assigned'), 'on_trip')
  assert.equal(vehicleStatusDuring('in_progress', 'grounded'), 'grounded')
})

test('the end odometer is required and never below the starting reading', () => {
  const vehicle = { current_odometer_km: 500 }
  for (const end of [null, Number.NaN, Infinity, -1]) assert.match(endOdometerError(end, { start_odometer_km: 100 }, vehicle)!, /Enter/)
  assert.match(endOdometerError(99.9, { start_odometer_km: 100 }, vehicle)!, /starting reading of 100/)
  assert.equal(endOdometerError(100, { start_odometer_km: 100 }, vehicle), null)
  // Without a starting reading, the vehicle's own reading is the floor.
  assert.match(endOdometerError(499, { start_odometer_km: null }, vehicle)!, /recorded reading of 500/)
  assert.equal(endOdometerError(500, { start_odometer_km: null }, vehicle), null)
})

test('release holds a noncompliant vehicle in maintenance and never frees one set aside', () => {
  const { records, vehicle } = demo()
  const release = (tripId = 'demo-trip-1') => releasedVehicleStatus(vehicle(4), tripId, records.trips, TODAY)
  assert.equal(release(), 'available')
  assert.equal(release('another-trip'), 'assigned') // demo-trip-1 still holds it
  for (const change of [{ valid_until: '2020-01-01' }, { is_verified: false }, { valid_until: null }]) {
    const document = vehicle(4).documents[0]
    const before = { ...document }
    Object.assign(document, change)
    assert.equal(release(), 'maintenance', JSON.stringify(change))
    Object.assign(document, before)
  }
  vehicle(4).documents.pop()
  assert.equal(release(), 'maintenance')
  for (const status of ['grounded', 'maintenance', 'inactive'] as const) {
    vehicle(4).status = status
    assert.equal(release(), status)
  }
})

test('eligibility lost during a trip raises a warning without changing the trip', () => {
  const { records, driver, vehicle } = demo()
  const trip = records.trips[0]
  const review = () => tripReviewReasons(trip, driver(3), vehicle(4), TODAY)
  assert.deepEqual(review(), [])
  driver(3).status = 'suspended'
  vehicle(4).documents[0].valid_until = '2020-01-01'
  assert.equal(review().length, 2)
  assert.match(review()[0], /^Driver — Driver status: suspended/)
  assert.match(review()[1], /^Vehicle — .*expired/)
  assert.equal(trip.status, 'driver_en_route')
  assert.deepEqual(tripReviewReasons({ status: 'completed' }, driver(3), vehicle(4), TODAY), [])
})

test('seeded data has no passenger details, and its open trips are consistent', () => {
  const { records } = demo()
  assert.doesNotMatch(JSON.stringify([records.bookings, records.trips, records.tripEvents]), /passenger_(reference|name)|mobile|email/)
  for (const trip of records.trips.slice(0, 3)) {
    const vehicle = records.vehicles.find((v) => v.id === trip.vehicle_id)!
    assert.equal(vehicle.status, vehicleStatusDuring(trip.status, 'assigned'))
    assert.equal(trip.start_odometer_km, vehicle.current_odometer_km)
    assert.equal(records.bookings.find((b) => b.id === trip.booking_id)!.status, 'assigned')
    assert.equal(records.tripEvents.filter((e) => e.trip_id === trip.id).at(-1)!.to_status, trip.status)
  }
})
