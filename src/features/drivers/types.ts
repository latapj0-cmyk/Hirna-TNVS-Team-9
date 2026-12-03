// Field names follow public.drivers and public.driver_documents so a database implementation can map directly.
import type { Check, DocumentRecord, Outcome } from '../../lib/compliance.ts'
import type { Tables } from '../../types/domain.ts'

export type Driver = Pick<Tables<'drivers'>,
  | 'id' | 'driver_code' | 'first_name' | 'middle_name' | 'last_name' | 'mobile_number' | 'email' | 'lto_license_number'
  | 'lto_dl_codes' | 'license_valid_until' | 'ltfrb_accreditation_number' | 'status' | 'notes' | 'created_at' | 'updated_at'
> & { documents: DocumentRecord[] }

export type DriverInput = Omit<Driver, 'id' | 'created_at' | 'updated_at'>

/**
 * What a signed-in role receives. `full` is null unless the role may manage drivers, and
 * `mobile_number` is absent for roles that have no reason to contact a driver.
 */
export type DriverView = Pick<Driver, 'id' | 'driver_code' | 'first_name' | 'middle_name' | 'last_name' | 'status' | 'license_valid_until'> & {
  mobile_number?: string | null
  eligibility: Outcome
  checks: Check[]
  /** Undecided requirements, shown but not counted in `eligibility`. */
  unresolved: Check[]
  onActiveTrip: boolean
  /** Any trip, open or closed. Such a driver is never deleted and keeps their driver code. */
  hasTripHistory: boolean
  /** Wallet history or a balance: such a driver is never deleted. Administrator only, absent for other roles. */
  hasFinancialRecords?: boolean
  needsReview: boolean
  full: Driver | null
}

export interface DriverRepository {
  list(): Promise<DriverView[]>
  get(id: string): Promise<DriverView | null>
  /** Resolves to the new record's id. */
  create(input: DriverInput): Promise<string>
  update(id: string, input: DriverInput): Promise<void>
  remove(id: string): Promise<void>
}
