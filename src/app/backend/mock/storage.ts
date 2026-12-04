// The only code that reads or writes demo records. Everything is one versioned document, so a save is
// all-or-nothing, and every change reads, checks and saves inside one database transaction, so two tabs
// cannot overwrite each other. Unreadable data is never replaced without a reset.
import { ACTIVE_TRIP_STATUSES } from '../../../features/dashboard/logic.ts'
import { isOpenStatus, isUnassigned } from '../../../features/dispatch/rules.ts'
import type { Booking, Trip } from '../../../features/dispatch/types.ts'
import { DRIVER_STATUSES } from '../../../features/drivers/rules.ts'
import { plateKey, VEHICLE_STATUSES } from '../../../features/fleet/rules.ts'
import { isShareBps, isWhole, LEDGER_TYPES, ledgerAgrees, openingsComeFirst, SERVICE_TYPES, WALLET_KINDS } from '../../../features/wallet/rules.ts'
import { RecordsError } from '../../../lib/records.ts'
import type { TripStatus } from '../../../types/database.ts'
import { correctionsAgree } from './corrections.ts'
import type { DocumentStore } from './documentStore.ts'
import { reversalsAgree } from './reversals.ts'
import { MOCK_CONFIRMED_BOOKING_ID, seedOperations, seedRecords, startWallets, type DemoRecords, type Operations, type WalletRecords } from './seed.ts'
import { settlementsAgree } from './settlement.ts'
import { topUpsAgree } from './topUps.ts'

/** The current document and its backups, in IndexedDB. */
export const RECORDS_KEY = 'records'
/** Versions 1 and 2 were kept in localStorage under this key. It is only ever read, never changed or removed. */
export const LEGACY_RECORDS_KEY = 'hirna.demo.records'
export const SCHEMA_VERSION = 7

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
  /**
   * Replaces everything with new demo data, after keeping a copy of what was there under a new key. Records from a
   * newer version are refused and stay as they are.
   */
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

/** The operational checks, plus wallets, ledger, rates, opening balances, payment events, settlements, top-ups, corrections and reversals. */
export function isDemoRecords(value: unknown): value is DemoRecords {
  if (!isOperations(value)) return false
  const { walletSetup: setup, fareSplitRules: rules, driverWallets: wallets, walletTransactions: ledger, ...lists } = value as Operations & Record<string, unknown>
  if (!hasStrings(setup, ['source', 'created_at', 'eligibility_reference_date'])) return false
  if (![lists.tripSettlements, lists.integrationEvents, lists.walletTopUps, lists.walletCorrections, lists.settlementReversals].every(Array.isArray)) return false
  if (!Array.isArray(rules) || !Array.isArray(wallets) || !Array.isArray(ledger)) return false
  const granted = setup.opening_balance_driver_ids
  const setupOk = ['seed', 'upgrade'].includes(String(setup.source)) && isTextOrNull(setup.backup_key)
    && (setup.from_version === null || isWhole(setup.from_version, 1)) && Array.isArray(granted) && granted.every((id) => typeof id === 'string')
  const ruleOk = rules.every((r) => hasStrings(r, ['id', 'service_type', 'effective_from', 'changed_by']) && SERVICE_TYPES.some((service) => service === r.service_type)
    && isShareBps(r.driver_share_bps) && typeof r.is_active === 'boolean' && (r.is_active ? r.effective_until === null : typeof r.effective_until === 'string'))
  // The earned payout can be below zero, but only as far as `ledgerAgrees` finds a reversal that led there. The load never is.
  const least = (kind: unknown) => (kind === 'earned_payout' ? Number.MIN_SAFE_INTEGER : 0)
  const walletOk = wallets.every((w) => hasStrings(w, ['driver_id', 'updated_at']) && w.currency === 'PHP'
    && isWhole(w.earned_payout_centavos, least('earned_payout')) && isWhole(w.prepaid_load_centavos, least('prepaid_load')))
  const ledgerOk = ledger.every((e) => {
    if (!hasStrings(e, ['id', 'driver_id', 'description', 'created_at', 'transaction_type']) || !isWhole(e.amount_centavos, 1) || !isWhole(e.balance_after_centavos, least(e.wallet_kind))) return false
    const type = Object.entries(LEDGER_TYPES).find(([name]) => name === e.transaction_type)?.[1]
    return type !== undefined && e.direction === type.direction && type.kinds.some((kind) => kind === e.wallet_kind)
      // Top-ups and corrections have none either: topUpsAgree and correctionsAgree compare their whole entries.
      && (type.owner === 'top_up' || type.owner === 'correction' || (type.owner === 'opening') === (e.trip_id === null))
  })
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
    // Each granted driver has one opening entry per balance, before any other entry of it, and nobody else has any.
    && openingsComeFirst(records.walletTransactions)
    && sameList(records.walletTransactions.filter((e) => e.transaction_type === 'opening_balance').map((e) => `${e.driver_id} ${e.wallet_kind}`),
      records.walletSetup.opening_balance_driver_ids.flatMap((id) => WALLET_KINDS.map((kind) => `${id} ${kind}`)))
    // Each type of entry has one owner: the lines above, a settlement, a top-up, a correction or a reversal.
    && settlementsAgree(records) && topUpsAgree(records) && correctionsAgree(records) && reversalsAgree(records)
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
function toVersion3(data: Operations, seeded: Operations, now: Date, fromVersion: number, backupKey: string): Operations & WalletRecords {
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

/** The lists that each version since 3 did not have yet. The next version added them, empty, and changed nothing else. */
const MISSING_LISTS: Record<number, readonly (keyof DemoRecords)[]> = {
  3: ['tripSettlements', 'integrationEvents'], 4: ['walletTopUps'], 5: ['walletCorrections'], 6: ['settlementReversals'],
}
/**
 * From version 3 or later to the current one. Null if the data has a list that its version did not have: nothing valid can
 * have put it there, and an empty list in its place would lose it.
 */
function upgrade(data: unknown, from: number): unknown {
  const missing = Object.entries(MISSING_LISTS).flatMap(([version, lists]) => (Number(version) >= from ? lists : []))
  if (!isObject(data) || missing.some((list) => Object.hasOwn(data, list))) return null // left for validation to refuse
  return { ...data, ...Object.fromEntries(missing.map((list) => [list, []])) }
}

const damaged = () => new RecordsError('corrupt', 'The demo data saved in this browser is damaged. Reset the demo data to continue.')
const newer = () => new RecordsError('newer_version', 'The saved demo data comes from a newer version of this app. Update the app to open it. It cannot be changed or reset here.')

function openEnvelope(text: string): { version: number; data: unknown } {
  let envelope: unknown
  try { envelope = JSON.parse(text) } catch { throw damaged() }
  if (!isObject(envelope) || typeof envelope.schemaVersion !== 'number') throw damaged()
  if (envelope.schemaVersion > SCHEMA_VERSION) throw newer()
  return { version: envelope.schemaVersion, data: envelope.data }
}

/** Records to work with, and the original text to keep beside them if they had to be upgraded. */
type Loaded = { records: DemoRecords; backup?: { key: string; text: string } }

/** Reads what is saved in IndexedDB: the current version, or an older one since 3, which is upgraded. */
function load(text: string, keys: readonly string[]): Loaded {
  const { version, data } = openEnvelope(text)
  const older = Object.hasOwn(MISSING_LISTS, version)
  const records = older ? upgrade(data, version) : data
  if ((!older && version !== SCHEMA_VERSION) || !isDemoRecords(records)) throw damaged()
  return older ? { records, backup: { key: freeKey(`v${version}`, keys), text } } : { records }
}
/** Damaged text of this or an older version is not newer, so it can still be replaced by a reset. */
function isNewer(text: string): boolean {
  try { openEnvelope(text) } catch (error) { return error instanceof RecordsError && error.code === 'newer_version' }
  return false
}
const serialize = (data: DemoRecords): string => JSON.stringify({ schemaVersion: SCHEMA_VERSION, data })

/** The first unused key, so that no backup ever takes the place of another. */
function freeKey(name: string, keys: readonly string[]): string {
  let n = 1
  while (keys.includes(`${RECORDS_KEY}.${name}-${n}`)) n += 1
  return `${RECORDS_KEY}.${name}-${n}`
}

/**
 * What no change may alter: how the wallets were set up, ledger entries, settlements, events, top-ups, corrections,
 * reversals, what a trip was assigned, how and when it ended, the terms of a booking that has a trip, and share rules,
 * except that the current one can be closed. New records are added after the existing ones. Exported for the tests,
 * because the other checks refuse most of these changes as well.
 */
export const permanent = (records: DemoRecords, like = records) => JSON.stringify([
  records.walletSetup,
  records.walletTransactions.slice(0, like.walletTransactions.length),
  records.tripSettlements.slice(0, like.tripSettlements.length),
  records.integrationEvents.slice(0, like.integrationEvents.length),
  records.walletTopUps.slice(0, like.walletTopUps.length),
  records.walletCorrections.slice(0, like.walletCorrections.length),
  records.settlementReversals.slice(0, like.settlementReversals.length),
  records.trips.slice(0, like.trips.length).map((trip, index) => [
    trip.id, trip.booking_id, trip.driver_id, trip.vehicle_id, trip.assigned_at, trip.driver_share_bps,
    like.trips[index].completed_at === null ? null : trip.completed_at,
    // A completed, cancelled or no-show trip stays what it is.
    isOpenTrip(like.trips[index]) ? null : trip.status,
  ]),
  records.fareSplitRules.slice(0, like.fareSplitRules.length).map((rule, index) => [
    rule.id, rule.service_type, rule.driver_share_bps, rule.effective_from, rule.changed_by,
    // A closed rule stays closed, with the end it was given.
    like.fareSplitRules[index].is_active ? null : [rule.is_active, rule.effective_until],
  ]),
])

/** The booking terms a settlement relies on, for the given bookings. Their status can still change. */
const bookingTerms = (records: DemoRecords, ids: ReadonlySet<string | null>) => JSON.stringify(records.bookings.filter((booking) => ids.has(booking.id))
  .map((b) => [b.id, b.service_type, b.payment_method, b.quoted_fare, b.currency, b.payment_confirmed_at]).sort())

/** True if the terms of a booking with a trip differ. A booking assigned by this very change counts too. */
function altersAssignedBooking(records: DemoRecords, before: DemoRecords): boolean {
  const existing = new Set(before.bookings.map((booking) => booking.id))
  const assigned = new Set(records.trips.map((trip) => trip.booking_id).filter((id) => id !== null && existing.has(id)))
  return bookingTerms(records, assigned) !== bookingTerms(before, assigned)
}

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
  function start(keys: readonly string[]): Loaded {
    const at = now()
    const text = readLegacy()
    if (text === null) return { records: seedRecords(at) }
    const { version, data } = openEnvelope(text)
    if (version !== 1 && version !== 2) throw damaged()
    const seeded = seedOperations(at)
    const previous = version === 1 ? toVersion2(data, seeded) : data
    if (!isOperations(previous)) throw damaged()
    const backup = { key: freeKey(`v${version}`, keys), text }
    const records = upgrade(toVersion3(previous, seeded, at, version, backup.key), 3)
    if (!isDemoRecords(records)) throw damaged()
    return { records, backup }
  }

  return {
    async read() {
      const text = await documents.read(RECORDS_KEY)
      if (text !== null) {
        const { records, backup } = load(text, [])
        if (!backup) return records
      }
      return documents.transact(RECORDS_KEY, (current, keys) => {
        const { records, backup } = current === null ? start(keys) : load(current, keys)
        if (current !== null && !backup) return { result: records } // another tab was first
        return { result: records, save: serialize(records), backup }
      })
    },
    update(change) {
      return documents.transact(RECORDS_KEY, (current, keys) => {
        const { records, backup } = current === null ? start(keys) : load(current, keys)
        const before = structuredClone(records)
        const result = change(records)
        if (result instanceof Promise) throw new Error('A records change must not wait for anything.')
        if (!isDemoRecords(records) || permanent(records, before) !== permanent(before) || altersAssignedBooking(records, before)) {
          throw new RecordsError('blocked', 'The change was not saved because it would leave the demo records inconsistent.')
        }
        const text = serialize(records)
        return text === current ? { result } : { result, save: text, backup }
      })
    },
    reset() {
      return documents.transact(RECORDS_KEY, (current, keys) => {
        const previous = current ?? readLegacy()
        if (previous !== null && isNewer(previous)) throw newer()
        return {
          result: undefined,
          save: serialize(seedRecords(now())),
          backup: previous === null ? undefined : { key: freeKey('reset', keys), text: previous },
        }
      })
    },
  }
}
