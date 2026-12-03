// The only code that reads or writes demo records in browser storage. Everything is one versioned
// document, so a save is all-or-nothing. Unreadable data is never overwritten without a reset.
import { ACTIVE_TRIP_STATUSES } from '../../../features/dashboard/logic.ts'
import { isOpenStatus, isUnassigned } from '../../../features/dispatch/rules.ts'
import type { Booking, Trip, TripEvent } from '../../../features/dispatch/types.ts'
import { DRIVER_STATUSES } from '../../../features/drivers/rules.ts'
import type { Driver } from '../../../features/drivers/types.ts'
import { plateKey, VEHICLE_STATUSES } from '../../../features/fleet/rules.ts'
import type { Vehicle } from '../../../features/fleet/types.ts'
import { RecordsError } from '../../../lib/records.ts'
import type { TripStatus } from '../../../types/database.ts'

export const RECORDS_KEY = 'hirna.demo.records'
export const BACKUP_KEY = `${RECORDS_KEY}.backup`
/** Version 1 data is copied here, unchanged, before it is migrated. */
export const V1_BACKUP_KEY = `${RECORDS_KEY}.v1`
export const SCHEMA_VERSION = 2
/** The one digital booking with a MOCK payment confirmation: seed data only, no payment exists. */
export const MOCK_CONFIRMED_BOOKING_ID = 'demo-booking-10'

export type DemoRecords = { drivers: Driver[]; vehicles: Vehicle[]; bookings: Booking[]; trips: Trip[]; tripEvents: TripEvent[] }

const TRIP_STATUSES: readonly string[] = [...ACTIVE_TRIP_STATUSES, 'completed', 'cancelled', 'no_show'] satisfies TripStatus[]
const BOOKING_STATUSES: readonly string[] = ['new', 'queued', 'assigned', 'cancelled', 'expired']
const PAYMENT_METHODS: readonly string[] = ['gcash', 'card', 'cash', 'maya']
export const isOpenTrip = (trip: Pick<Trip, 'status'>): boolean => isOpenStatus(trip.status)

export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** `migrations[n]` upgrades data from version n to n + 1. */
export type Migrations = Record<number, (data: unknown) => unknown>

export type RecordsStore = {
  read(): DemoRecords
  write(records: DemoRecords): void
  /** Replaces everything with the seed, keeping a copy of what was there. */
  reset(): void
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const hasStrings = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  isObject(value) && keys.every((key) => typeof value[key] === 'string')
const unique = (values: readonly unknown[]) => new Set(values).size === values.length
const isTextOrNull = (value: unknown) => value === null || typeof value === 'string'
const isKmOrNull = (value: unknown) => value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0)

/**
 * Version 1 had no bookings or trip events. Existing trips keep every saved field and get empty ones:
 * no booking link, time, reading or event is made up for them. `startingBookings` must not belong to a trip.
 */
function toVersion2(data: unknown, startingBookings: readonly Booking[]): unknown {
  if (!isObject(data) || !Array.isArray(data.trips)) return data // left for validation to refuse
  const trips = data.trips.map((trip) => isObject(trip)
    ? { ...trip, booking_id: null, started_at: null, completed_at: null, start_odometer_km: null, end_odometer_km: null }
    : trip)
  return { ...data, trips, bookings: startingBookings, tripEvents: [] }
}

/** Structural and uniqueness checks, enough that the screens cannot crash or show duplicates. */
export function isDemoRecords(value: unknown): value is DemoRecords {
  if (!isObject(value)) return false
  const { drivers, vehicles, bookings, trips, tripEvents } = value
  if (!Array.isArray(drivers) || !Array.isArray(vehicles) || !Array.isArray(bookings) || !Array.isArray(trips) || !Array.isArray(tripEvents)) return false
  const driverOk = drivers.every((d) => hasStrings(d, ['id', 'driver_code', 'first_name', 'last_name', 'status', 'created_at'])
    && DRIVER_STATUSES.some((status) => status === d.status) && Array.isArray(d.documents) && d.documents.every(isObject) && Array.isArray(d.lto_dl_codes))
  const vehicleOk = vehicles.every((v) => hasStrings(v, ['id', 'vehicle_code', 'plate_number', 'make', 'model', 'status'])
    && VEHICLE_STATUSES.some((status) => status === v.status) && typeof v.current_odometer_km === 'number'
    && [v.documents, v.maintenance, v.odometer_logs].every((list) => Array.isArray(list) && list.every(isObject)))
  const bookingOk = bookings.every((b) => hasStrings(b, ['id', 'service_type', 'pickup_label', 'dropoff_label', 'payment_method', 'currency', 'status', 'requested_at'])
    && BOOKING_STATUSES.includes(String(b.status)) && PAYMENT_METHODS.includes(String(b.payment_method))
    && typeof b.quoted_fare === 'number' && isTextOrNull(b.payment_confirmed_at))
  const tripOk = trips.every((t) => hasStrings(t, ['id', 'status', 'assigned_at', 'driver_id', 'vehicle_id', 'pickup_label', 'dropoff_label']) && TRIP_STATUSES.includes(String(t.status))
    && [t.booking_id, t.started_at, t.completed_at].every(isTextOrNull) && [t.start_odometer_km, t.end_odometer_km].every(isKmOrNull))
  const eventOk = tripEvents.every((e) => hasStrings(e, ['id', 'trip_id', 'to_status', 'changed_by', 'created_at']) && TRIP_STATUSES.includes(String(e.to_status))
    && (e.from_status === null || TRIP_STATUSES.includes(String(e.from_status))) && isTextOrNull(e.note))
  if (!driverOk || !vehicleOk || !bookingOk || !tripOk || !eventOk) return false

  const records = value as DemoRecords
  const open = records.trips.filter(isOpenTrip)
  return unique(records.drivers.map((d) => d.id)) && unique(records.drivers.map((d) => d.driver_code.toUpperCase()))
    && unique(records.vehicles.map((v) => v.id)) && unique(records.vehicles.map((v) => v.vehicle_code.toUpperCase()))
    && unique(records.vehicles.map((v) => plateKey(v.plate_number)))
    // One open trip per driver and per vehicle. Every trip, open or closed, points at records that exist.
    && unique(records.trips.map((t) => t.id)) && unique(open.map((t) => t.driver_id)) && unique(open.map((t) => t.vehicle_id))
    && records.trips.every((t) => records.drivers.some((d) => d.id === t.driver_id) && records.vehicles.some((v) => v.id === t.vehicle_id))
    // A booking has at most one trip, and a booking with a trip can never look unassigned again.
    && unique(records.bookings.map((b) => b.id)) && unique(records.trips.flatMap((t) => (t.booking_id === null ? [] : [t.booking_id])))
    && records.trips.every((t) => t.booking_id === null || records.bookings.some((b) => b.id === t.booking_id && !isUnassigned(b)))
    && unique(records.tripEvents.map((e) => e.id)) && records.tripEvents.every((e) => records.trips.some((t) => t.id === e.trip_id))
}

export function createRecordsStore(
  store: KeyValueStore, seed: () => DemoRecords,
  migrations: Migrations = {
    1: (data) => {
      const { bookings, trips } = seed()
      // The six starting bookings that wait or are closed. The mock-confirmed one comes with fresh data only.
      return toVersion2(data, bookings.filter((booking) => !booking.payment_confirmed_at && !trips.some((trip) => trip.booking_id === booking.id)))
    },
  },
  version = SCHEMA_VERSION,
): RecordsStore {
  const load = (): string | null => {
    try {
      return store.getItem(RECORDS_KEY)
    } catch {
      throw new RecordsError('storage', 'This browser does not allow access to local storage.')
    }
  }
  const write = (records: DemoRecords) => {
    try {
      store.setItem(RECORDS_KEY, JSON.stringify({ schemaVersion: version, data: records }))
    } catch {
      throw new RecordsError('storage', 'The change was not saved: browser storage is full or blocked.')
    }
  }
  const damaged = () => new RecordsError('corrupt', 'The demo data saved in this browser is damaged. Reset the demo data to continue.')

  /** Saved data from before the mock-confirmed booking gets it once, matched by id. Nothing else changes. */
  const addMockConfirmedBooking = (records: DemoRecords): DemoRecords => {
    if (records.bookings.some((booking) => booking.id === MOCK_CONFIRMED_BOOKING_ID)) return records
    const booking = seed().bookings.find((candidate) => candidate.id === MOCK_CONFIRMED_BOOKING_ID)
    if (!booking) return records
    const updated = { ...records, bookings: [...records.bookings, booking] }
    try { write(updated) } catch { /* reported on the next write; reading still works */ }
    return updated
  }

  return {
    write,
    read() {
      const raw = load()
      if (raw === null) {
        const records = seed()
        // If the first save fails the demo can still be viewed; saving a change reports the problem.
        try { write(records) } catch { /* reported on the next write */ }
        return records
      }
      let envelope: unknown
      try { envelope = JSON.parse(raw) } catch { throw damaged() }
      if (!isObject(envelope) || typeof envelope.schemaVersion !== 'number') throw damaged()
      if (envelope.schemaVersion > version) {
        throw new RecordsError('newer_version', 'The saved demo data comes from a newer version of this app. Update the app, or reset the demo data.')
      }
      let data = envelope.data
      for (let from = envelope.schemaVersion; from < version; from += 1) {
        const migrate = migrations[from]
        if (!migrate) throw damaged()
        data = migrate(data)
      }
      if (!isDemoRecords(data)) throw damaged()
      if (envelope.schemaVersion < version) {
        // Nothing is replaced unless the original has been copied first.
        if (envelope.schemaVersion === 1) {
          try { store.setItem(V1_BACKUP_KEY, raw) } catch {
            throw new RecordsError('storage', 'The saved demo data could not be backed up before updating it, so it was left unchanged.')
          }
        }
        write(data)
      }
      return addMockConfirmedBooking(data)
    },
    reset() {
      const previous = load()
      if (previous !== null) {
        try { store.setItem(BACKUP_KEY, previous) } catch { /* the backup is best effort */ }
      }
      write(seed())
    },
  }
}
