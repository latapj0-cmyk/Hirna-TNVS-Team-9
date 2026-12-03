import { documentCheck, documentErrors, isDate, worstOutcome, type Check, type Outcome } from '../../lib/compliance.ts'
import { blankToNull } from '../../lib/records.ts'
import type { DocumentType, DriverStatus } from '../../types/database.ts'
import { formatDate } from '../../utils/datetime.ts'
import { humanize } from '../../utils/format.ts'
import type { Driver, DriverInput } from './types.ts'

export const DRIVER_STATUSES: readonly DriverStatus[] = ['pending', 'qualified', 'disqualified', 'suspended', 'inactive']

/** Police clearance can be recorded, but whether it is required is not decided: see unresolvedRequirements. */
export const DRIVER_DOCUMENT_TYPES: readonly DocumentType[] = ['ltfrb_driver_accreditation', 'nbi_clearance', 'drug_test', 'police_clearance']

export const ELIGIBILITY_LABELS: Record<Outcome, string> = {
  met: 'Eligible', pending_verification: 'Pending verification', insufficient_information: 'Insufficient information', not_met: 'Not eligible',
}

export const fullName = (driver: Pick<Driver, 'first_name' | 'middle_name' | 'last_name'>): string =>
  [driver.first_name, driver.middle_name, driver.last_name].filter(Boolean).join(' ')

/** All outcomes are `met` exactly when driver_is_dispatch_eligible would return true. */
export function driverChecks(driver: Pick<Driver, 'status' | 'license_valid_until' | 'documents'>, today: string): Check[] {
  const status: Check = {
    label: 'Driver status',
    outcome: driver.status === 'qualified' ? 'met' : driver.status === 'pending' ? 'pending_verification' : 'not_met',
    detail: humanize(driver.status),
  }
  const until = driver.license_valid_until
  const license: Check = {
    label: 'LTO professional license',
    outcome: !until ? 'insufficient_information' : until < today ? 'not_met' : 'met',
    detail: !until ? 'No expiry date recorded' : `${until < today ? 'Expired' : 'Valid until'} ${formatDate(until)}`,
  }
  return [
    status,
    license,
    documentCheck(driver.documents, 'ltfrb_driver_accreditation', today, false),
    documentCheck(driver.documents, 'nbi_clearance', today),
    documentCheck(driver.documents, 'drug_test', today),
  ]
}

/**
 * Requirements the team has not decided. Shown as pending verification, whatever is on record, and never
 * counted in the eligibility result: the database rule does not require them.
 */
export function unresolvedRequirements(driver: Pick<Driver, 'documents'>, today: string): Check[] {
  const police = documentCheck(driver.documents, 'police_clearance', today)
  return [{
    label: police.label, outcome: 'pending_verification', badge: 'Pending verification',
    detail: `Team policy not confirmed, so this is not counted. On record: ${inSentence(police.detail)}.`,
  }]
}

/** Lowers only the first letter for use mid-sentence, so month names keep their capital. */
export function inSentence(detail: string): string {
  return detail.charAt(0).toLowerCase() + detail.slice(1)
}

/** The one place a driver's eligibility is worked out. */
export function driverEligibility(driver: Pick<Driver, 'status' | 'license_valid_until' | 'documents'>, today: string) {
  const checks = driverChecks(driver, today)
  return { checks, result: worstOutcome(checks), unresolved: unresolvedRequirements(driver, today) }
}

/** A driver on an open trip who no longer meets every requirement. The trip itself is left alone. */
export const needsReview = (result: Outcome, onActiveTrip: boolean): boolean => onActiveTrip && result !== 'met'

/** Licence numbers are compared without any whitespace and ignoring letter case. */
export const licenseKey = (value: string | null): string => (value ?? '').replace(/\s+/g, '').toUpperCase()

export function normalizeDriver(input: DriverInput): DriverInput {
  return {
    driver_code: input.driver_code.trim().toUpperCase(),
    first_name: input.first_name.trim(),
    middle_name: blankToNull(input.middle_name),
    last_name: input.last_name.trim(),
    mobile_number: blankToNull(input.mobile_number),
    email: blankToNull(input.email),
    lto_license_number: blankToNull(input.lto_license_number),
    lto_dl_codes: input.lto_dl_codes.map((code) => code.trim()).filter(Boolean),
    license_valid_until: blankToNull(input.license_valid_until),
    ltfrb_accreditation_number: blankToNull(input.ltfrb_accreditation_number),
    status: input.status,
    notes: blankToNull(input.notes),
    documents: input.documents.map((document) => ({
      document_type: document.document_type,
      document_number: blankToNull(document.document_number),
      issued_at: blankToNull(document.issued_at),
      valid_until: blankToNull(document.valid_until),
      is_verified: document.is_verified,
    })),
  }
}

/** Expects normalized input. Licence and phone formats are deliberately not checked: no rule is defined. `others` excludes the edited driver. */
export function validateDriver(input: DriverInput, others: readonly Driver[]): Record<string, string> {
  const errors = documentErrors(input.documents)
  if (!input.driver_code) errors.driver_code = 'Driver code is required.'
  else if (others.some((other) => other.driver_code.toUpperCase() === input.driver_code)) errors.driver_code = 'This driver code is already used.'
  const license = licenseKey(input.lto_license_number)
  const holder = license ? others.find((other) => licenseKey(other.lto_license_number) === license) : undefined
  if (holder) errors.lto_license_number = `This license number is already recorded for ${holder.driver_code}.`
  if (!input.first_name) errors.first_name = 'First name is required.'
  if (!input.last_name) errors.last_name = 'Last name is required.'
  if (input.email && !/^\S+@\S+$/.test(input.email)) errors.email = 'Enter a valid email address.'
  if (input.license_valid_until && !isDate(input.license_valid_until)) errors.license_valid_until = 'Enter a valid date.'
  if (!DRIVER_STATUSES.includes(input.status)) errors.status = 'Choose a status.'
  if (input.documents.some((document) => !DRIVER_DOCUMENT_TYPES.includes(document.document_type))) errors.documents = 'Unsupported document type.'
  return errors
}
