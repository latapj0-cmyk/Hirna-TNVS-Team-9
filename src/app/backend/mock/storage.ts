// The only code that reads or writes demo records. Everything is one versioned document, so a save is
// all-or-nothing, and every change reads, checks and saves inside one database transaction, so two tabs
// cannot overwrite each other. Unreadable data is never replaced without a reset.
import { ACTIVE_TRIP_STATUSES } from '../../../features/dashboard/logic.ts'
import { isOpenStatus, isUnassigned } from '../../../features/dispatch/rules.ts'
import type { Booking, Trip } from '../../../features/dispatch/types.ts'
import { DRIVER_STATUSES } from '../../../features/drivers/rules.ts'
import { plateKey, VEHICLE_STATUSES } from '../../../features/fleet/rules.ts'
import { isShareBps, isWhole, ledgerAgrees, SERVICE_TYPES, WALLET_KINDS } from '../../../features/wallet/rules.ts'
import { RecordsError } from '../../../lib/records.ts'
import type { TripStatus } from '../../../types/database.ts'
import type { DocumentStore } from './documentStore.ts'
import { MOCK_CONFIRMED_BOOKING_ID, seedOperations, seedRecords, startWallets, type DemoRecords, type Operations } from './seed.ts'

/** The current document and its backups, in IndexedDB. */
export const RECORDS_KEY = 'records'
/** Versions 1 and 2 were kept in localStorage under this key. It is only ever read, never changed or removed. */
export const LEGACY_RECORDS_KEY = 'hirna.demo.records'
export const SCHEMA_VERSION = 3

const TRIP_STATUSES: readonly string[] = [...ACTIVE_TRIP_STATUSES, 'completed', 'cancelled', 'no_show'] satisfies TripStatus[]
const BOOKING_STATUSES: readonly string[] = ['new', 'queued', 'assigned', 'cancelled', 'expired']
const PAYMENT_METHODS: readonly string[] = ['gcash', 'card', 'cash', 'maya']
export const isOpenTrip = (trip: Pick<Trip, 'status'>): boolean => isOpenStatus(trip.status)

export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export type RecordsStore = {
  /** Creates or upgrades the records the first time; after that, reading never writes. */
  read: () => Promise<DemoRecords>
  /**
   * The only way to change records. `change` gets the records as they are now and edits them in place; the
   * result is checked and saved in the same transaction. It must be synchronous, and if it throws nothing is
   * saved. Resolves after the commit.
   */
  update: <Result>(change: (records: DemoRecords) => Result) => Promise<Result>
  /** Replaces everything with new demo data, after keeping a copy of what was there under a new key. */
  reset: () => Promise<void>
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const hasStrings = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  isObject(value) && keys.every((key) => typeof value[key] === 'string')
const unique = (values: readonly unknown[]) => new Set(values).size === values.length
const isTextOrNull = (value: unknown) => value === null || typeof value === 'string'
const isKmOrNull = (value: unknown) => value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0)

/** Structural and uniqueness checks, enough that the screens cannot crash or show duplicates. */
function isOperations(value: unknown): value is Operations {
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

  const records = value as Operations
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

/** The operational checks, plus wallets, ledger, rates and the opening balances that were granted. */
export function isDemoRecords(value: unknown): value is DemoRecords {
  if (!isOperations(value)) return false
  const { walletSetup: setup, fareSplitRules: rules, driverWallets: wallets, walletTransactions: ledger } = value as Operations & Record<string, unknown>
  if (!hasStrings(setup, ['source', 'created_at', 'eligibility_reference_date']) || !Array.isArray(rules) || !Array.isArray(wallets) || !Array.isArray(ledger)) return false
  const granted = setup.opening_balance_driver_ids
  const setupOk = ['seed', 'upgrade'].includes(String(setup.source)) && isTextOrNull(setup.backup_key)
    && (setup.from_version === null || isWhole(setup.from_version, 1)) && Array.isArray(granted) && granted.every((id) => typeof id === 'string')
  const ruleOk = rules.every((r) => hasStrings(r, ['id', 'service_type', 'effective_from', 'changed_by']) && SERVICE_TYPES.some((service) => service === r.service_type)
    && isShareBps(r.driver_share_bps) && typeof r.is_active === 'boolean' && (r.is_active ? r.effective_until === null : typeof r.effective_until === 'string'))
  const walletOk = wallets.every((w) => hasStrings(w, ['driver_id', 'updated_at']) && w.currency === 'PHP'
    && isWhole(w.earned_payout_centavos, 0) && isWhole(w.prepaid_load_centavos, 0))
  const ledgerOk = ledger.every((e) => hasStrings(e, ['id', 'driver_id', 'description', 'created_at']) && WALLET_KINDS.some((kind) => kind === e.wallet_kind)
    && e.transaction_type === 'opening_balance' && e.direction === 'credit' && e.trip_id === null
    && isWhole(e.amount_centavos, 1) && isWhole(e.balance_after_centavos, 0))
  const shareOk = value.trips.every((t) => t.driver_share_bps === null || isShareBps(t.driver_share_bps))
  if (!setupOk || !ruleOk || !walletOk || !ledgerOk || !shareOk) return false

  const records = value as DemoRecords
  const drivers = new Set(records.drivers.map((d) => d.id))
  return unique(records.fareSplitRules.map((r) => r.id))
    && SERVICE_TYPES.every((service) => records.fareSplitRules.filter((r) => r.service_type === service && r.is_active).length === 1)
    // Exactly one wallet per driver, and no wallet or entry without one.
    && unique(records.driverWallets.map((w) => w.driver_id)) && records.driverWallets.length === drivers.size
    && records.driverWallets.every((w) => drivers.has(w.driver_id)) && records.walletTransactions.every((e) => drivers.has(e.driver_id))
    && unique(records.walletTransactions.map((e) => e.id)) && ledgerAgrees(records.driverWallets, records.walletTransactions)
    // Each granted driver has one opening entry per balance, and nobody else has any.
    && sameList(records.walletTransactions.map((e) => `${e.driver_id} ${e.wallet_kind}`),
      records.walletSetup.opening_balance_driver_ids.flatMap((id) => WALLET_KINDS.map((kind) => `${id} ${kind}`)))
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())

/**
 * Version 1 had no bookings or trip events. Existing trips keep every saved field and get empty ones:
 * no booking link, time, reading or event is made up for them.
 */
function toVersion2(data: unknown, seeded: Operations): unknown {
  if (!isObject(data) || !Array.isArray(data.trips)) return data // left for validation to refuse
  const trips = data.trips.map((trip) => isObject(trip)
    ? { ...trip, booking_id: null, started_at: null, completed_at: null, start_odometer_km: null, end_odometer_km: null }
    : trip)
  // Only the starting bookings that belong to no trip.
  const bookings = seeded.bookings.filter((booking) => !seeded.trips.some((trip) => trip.booking_id === booking.id))
  return { ...data, trips, bookings, tripEvents: [] }
}

/** Every record is kept. No rate, booking link, settlement or earning is made up for an existing trip. */
function toVersion3(data: Operations, seeded: Operations, now: Date, fromVersion: number, backupKey: string): DemoRecords {
  // Data saved before the mock-confirmed booking existed gets it once, matched by id.
  const missing: Booking[] = data.bookings.some((booking) => booking.id === MOCK_CONFIRMED_BOOKING_ID) ? []
    : seeded.bookings.filter((booking) => booking.id === MOCK_CONFIRMED_BOOKING_ID)
  return {
    ...data,
    bookings: [...data.bookings, ...missing],
    trips: data.trips.map((trip) => ({ ...trip, driver_share_bps: null })),
    ...startWallets(data.drivers, now, { source: 'upgrade', from_version: fromVersion, backup_key: backupKey }),
  }
}

const damaged = () => new RecordsError('corrupt', 'The demo data saved in this browser is damaged. Reset the demo data to continue.')
const newer = () => new RecordsError('newer_version', 'The saved demo data comes from a newer version of this app. Update the app, or reset the demo data.')

function openEnvelope(text: string): { version: number; data: unknown } {
  let envelope: unknown
  try { envelope = JSON.parse(text) } catch { throw damaged() }
  if (!isObject(envelope) || typeof envelope.schemaVersion !== 'number') throw damaged()
  if (envelope.schemaVersion > SCHEMA_VERSION) throw newer()
  return { version: envelope.schemaVersion, data: envelope.data }
}

function parse(text: string): DemoRecords {
  const { version, data } = openEnvelope(text)
  if (version !== SCHEMA_VERSION || !isDemoRecords(data)) throw damaged()
  return data
}
const serialize = (data: DemoRecords): string => JSON.stringify({ schemaVersion: SCHEMA_VERSION, data })

/** The first unused key, so that no backup ever takes the place of another. */
function freeKey(name: string, keys: readonly string[]): string {
  let n = 1
  while (keys.includes(`${RECORDS_KEY}.${name}-${n}`)) n += 1
  return `${RECORDS_KEY}.${name}-${n}`
}

/**
 * What no change may alter: how the wallets were set up, ledger entries, the rate saved with a trip, and share
 * rules, except that the current one can be closed. New records are added after the existing ones.
 */
const permanent = (records: DemoRecords, like = records) => JSON.stringify([
  records.walletSetup,
  records.walletTransactions.slice(0, like.walletTransactions.length),
  records.trips.slice(0, like.trips.length).map((trip) => [trip.id, trip.driver_share_bps]),
  records.fareSplitRules.slice(0, like.fareSplitRules.length).map((rule, index) => [
    rule.id, rule.service_type, rule.driver_share_bps, rule.effective_from, rule.changed_by,
    // A closed rule stays closed, with the end it was given.
    like.fareSplitRules[index].is_active ? null : [rule.is_active, rule.effective_until],
  ]),
])

/** `legacy` is where versions 1 and 2 are read from. It is not touched once the records are in `documents`. */
export function createRecordsStore(
  documents: DocumentStore, legacy: Pick<Storage, 'getItem'>, now: () => Date = () => new Date(),
): RecordsStore {
  const readLegacy = (): string | null => {
    try {
      return legacy.getItem(LEGACY_RECORDS_KEY)
    } catch {
      // Saved records may exist there, so new ones are not started in their place.
      throw new RecordsError('storage', 'This browser does not allow access to local storage, where earlier demo records may be saved.')
    }
  }

  /** The records for a browser that has none in IndexedDB yet, with the backup to save beside them. */
  function start(keys: readonly string[]): { records: DemoRecords; backup?: { key: string; text: string } } {
    const at = now()
    const text = readLegacy()
    if (text === null) return { records: seedRecords(at) }
    const { version, data } = openEnvelope(text)
    if (version !== 1 && version !== 2) throw damaged()
    const seeded = seedOperations(at)
    const previous = version === 1 ? toVersion2(data, seeded) : data
    if (!isOperations(previous)) throw damaged()
    const backup = { key: freeKey(`v${version}`, keys), text }
    const records = toVersion3(previous, seeded, at, version, backup.key)
    if (!isDemoRecords(records)) throw damaged()
    return { records, backup }
  }

  return {
    async read() {
      const text = await documents.read(RECORDS_KEY)
      if (text !== null) return parse(text)
      return documents.transact(RECORDS_KEY, (current, keys) => {
        if (current !== null) return { result: parse(current) } // another tab was first
        const { records, backup } = start(keys)
        return { result: records, save: serialize(records), backup }
      })
    },
    update(change) {
      return documents.transact(RECORDS_KEY, (current, keys) => {
        const { records, backup }: ReturnType<typeof start> = current === null ? start(keys) : { records: parse(current) }
        const before = structuredClone(records)
        const result = change(records)
        if (result instanceof Promise) throw new Error('A records change must not wait for anything.')
        if (!isDemoRecords(records) || permanent(records, before) !== permanent(before)) {
          throw new RecordsError('blocked', 'The change was not saved because it would leave the demo records inconsistent.')
        }
        const text = serialize(records)
        return text === current ? { result } : { result, save: text, backup }
      })
    },
    reset() {
      return documents.transact(RECORDS_KEY, (current, keys) => {
        const previous = current ?? readLegacy()
        return {
          result: undefined,
          save: serialize(seedRecords(now())),
          backup: previous === null ? undefined : { key: freeKey('reset', keys), text: previous },
        }
      })
    },
  }
}
