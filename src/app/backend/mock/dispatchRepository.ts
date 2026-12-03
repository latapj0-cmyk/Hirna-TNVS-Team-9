// Booking and trip repository over browser storage. Every call re-reads storage, and every change is read,
// checked and saved in one transaction, so a refused or failed action leaves nothing half done and two tabs
// cannot overwrite each other. Role checks and rules here are demo behaviour only, not security.
import {
  bookingBlockers, completionNote, driverBlockers, endOdometerError, paymentState, releasedVehicleStatus,
  transitionError, tripReviewReasons, vehicleBlockers, vehicleStatusDuring, PAYMENT_HOLD_REASON,
} from '../../../features/dispatch/rules.ts'
import type {
  Booking, BookingView, DispatchRepository, Trip, TripDriver, TripEvent, TripEventView, TripVehicle, TripView,
} from '../../../features/dispatch/types.ts'
import { driverEligibility } from '../../../features/drivers/rules.ts'
import type { Driver } from '../../../features/drivers/types.ts'
import { vehicleChecks } from '../../../features/fleet/rules.ts'
import type { Vehicle } from '../../../features/fleet/types.ts'
import { currentShareRule } from '../../../features/wallet/rules.ts'
import { worstOutcome } from '../../../lib/compliance.ts'
import { can, canViewDispatch } from '../../../lib/permissions/permissions.ts'
import { RecordsError } from '../../../lib/records.ts'
import type { Team9Role, TripStatus } from '../../../types/database.ts'
import { manilaDate } from '../../../utils/datetime.ts'
import type { DemoRecords } from './seed.ts'
import { find, newId } from './shared.ts'
import type { RecordsStore } from './storage.ts'

const forbidden = () => new RecordsError('forbidden', 'Your role does not allow this.')

const pickDriver = ({ id, driver_code, first_name, last_name }: Driver): TripDriver => ({ id, driver_code, first_name, last_name })
const pickVehicle = ({ id, vehicle_code, plate_number, make, model, vehicle_class, current_odometer_km }: Vehicle): TripVehicle =>
  ({ id, vehicle_code, plate_number, make, model, vehicle_class, current_odometer_km })

export function createDispatch(
  store: RecordsStore, currentRole: () => Team9Role | null, now: () => Date = () => new Date(),
): DispatchRepository {
  const today = () => manilaDate(now())
  const stamp = () => now().toISOString()

  const reader = (): Team9Role => {
    const role = currentRole()
    if (!role || !canViewDispatch(role)) throw forbidden()
    return role
  }
  const manager = (): 'administrator' | 'operational_dispatcher' => {
    const role = currentRole()
    if (!can(role, 'dispatch.manage') || (role !== 'administrator' && role !== 'operational_dispatcher')) throw forbidden()
    return role
  }

  function bookingView(booking: Booking, records: DemoRecords, role: Team9Role): BookingView {
    const { id, service_type, pickup_label, dropoff_label, payment_method, quoted_fare, currency, status, requested_at } = booking
    const full = can(role, 'dispatch.manage')
    const blockers = bookingBlockers(booking, records.trips)
    return {
      id, service_type, pickup_label, dropoff_label, status, requested_at,
      ...(full
        ? { payment_method, quoted_fare, currency, payment: paymentState(booking) }
        : { payment_method: null, quoted_fare: null, currency: null, payment: null }),
      trip_id: records.trips.find((trip) => trip.booking_id === id)?.id ?? null,
      blockers: full ? blockers : blockers.filter((reason) => reason !== PAYMENT_HOLD_REASON),
    }
  }

  function tripView(trip: Trip, records: DemoRecords): TripView {
    const driver = find(records.drivers, trip.driver_id, 'driver')
    const vehicle = find(records.vehicles, trip.vehicle_id, 'vehicle')
    const { id, booking_id, status, assigned_at, started_at, completed_at, start_odometer_km, end_odometer_km, pickup_label, dropoff_label } = trip
    return {
      id, booking_id, status, assigned_at, started_at, completed_at, start_odometer_km, end_odometer_km, pickup_label, dropoff_label,
      driver: pickDriver(driver), vehicle: pickVehicle(vehicle),
      review: tripReviewReasons(trip, driver, vehicle, today()),
    }
  }

  /**
   * Note text goes to dispatch roles only: stored text is not restricted, so it could name a passenger.
   * Others get the event type, status and time, and learn that a typed reason exists.
   */
  function eventView({ id, from_status, to_status, note, created_at, changed_by }: TripEvent, role: Team9Role): TripEventView {
    const full = can(role, 'dispatch.manage')
    const note_withheld = !full && note !== null && (to_status === 'cancelled' || to_status === 'no_show')
    return { id, from_status, to_status, note: full ? note : null, created_at, changed_by, note_withheld }
  }

  const addEvent = (records: DemoRecords, trip: Trip, from: TripStatus | null, note: string | null, changedBy: TripEvent['changed_by']) =>
    records.tripEvents.push({ id: newId('event'), trip_id: trip.id, from_status: from, to_status: trip.status, note, changed_by: changedBy, created_at: stamp() })

  /** The stored trip with its vehicle, inside a change. */
  function load(records: DemoRecords, tripId: string) {
    const trip = find(records.trips, tripId, 'trip')
    return { trip, vehicle: find(records.vehicles, trip.vehicle_id, 'vehicle') }
  }

  function setVehicleStatus(vehicle: Vehicle, status: Vehicle['status']) {
    if (vehicle.status === status) return
    vehicle.status = status
    vehicle.updated_at = stamp()
  }

  return {
    async listBookings() {
      const role = reader()
      const records = await store.read()
      return records.bookings.map((booking) => bookingView(booking, records, role)).sort((a, b) => a.requested_at.localeCompare(b.requested_at))
    },
    async getBooking(id) {
      const role = reader()
      const records = await store.read()
      const booking = records.bookings.find((candidate) => candidate.id === id)
      return booking ? bookingView(booking, records, role) : null
    },
    async listTrips() {
      reader()
      const records = await store.read()
      return records.trips.map((trip) => tripView(trip, records)).sort((a, b) => b.assigned_at.localeCompare(a.assigned_at))
    },
    async getTrip(id) {
      const role = reader()
      const records = await store.read()
      const trip = records.trips.find((candidate) => candidate.id === id)
      if (!trip) return null
      const booking = records.bookings.find((candidate) => candidate.id === trip.booking_id)
      return {
        ...tripView(trip, records),
        booking: booking ? bookingView(booking, records, role) : null,
        // Stored order is the order in which things happened.
        events: records.tripEvents.filter((event) => event.trip_id === id).map((event) => eventView(event, role)),
      }
    },
    async assignmentOptions(bookingId) {
      const role = manager()
      const records = await store.read()
      const booking = find(records.bookings, bookingId, 'booking')
      return {
        booking: bookingView(booking, records, role),
        drivers: records.drivers.map((driver) => ({
          ...pickDriver(driver), eligibility: driverEligibility(driver, today()).result, blockers: driverBlockers(driver, records.trips, today()),
        })).sort((a, b) => a.driver_code.localeCompare(b.driver_code)),
        vehicles: records.vehicles.map((vehicle) => ({
          ...pickVehicle(vehicle), status: vehicle.status, compliance: worstOutcome(vehicleChecks(vehicle, today())),
          blockers: vehicleBlockers(vehicle, records.trips, today()),
        })).sort((a, b) => a.vehicle_code.localeCompare(b.vehicle_code)),
      }
    },
    async assign(bookingId, driverId, vehicleId) {
      const changedBy = manager()
      // What the screen showed may be out of date, so everything is checked against storage as it is now.
      return store.update((records) => {
        const booking = find(records.bookings, bookingId, 'booking')
        const driver = find(records.drivers, driverId, 'driver')
        const vehicle = find(records.vehicles, vehicleId, 'vehicle')
        const refused: Record<string, string> = {}
        for (const [field, reasons] of [
          ['booking', bookingBlockers(booking, records.trips)],
          ['driver', driverBlockers(driver, records.trips, today())],
          ['vehicle', vehicleBlockers(vehicle, records.trips, today())],
        ] as const) {
          if (reasons.length > 0) refused[field] = reasons.join(' ')
        }
        const rule = currentShareRule(records.fareSplitRules, booking.service_type)
        if (!rule) refused.booking = [refused.booking, 'No driver share rate is set for this service type.'].filter(Boolean).join(' ')
        if (!rule || Object.keys(refused).length > 0) throw new RecordsError('blocked', 'This assignment is not allowed.', refused)

        const trip: Trip = {
          id: newId('trip'), booking_id: booking.id, driver_id: driver.id, vehicle_id: vehicle.id, status: 'assigned',
          assigned_at: stamp(), started_at: null, completed_at: null,
          start_odometer_km: vehicle.current_odometer_km, end_odometer_km: null,
          pickup_label: booking.pickup_label, dropoff_label: booking.dropoff_label,
          // The rate as it is now. A later policy change does not reach this trip.
          driver_share_bps: rule.driver_share_bps,
        }
        records.trips.push(trip)
        booking.status = 'assigned'
        setVehicleStatus(vehicle, 'assigned')
        addEvent(records, trip, null, 'Assigned after demo eligibility and compliance checks.', changedBy)
        return trip.id
      })
    },
    async advance(tripId, to) {
      const changedBy = manager()
      return store.update((records) => {
        const { trip, vehicle } = load(records, tripId)
        if (trip.status === to) return
        const from = trip.status
        // Completion and closing have their own methods, which require a reading or a reason.
        if ((to as TripStatus) === 'completed') throw new RecordsError('blocked', 'Complete the trip with an end odometer reading.')
        if ((to as TripStatus) === 'cancelled' || (to as TripStatus) === 'no_show') throw new RecordsError('blocked', 'Cancellation and no-show need a reason.')
        const error = transitionError(from, to, { vehicleStatus: vehicle.status })
        if (error) throw new RecordsError('blocked', error)
        trip.status = to
        if (to === 'passenger_onboard' || to === 'in_progress') trip.started_at ??= stamp()
        setVehicleStatus(vehicle, vehicleStatusDuring(to, vehicle.status))
        addEvent(records, trip, from, null, changedBy)
      })
    },
    async close(tripId, outcome, reason) {
      const changedBy = manager()
      if (outcome !== 'cancelled' && outcome !== 'no_show') throw new RecordsError('blocked', 'Choose cancellation or no-show.')
      return store.update((records) => {
        const { trip, vehicle } = load(records, tripId)
        if (trip.status === outcome) return
        const from = trip.status
        // First whether the trip can close at all, then whether a reason was given.
        const refused = transitionError(from, outcome, { reason: 'given', vehicleStatus: vehicle.status })
        if (refused) throw new RecordsError('blocked', refused)
        const missing = transitionError(from, outcome, { reason, vehicleStatus: vehicle.status })
        if (missing) throw new RecordsError('invalid', missing, { reason: missing })

        setVehicleStatus(vehicle, releasedVehicleStatus(vehicle, trip.id, records.trips, today()))
        trip.status = outcome
        // Both outcomes cancel the booking; the trip keeps which of the two happened.
        const booking = records.bookings.find((candidate) => candidate.id === trip.booking_id)
        if (booking) booking.status = 'cancelled'
        addEvent(records, trip, from, reason.trim(), changedBy)
      })
    },
    async complete(tripId, endOdometerKm) {
      const changedBy = manager()
      return store.update((records) => {
        const { trip, vehicle } = load(records, tripId)
        if (trip.status === 'completed') return
        const from = trip.status
        const refused = transitionError(from, 'completed', { vehicleStatus: vehicle.status })
        if (refused) throw new RecordsError('blocked', refused)
        const invalid = endOdometerError(endOdometerKm, trip, vehicle)
        if (invalid || endOdometerKm === null) {
          const message = invalid ?? 'Enter the end odometer reading.'
          throw new RecordsError('invalid', message, { end_odometer_km: message })
        }

        trip.status = 'completed'
        trip.completed_at = stamp()
        trip.end_odometer_km = endOdometerKm
        // The vehicle's reading never goes down, even if it was raised during the trip.
        if (endOdometerKm > vehicle.current_odometer_km) {
          vehicle.odometer_logs.push({
            id: newId('odometer'), previous_km: vehicle.current_odometer_km, new_km: endOdometerKm, source: 'completed trip (demo)', recorded_at: stamp(),
          })
          vehicle.current_odometer_km = endOdometerKm
          vehicle.updated_at = stamp()
        }
        setVehicleStatus(vehicle, releasedVehicleStatus(vehicle, trip.id, records.trips, today()))
        // The booking stays `assigned`: booking and trip statuses are separate.
        addEvent(records, trip, from, completionNote(trip), changedBy)
      })
    },
  }
}
