// A demo records setup over an in-memory store, with a switchable signed-in role.
import { createRecords } from '../../src/app/backend/mock/repositories.ts'
import { seedRecords } from '../../src/app/backend/mock/seed.ts'
import { createRecordsStore, type KeyValueStore } from '../../src/app/backend/mock/storage.ts'
import type { DriverInput } from '../../src/features/drivers/types.ts'
import type { VehicleInput } from '../../src/features/fleet/types.ts'
import { RecordsError } from '../../src/lib/records.ts'
import type { Team9Role } from '../../src/types/database.ts'

export const NOW = new Date('2026-12-03T02:00:00Z')
export const TODAY = '2026-12-03'

export function memory() {
  const values = new Map<string, string>()
  const fail = { read: false, write: false }
  const store: KeyValueStore = {
    getItem: (key) => { if (fail.read) throw new Error('SecurityError'); return values.get(key) ?? null },
    setItem: (key, value) => { if (fail.write) throw new Error('QuotaExceededError'); values.set(key, value) },
    removeItem: (key) => { values.delete(key) },
  }
  return { store, values, fail }
}

/** `open()` builds a new instance over the same storage, as a page reload would. */
export function setup(initial: Team9Role | null = 'administrator') {
  const backing = memory()
  const session = { role: initial }
  const open = () => createRecords(createRecordsStore(backing.store, () => seedRecords(NOW)), () => session.role, () => NOW)
  return { ...backing, session, open, ...open() }
}

export const refuses = (code: RecordsError['code'], field?: string) => (error: unknown) =>
  error instanceof RecordsError && error.code === code && (field === undefined || field in error.fields)

export const driverInput = (change: Partial<DriverInput> = {}): DriverInput => ({
  driver_code: 'DEMO-NEW', first_name: 'New', middle_name: null, last_name: 'Driver', mobile_number: null, email: null,
  lto_license_number: null, lto_dl_codes: [], license_valid_until: null, ltfrb_accreditation_number: null,
  status: 'pending', notes: null, documents: [], ...change,
})

export const vehicleInput = (change: Partial<VehicleInput> = {}): VehicleInput => ({
  vehicle_code: 'DEMO-VNEW', plate_number: 'DEMO 500', make: 'Sample', model: 'Sedan', model_year: 2024, vehicle_class: 'sedan',
  service_tier: 'standard', seating_capacity: 4, ownership_type: 'operator_owned', status: 'available',
  current_odometer_km: 100, notes: null, documents: [], ...change,
})
