import { documentCheck, documentErrors, isDate, type Check, type Outcome } from '../../lib/compliance.ts'
import { blankToNull } from '../../lib/records.ts'
import type { DocumentType, VehicleStatus } from '../../types/database.ts'
import { maintenanceMilestones, verifiedPreventive, type Milestone, type PreventiveRecord } from '../dashboard/maintenance.ts'
import type { Availability, MaintenanceInput, Vehicle, VehicleInput } from './types.ts'

export const VEHICLE_STATUSES: readonly VehicleStatus[] = ['available', 'assigned', 'on_trip', 'grounded', 'maintenance', 'inactive']
/** `assigned` and `on_trip` belong to trips; `grounded` needs the grounding workflow, which is not built. */
export const EDITABLE_STATUSES: readonly VehicleStatus[] = ['available', 'maintenance', 'inactive']
export const VEHICLE_DOCUMENT_TYPES: readonly DocumentType[] = ['lto_or', 'lto_cr', 'mvir', 'pami_ctpl', 'ltfrb_pa_cpc']
export const OWNERSHIP_TYPES: readonly Vehicle['ownership_type'][] = ['operator_owned', 'boundary', 'independent_partner']

export const COMPLIANCE_LABELS: Record<Outcome, string> = {
  met: 'Compliant', pending_verification: 'Pending verification', insufficient_information: 'Insufficient information', not_met: 'Expired',
}

export const AVAILABILITY_LABELS: Record<Availability, string> = {
  dispatch_ready: 'Dispatch-ready', held_compliance: 'Held: compliance', on_trip: 'On a trip', maintenance: 'Under maintenance', grounded: 'Grounded', inactive: 'Inactive',
}

export const MILESTONE_LABELS: Record<Milestone['status'], string> = {
  overdue: 'Service overdue', upcoming: 'Service upcoming', insufficient_data: 'No verified data',
}

export const vehicleChecks = (vehicle: Pick<Vehicle, 'documents'>, today: string): Check[] =>
  VEHICLE_DOCUMENT_TYPES.map((type) => documentCheck(vehicle.documents, type, today))

/** Dispatch-ready matches vehicle_is_dispatch_eligible, and additionally excludes any open trip. */
export function availability(status: VehicleStatus, compliance: Outcome, onActiveTrip: boolean): Availability {
  if (status === 'grounded' || status === 'maintenance' || status === 'inactive') return status
  if (onActiveTrip || status !== 'available') return 'on_trip'
  return compliance === 'met' ? 'dispatch_ready' : 'held_compliance'
}

export const statusLock = (status: VehicleStatus, onActiveTrip: boolean): string | null => {
  if (status === 'grounded') return 'Grounded. It cannot be released here: release authorization and evidence rules await business approval.'
  if (onActiveTrip || status === 'assigned' || status === 'on_trip') return 'Held by a trip. Trip status is managed by dispatch.'
  return null
}

export const preventiveRecords = (vehicles: readonly Vehicle[]): PreventiveRecord[] =>
  vehicles.flatMap((vehicle) => verifiedPreventive(vehicle.maintenance).map((record) => ({
    vehicle_id: vehicle.id, performed_at: record.performed_at, odometer_km: record.odometer_km, next_service_due_km: record.next_service_due_km,
  })))

export const milestoneFor = (vehicle: Vehicle): Milestone => maintenanceMilestones([vehicle], preventiveRecords([vehicle]))[0]

/** Plates are compared without spaces or hyphens, so "ABC 1234" and "abc-1234" are the same plate. */
export const plateKey = (plate: string): string => plate.toUpperCase().replace(/[\s-]/g, '')

export function normalizeVehicle(input: VehicleInput): VehicleInput {
  return {
    vehicle_code: input.vehicle_code.trim().toUpperCase(),
    plate_number: input.plate_number.trim().toUpperCase().replace(/\s+/g, ' '),
    make: input.make.trim(),
    model: input.model.trim(),
    model_year: input.model_year,
    vehicle_class: input.vehicle_class.trim(),
    service_tier: input.service_tier.trim(),
    seating_capacity: input.seating_capacity,
    ownership_type: input.ownership_type,
    status: input.status,
    current_odometer_km: input.current_odometer_km,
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

const isOdometer = (km: number) => Number.isFinite(km) && km >= 0

/** Expects normalized input. `current` is the stored record when editing. */
export function validateVehicle(
  input: VehicleInput, others: readonly Vehicle[], current: Vehicle | null, onActiveTrip: boolean,
): Record<string, string> {
  const errors = documentErrors(input.documents)
  if (!input.vehicle_code) errors.vehicle_code = 'Vehicle code is required.'
  else if (others.some((other) => other.vehicle_code.toUpperCase() === input.vehicle_code)) errors.vehicle_code = 'This vehicle code is already used.'
  if (!plateKey(input.plate_number)) errors.plate_number = 'Plate number is required.'
  else if (others.some((other) => plateKey(other.plate_number) === plateKey(input.plate_number))) errors.plate_number = 'This plate number is already registered.'
  for (const name of ['make', 'model', 'vehicle_class', 'service_tier'] as const) if (!input[name]) errors[name] = 'This field is required.'
  if (input.model_year !== null && !(Number.isInteger(input.model_year) && input.model_year >= 1990 && input.model_year <= 2100)) errors.model_year = 'Enter a year from 1990 to 2100.'
  if (!(Number.isInteger(input.seating_capacity) && input.seating_capacity > 0)) errors.seating_capacity = 'Enter a whole number above zero.'
  if (!OWNERSHIP_TYPES.includes(input.ownership_type)) errors.ownership_type = 'Choose an ownership type.'
  if (!isOdometer(input.current_odometer_km)) errors.current_odometer_km = 'Enter zero or more kilometres.'
  else if (current && input.current_odometer_km < current.current_odometer_km) errors.current_odometer_km = 'The odometer cannot go below the recorded reading.'

  const lock = current && statusLock(current.status, onActiveTrip)
  if (lock && input.status !== current.status) errors.status = lock
  else if (!lock && !EDITABLE_STATUSES.includes(input.status)) errors.status = 'This status cannot be set by hand.'
  if (input.documents.some((document) => !VEHICLE_DOCUMENT_TYPES.includes(document.document_type))) errors.documents = 'Unsupported document type.'
  return errors
}

export function validateMaintenance(input: MaintenanceInput, today: string): Record<string, string> {
  const errors: Record<string, string> = {}
  if (!input.service_type.trim()) errors.service_type = 'Describe the service.'
  if (!input.evidence.trim()) errors.evidence = 'Service evidence is required.'
  if (!isDate(input.performed_on) || input.performed_on > today) errors.performed_on = 'Enter a service date that is not in the future.'
  if (!isOdometer(input.odometer_km)) errors.odometer_km = 'Enter zero or more kilometres.'
  const due = input.next_service_due_km
  if (due !== null && !(isOdometer(due) && due >= input.odometer_km)) errors.next_service_due_km = 'The next service reading cannot be below the service reading.'
  return errors
}
