// Requirement checks shared by drivers and vehicles. They mirror the database eligibility functions
// (driver_is_dispatch_eligible, vehicle_is_dispatch_eligible); dates are Asia/Manila calendar dates.
import { DOCUMENT_LABELS } from '../features/dashboard/documentLabels.ts'
import { EXPIRY_WINDOW_DAYS } from '../features/dashboard/logic.ts'
import type { Tables } from '../types/domain.ts'
import type { DocumentType } from '../types/database.ts'
import { addDays, formatDate } from '../utils/datetime.ts'

export type Outcome = 'met' | 'pending_verification' | 'insufficient_information' | 'not_met'
/** `badge` replaces the standard wording for the outcome. */
export type Check = { label: string; outcome: Outcome; detail: string; badge?: string }
export type DocumentRecord = Pick<Tables<'driver_documents'>, 'document_type' | 'document_number' | 'issued_at' | 'valid_until' | 'is_verified'>

const SEVERITY: Record<Outcome, number> = { met: 0, pending_verification: 1, insufficient_information: 2, not_met: 3 }

export const worstOutcome = (checks: readonly Check[]): Outcome =>
  checks.reduce<Outcome>((worst, check) => (SEVERITY[check.outcome] > SEVERITY[worst] ? check.outcome : worst), 'met')

export const isExpiringSoon = (validUntil: string | null, today: string): boolean =>
  validUntil !== null && validUntil >= today && validUntil <= addDays(today, EXPIRY_WINDOW_DAYS)

/** Met only by a verified record that has not expired. A missing record never counts as compliant. */
export function documentCheck(
  documents: readonly DocumentRecord[], type: DocumentType, today: string, expiryRequired = true,
): Check {
  const label = DOCUMENT_LABELS[type]
  const own = documents.filter((document) => document.document_type === type)
  if (own.length === 0) return { label, outcome: 'insufficient_information', detail: 'No record' }

  const current = own.filter((document) => (document.valid_until ? document.valid_until >= today : !expiryRequired))
  const verified = current.find((document) => document.is_verified)
  if (verified) return { label, outcome: 'met', detail: verified.valid_until ? `Valid until ${formatDate(verified.valid_until)}` : 'Verified, no expiry recorded' }
  if (current.length > 0) return { label, outcome: 'pending_verification', detail: 'Recorded but not verified' }
  if (own.some((document) => !document.valid_until)) return { label, outcome: 'insufficient_information', detail: 'No expiry date recorded' }
  const latest = own.map((document) => document.valid_until ?? '').sort().at(-1) as string
  return { label, outcome: 'not_met', detail: `Expired ${formatDate(latest)}` }
}

export const isDate = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && addDays(value, 0) === value

/** Field errors for a set of documents, keyed `documents.<type>`. */
export function documentErrors(documents: readonly DocumentRecord[]): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const { document_type: type, issued_at: issued, valid_until: until } of documents) {
    const key = `documents.${type}`
    if ([issued, until].some((value) => value !== null && !isDate(value))) errors[key] = 'Enter valid dates.'
    else if (issued && until && issued > until) errors[key] = 'The issue date is after the expiry date.'
    if (documents.filter((other) => other.document_type === type).length > 1) errors[key] = 'Only one record per document type.'
  }
  return errors
}
