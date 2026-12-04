// A demo records setup over in-memory storage, with a switchable signed-in role. tests/browser/tabs.mjs covers
// the real browser database.
import assert from 'node:assert/strict'
import type { DocumentStore } from '../../src/app/backend/mock/documentStore.ts'
import { createRecords } from '../../src/app/backend/mock/repositories.ts'
import type { DemoRecords } from '../../src/app/backend/mock/seed.ts'
import { createRecordsStore, isDemoRecords, RECORDS_KEY, SCHEMA_VERSION, type KeyValueStore } from '../../src/app/backend/mock/storage.ts'
import type { DriverInput } from '../../src/features/drivers/types.ts'
import type { VehicleInput } from '../../src/features/fleet/types.ts'
import type { CorrectionRequest, ReversalRequest, TopUpRequest, WalletTransaction } from '../../src/features/wallet/types.ts'
import { newRequestId, RecordsError } from '../../src/lib/records.ts'
import type { Team9Role } from '../../src/types/database.ts'

export const NOW = new Date('2026-12-03T02:00:00Z')
export const TODAY = '2026-12-03'

/** localStorage (`store` over `values`) and the document database (`documents` over `saved`), kept apart as in a browser. */
export function memory() {
  const values = new Map<string, string>()
  const saved = new Map<string, string>()
  const fail = { read: false, write: false, legacy: false }
  const store: KeyValueStore = {
    getItem: (key) => { if (fail.legacy) throw new Error('SecurityError'); return values.get(key) ?? null },
    setItem: (key, value) => { values.set(key, value) },
    removeItem: (key) => { values.delete(key) },
  }
  const blocked = () => { if (fail.read) throw new RecordsError('storage', 'Not available.') }
  const documents: DocumentStore = {
    async read(key) {
      blocked()
      return saved.get(key) ?? null
    },
    // One transaction: `work` runs without interruption, and its two values are saved together or not at all.
    async transact(key, work) {
      await Promise.resolve()
      blocked()
      const { result, save, backup } = work(saved.get(key) ?? null, [...saved.keys()])
      if ((save !== undefined || backup) && fail.write) throw new RecordsError('storage', 'Not saved.')
      if (backup) {
        if (saved.has(backup.key)) throw new RecordsError('storage', 'That key exists.')
        saved.set(backup.key, backup.text)
      }
      if (save !== undefined) saved.set(key, save)
      return result
    },
  }
  return { store, values, documents, saved, fail }
}

/** `open()` builds a new instance over the same storage, as a page reload or another tab would. */
export function setup(initial: Team9Role | null = 'administrator', backing = memory()) {
  const session = { role: initial }
  const open = () => createRecords(createRecordsStore(backing.documents, backing.store, () => NOW), () => session.role, () => NOW)
  return { ...backing, session, open, ...open() }
}

export const refuses = (code: RecordsError['code'], field?: string) => (error: unknown) =>
  error instanceof RecordsError && error.code === code && (field === undefined || field in error.fields)

/** Saved like this, the records are refused as damaged by reading and by changing, and are neither sorted nor repaired. */
export async function staysDamaged(records: DemoRecords, label: string) {
  assert.equal(isDemoRecords(records), false, label)
  const app = setup()
  const text = JSON.stringify({ schemaVersion: SCHEMA_VERSION, data: records })
  app.saved.set(RECORDS_KEY, text)
  await assert.rejects(app.wallet.getOverview(), refuses('corrupt'), label)
  await assert.rejects(app.wallet.recordTopUp(topUp()), refuses('corrupt'), label)
  assert.deepEqual([...app.saved], [[RECORDS_KEY, text]], label)
}

/** Every entry records the balance it leads to in the order the entries have now, so that only a rule about that order can refuse them. */
export function replay(records: DemoRecords) {
  const totals = new Map<string, number>()
  for (const entry of records.walletTransactions) {
    const key = `${entry.driver_id} ${entry.wallet_kind}`
    const total = (totals.get(key) ?? 0) + (entry.direction === 'credit' ? entry.amount_centavos : -entry.amount_centavos)
    entry.balance_after_centavos = total
    totals.set(key, total)
  }
}
/** Takes one item out and puts it where `to` says, counted in the list without it. */
export function move<T extends { id: string }>(list: T[], id: string, to: (rest: T[]) => number) {
  const [item] = list.splice(list.findIndex((row) => row.id === id), 1)
  list.splice(to(list), 0, item)
}
export function moveEntry(records: DemoRecords, id: string, to: (rest: WalletTransaction[]) => number) {
  move(records.walletTransactions, id, to)
  replay(records)
}
/** Where the item with this ID stands. */
export const at = (list: readonly { id: string }[], id: string | null) => list.findIndex((row) => row.id === id)

export const driverInput = (change: Partial<DriverInput> = {}): DriverInput => ({
  driver_code: 'DEMO-NEW', first_name: 'New', middle_name: null, last_name: 'Driver', mobile_number: null, email: null,
  lto_license_number: null, lto_dl_codes: [], license_valid_until: null, ltfrb_accreditation_number: null,
  status: 'pending', notes: null, documents: [], ...change,
})

/** A new request each time, for a driver that has no top-up yet. */
export const topUp = (change: Partial<TopUpRequest> = {}): TopUpRequest => ({
  request_id: newRequestId(), driver_id: 'demo-driver-6', amount_centavos: 50_000, external_reference: null, reason: 'Sample reason', seen_top_ups: 0, ...change,
})

/** A new request each time, for a top-up that has no correction yet, of a driver without a reversal. */
export const correction = (topUpId: string, change: Partial<CorrectionRequest> = {}): CorrectionRequest => ({
  request_id: newRequestId(), top_up_id: topUpId, direction: 'debit', amount_centavos: 30_000, issue_reference: 'A-1', reason: 'Sample mistake', seen_corrections: 0, seen_reversals: 0, ...change,
})

/** A new request each time, for a driver that has no reversal or correction yet. */
export const reversal = (tripId: string, change: Partial<ReversalRequest> = {}): ReversalRequest => ({
  request_id: newRequestId(), settlement_id: `settlement-${tripId}`, gross_reversed_centavos: 10_000, issue_reference: 'R-1', reason: 'Sample dispute',
  seen_reversals: 0, seen_corrections: 0, ...change,
})

export const vehicleInput = (change: Partial<VehicleInput> = {}): VehicleInput => ({
  vehicle_code: 'DEMO-VNEW', plate_number: 'DEMO 500', make: 'Sample', model: 'Sedan', model_year: 2024, vehicle_class: 'sedan',
  service_tier: 'standard', seating_capacity: 4, ownership_type: 'operator_owned', status: 'available',
  current_odometer_km: 100, notes: null, documents: [], ...change,
})
