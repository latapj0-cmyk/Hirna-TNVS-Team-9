// Records of the mock dispatch prototype. They carry no passenger name, contact detail or reference. The
// driver's share rate is saved with a trip for the wallet; no dispatch view returns it.
import type { Outcome } from '../../lib/compliance.ts'
import type { Tables } from '../../types/domain.ts'
import type { Driver } from '../drivers/types.ts'
import type { Vehicle } from '../fleet/types.ts'
import type { PaymentState } from './rules.ts'

export type Booking = Pick<Tables<'bookings'>,
  'id' | 'service_type' | 'pickup_label' | 'dropoff_label' | 'payment_method' | 'quoted_fare' | 'currency' | 'status' | 'requested_at'
> & {
  /**
   * Only for GCash, Maya and card. No action sets it. A value here is always mock seed data, never a real
   * payment; unconfirmed digital bookings stay on hold.
   */
  payment_confirmed_at: string | null
}

/**
 * One assignment of a driver and a vehicle. Plates and names are never copied. The nullable fields are
 * unknown on trips saved before version 2 and stay unknown: they are not reconstructed.
 */
export type Trip = Pick<Tables<'trips'>,
  'id' | 'driver_id' | 'vehicle_id' | 'status' | 'assigned_at' | 'started_at' | 'completed_at' | 'start_odometer_km' | 'end_odometer_km'
> & {
  booking_id: string | null
  pickup_label: string
  dropoff_label: string
  /** The driver's share in basis points, saved once at assignment. Null on trips saved before version 3; never filled in later. */
  driver_share_bps: number | null
}

/** Append-only. `from_status` is null for the assignment itself. */
export type TripEvent = Pick<Tables<'trip_status_events'>, 'id' | 'trip_id' | 'from_status' | 'to_status' | 'note' | 'created_at'> & {
  changed_by: 'administrator' | 'operational_dispatcher'
}

// What the repository returns. Every field is picked one by one, so stored data is never exposed by default.

export type BookingView = Pick<Booking, 'id' | 'service_type' | 'pickup_label' | 'dropoff_label' | 'status' | 'requested_at'> & {
  // Payment details go to dispatch roles only. All four are null for a read-only role.
  payment_method: Booking['payment_method'] | null
  quoted_fare: Booking['quoted_fare'] | null
  currency: Booking['currency'] | null
  payment: PaymentState | null
  trip_id: string | null
  /** Why the booking itself cannot be assigned; empty when it can. A read-only role is not told of a payment hold. */
  blockers: string[]
}

export type TripDriver = Pick<Driver, 'id' | 'driver_code' | 'first_name' | 'last_name'>
export type TripVehicle = Pick<Vehicle, 'id' | 'vehicle_code' | 'plate_number' | 'make' | 'model' | 'vehicle_class' | 'current_odometer_km'>

export type TripView = Pick<Trip,
  'id' | 'booking_id' | 'status' | 'assigned_at' | 'started_at' | 'completed_at' | 'start_odometer_km' | 'end_odometer_km' | 'pickup_label' | 'dropoff_label'
> & {
  driver: TripDriver
  vehicle: TripVehicle
  /** Warnings for administrative review. They never change the trip. */
  review: string[]
}

export type TripEventView = Pick<TripEvent, 'id' | 'from_status' | 'to_status' | 'note' | 'created_at' | 'changed_by'> & {
  /** A typed reason exists but is not shown to this role. No note text at all goes to a read-only role. */
  note_withheld: boolean
}

export type TripDetail = TripView & { booking: BookingView | null; events: TripEventView[] }

export type AssignmentOptions = {
  booking: BookingView
  drivers: (TripDriver & { eligibility: Outcome; blockers: string[] })[]
  vehicles: (TripVehicle & { status: Vehicle['status']; compliance: Outcome; blockers: string[] })[]
}

export type AdvanceStatus = 'driver_en_route' | 'arrived' | 'passenger_onboard' | 'in_progress'

export type DispatchRepository = {
  listBookings: () => Promise<BookingView[]>
  getBooking: (id: string) => Promise<BookingView | null>
  listTrips: () => Promise<TripView[]>
  getTrip: (id: string) => Promise<TripDetail | null>
  assignmentOptions: (bookingId: string) => Promise<AssignmentOptions>
  /** Rechecks everything against the stored records and returns the new trip id. */
  assign: (bookingId: string, driverId: string, vehicleId: string) => Promise<string>
  /** Repeating the current status does nothing, so a double submission cannot skip a step. */
  advance: (tripId: string, to: AdvanceStatus) => Promise<void>
  /** Cancellation or no-show, before boarding only. */
  close: (tripId: string, outcome: 'cancelled' | 'no_show', reason: string) => Promise<void>
  complete: (tripId: string, endOdometerKm: number | null) => Promise<void>
}
