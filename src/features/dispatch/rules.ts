// Dispatch rules of the mock prototype. They follow the repository SQL except where the team approved
// otherwise: no skipped statuses (so completion only from in_progress), cancellation and no-show only
// before boarding and with a reason, and a required end odometer reading. Enforced in the browser only.
import { worstOutcome, type Check } from '../../lib/compliance.ts'
import type { TripStatus, VehicleStatus } from '../../types/database.ts'
import { formatNumber, humanize } from '../../utils/format.ts'
import { ACTIVE_TRIP_STATUSES } from '../dashboard/logic.ts'
import { driverEligibility, inSentence } from '../drivers/rules.ts'
import type { Driver } from '../drivers/types.ts'
import { vehicleChecks } from '../fleet/rules.ts'
import type { Vehicle } from '../fleet/types.ts'
import type { Booking, Trip } from './types.ts'

export const NEXT_STATUS: Partial<Record<TripStatus, TripStatus>> = {
  assigned: 'driver_en_route', driver_en_route: 'arrived', arrived: 'passenger_onboard',
  passenger_onboard: 'in_progress', in_progress: 'completed',
}
/** Statuses before the passenger boards. */
export const CANCELLABLE_STATUSES: readonly TripStatus[] = ['assigned', 'driver_en_route', 'arrived']
const ON_BOARD: readonly TripStatus[] = ['passenger_onboard', 'in_progress']

export const isOpenStatus = (status: TripStatus): boolean => ACTIVE_TRIP_STATUSES.includes(status)

/** `expired`, `cancelled` and `assigned` bookings are shown but can never be assigned. */
export const isUnassigned = (booking: Pick<Booking, 'status'>): boolean => booking.status === 'new' || booking.status === 'queued'

const isPaymentHeld = (booking: Pick<Booking, 'payment_method' | 'payment_confirmed_at'>): boolean =>
  booking.payment_method !== 'cash' && !booking.payment_confirmed_at

const unmet = (checks: readonly Check[]): string[] =>
  checks.filter((check) => check.outcome !== 'met').map((check) => `${check.label}: ${inSentence(check.detail)}`)

export type PaymentState = 'cash' | 'held' | 'demo_confirmed'
export const PAYMENT_STATE_LABELS: Record<PaymentState, string> = {
  cash: 'Cash', held: 'On hold: digital payment not confirmed', demo_confirmed: 'Mock confirmation (demo data, no payment received)',
}
export const paymentState = (booking: Pick<Booking, 'payment_method' | 'payment_confirmed_at'>): PaymentState =>
  booking.payment_method === 'cash' ? 'cash' : isPaymentHeld(booking) ? 'held' : 'demo_confirmed'

/** Reveals the payment state, so it is withheld from roles that do not manage dispatch. */
export const PAYMENT_HOLD_REASON = 'On hold until the digital payment is confirmed.'

/** Each list is empty when assignment is allowed. All three are checked again at submission. */
export function bookingBlockers(booking: Booking, trips: readonly Trip[]): string[] {
  const reasons: string[] = []
  if (!isUnassigned(booking)) reasons.push(`The booking is ${humanize(booking.status).toLowerCase()}.`)
  else if (isPaymentHeld(booking)) reasons.push(PAYMENT_HOLD_REASON)
  if (trips.some((trip) => trip.booking_id === booking.id)) reasons.push('The booking already has a trip.')
  return reasons
}

export function driverBlockers(driver: Driver, trips: readonly Trip[], today: string): string[] {
  const reasons = unmet(driverEligibility(driver, today).checks)
  if (trips.some((trip) => trip.driver_id === driver.id && isOpenStatus(trip.status))) reasons.push('Already on an active trip.')
  return reasons
}

export function vehicleBlockers(vehicle: Vehicle, trips: readonly Trip[], today: string): string[] {
  const reasons = unmet(vehicleChecks(vehicle, today))
  if (vehicle.status !== 'available') reasons.unshift(`Vehicle status is ${humanize(vehicle.status).toLowerCase()}.`)
  if (trips.some((trip) => trip.vehicle_id === vehicle.id && isOpenStatus(trip.status))) reasons.push('Already on an active trip.')
  return reasons
}

/**
 * Why a status change is refused, or null when it is allowed. Repeating the current status is not a
 * change and is handled by the caller.
 */
export function transitionError(
  from: TripStatus, to: TripStatus, { reason, vehicleStatus }: { reason?: string | null; vehicleStatus: VehicleStatus },
): string | null {
  if (!isOpenStatus(from)) return 'A closed trip cannot change.'
  if (to === 'cancelled' || to === 'no_show') {
    if (!CANCELLABLE_STATUSES.includes(from)) return 'Cancellation and no-show are allowed only before the passenger boards.'
    return reason?.trim() ? null : 'A reason is required.'
  }
  if (NEXT_STATUS[from] !== to) return 'Trip statuses advance one step at a time.'
  // As in the database: a passenger already on board may continue; nothing else proceeds without the vehicle.
  if (to !== 'completed' && from !== 'passenger_onboard' && vehicleStatus !== 'assigned' && vehicleStatus !== 'on_trip') {
    return `The vehicle is ${humanize(vehicleStatus).toLowerCase()} and cannot continue this trip.`
  }
  return null
}

/**
 * The end reading is required. It may not be below the starting reading; a trip saved before version 2
 * has none, so the vehicle's recorded reading is the floor, because an odometer never goes down.
 */
export function endOdometerError(endKm: number | null, trip: Pick<Trip, 'start_odometer_km'>, vehicle: Pick<Vehicle, 'current_odometer_km'>): string | null {
  if (endKm === null || !Number.isFinite(endKm) || endKm < 0) return 'Enter the end odometer reading.'
  if (trip.start_odometer_km !== null) {
    return endKm < trip.start_odometer_km ? `The end reading cannot be below the starting reading of ${formatNumber(trip.start_odometer_km)} km.` : null
  }
  return endKm < vehicle.current_odometer_km ? `The end reading cannot be below the recorded reading of ${formatNumber(vehicle.current_odometer_km)} km.` : null
}

/** Kept with the completion event. A missing starting reading is stated, never filled in. */
export const completionNote = (trip: Pick<Trip, 'start_odometer_km'>): string =>
  trip.start_odometer_km === null ? 'Ride completed. The starting odometer reading was unavailable.' : 'Ride completed.'

/** The vehicle status once an open trip reaches `status`. Other vehicle statuses are left alone. */
export const vehicleStatusDuring = (status: TripStatus, current: VehicleStatus): VehicleStatus =>
  current === 'assigned' && ON_BOARD.includes(status) ? 'on_trip' : current

/**
 * The vehicle status when `tripId` ends. Only a vehicle held by a trip is released; one whose documents
 * are not all current and verified goes to maintenance. Grounded, maintenance and inactive stay as set.
 */
export function releasedVehicleStatus(vehicle: Vehicle, tripId: string, trips: readonly Trip[], today: string): VehicleStatus {
  if (vehicle.status !== 'assigned' && vehicle.status !== 'on_trip') return vehicle.status
  if (trips.some((trip) => trip.id !== tripId && trip.vehicle_id === vehicle.id && isOpenStatus(trip.status))) return vehicle.status
  return worstOutcome(vehicleChecks(vehicle, today)) === 'met' ? 'available' : 'maintenance'
}

/** Warnings for an administrator about an active trip. They never change or end the trip. */
export function tripReviewReasons(trip: Pick<Trip, 'status'>, driver: Driver, vehicle: Vehicle, today: string): string[] {
  if (!isOpenStatus(trip.status)) return []
  const reasons = unmet(driverEligibility(driver, today).checks).map((reason) => `Driver — ${reason}`)
  if (vehicle.status !== 'assigned' && vehicle.status !== 'on_trip') reasons.push(`Vehicle — status is ${humanize(vehicle.status).toLowerCase()}`)
  return [...reasons, ...unmet(vehicleChecks(vehicle, today)).map((reason) => `Vehicle — ${reason}`)]
}
