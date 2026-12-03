// The only code that reads or writes demo records in browser storage. Everything is one versioned
// document, so a save is all-or-nothing. Unreadable data is never overwritten without a reset.
import { ACTIVE_TRIP_STATUSES } from '../../../features/dashboard/logic.ts'
import { DRIVER_STATUSES } from '../../../features/drivers/rules.ts'
import type { Driver } from '../../../features/drivers/types.ts'
import { plateKey, VEHICLE_STATUSES } from '../../../features/fleet/rules.ts'
import type { Vehicle } from '../../../features/fleet/types.ts'
import { RecordsError } from '../../../lib/records.ts'
import type { TripStatus } from '../../../types/database.ts'

export const RECORDS_KEY = 'hirna.demo.records'
export const BACKUP_KEY = `${RECORDS_KEY}.backup`
export const SCHEMA_VERSION = 1

/** A demo trip, open or closed. It references master records by id and never copies names or plates. */
export type DemoTrip = {
  id: string; status: TripStatus; assigned_at: string; driver_id: string; vehicle_id: string
  pickup_label: string; dropoff_label: string
}
export type DemoRecords = { drivers: Driver[]; vehicles: Vehicle[]; trips: DemoTrip[] }

const TRIP_STATUSES: readonly string[] = [...ACTIVE_TRIP_STATUSES, 'completed', 'cancelled', 'no_show'] satisfies TripStatus[]
export const isOpenTrip = (trip: Pick<DemoTrip, 'status'>): boolean => ACTIVE_TRIP_STATUSES.includes(trip.status)

export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** `migrations[n]` upgrades data from version n to n + 1. None are needed while the version is 1. */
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

/** Structural and uniqueness checks, enough that the screens cannot crash or show duplicates. */
export function isDemoRecords(value: unknown): value is DemoRecords {
  if (!isObject(value)) return false
  const { drivers, vehicles, trips } = value
  if (!Array.isArray(drivers) || !Array.isArray(vehicles) || !Array.isArray(trips)) return false
  const driverOk = drivers.every((d) => hasStrings(d, ['id', 'driver_code', 'first_name', 'last_name', 'status', 'created_at'])
    && DRIVER_STATUSES.some((status) => status === d.status) && Array.isArray(d.documents) && d.documents.every(isObject) && Array.isArray(d.lto_dl_codes))
  const vehicleOk = vehicles.every((v) => hasStrings(v, ['id', 'vehicle_code', 'plate_number', 'make', 'model', 'status'])
    && VEHICLE_STATUSES.some((status) => status === v.status) && typeof v.current_odometer_km === 'number'
    && [v.documents, v.maintenance, v.odometer_logs].every((list) => Array.isArray(list) && list.every(isObject)))
  const tripOk = trips.every((t) => hasStrings(t, ['id', 'status', 'assigned_at', 'driver_id', 'vehicle_id', 'pickup_label', 'dropoff_label']) && TRIP_STATUSES.includes(String(t.status)))
  if (!driverOk || !vehicleOk || !tripOk) return false

  const records = value as DemoRecords
  const open = records.trips.filter(isOpenTrip)
  return unique(records.drivers.map((d) => d.id)) && unique(records.drivers.map((d) => d.driver_code.toUpperCase()))
    && unique(records.vehicles.map((v) => v.id)) && unique(records.vehicles.map((v) => v.vehicle_code.toUpperCase()))
    && unique(records.vehicles.map((v) => plateKey(v.plate_number)))
    // One open trip per driver and per vehicle. Every trip, open or closed, points at records that exist.
    && unique(records.trips.map((t) => t.id)) && unique(open.map((t) => t.driver_id)) && unique(open.map((t) => t.vehicle_id))
    && records.trips.every((t) => records.drivers.some((d) => d.id === t.driver_id) && records.vehicles.some((v) => v.id === t.vehicle_id))
}

export function createRecordsStore(
  store: KeyValueStore, seed: () => DemoRecords, migrations: Migrations = {}, version = SCHEMA_VERSION,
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
      if (envelope.schemaVersion < version) write(data)
      return data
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
