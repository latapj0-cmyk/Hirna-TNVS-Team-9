// Field names follow public.vehicles and its related tables. `notes` has no database column yet.
import type { Check, DocumentRecord, Outcome } from '../../lib/compliance.ts'
import type { Tables } from '../../types/domain.ts'
import type { Milestone } from '../dashboard/maintenance.ts'

export type MaintenanceRecord = Pick<Tables<'vehicle_maintenance_records'>,
  'id' | 'service_type' | 'service_category' | 'performed_at' | 'odometer_km' | 'next_service_due_km' | 'notes' | 'is_verified' | 'verification_evidence'>

export type OdometerLog = Pick<Tables<'vehicle_odometer_logs'>, 'id' | 'previous_km' | 'new_km' | 'source' | 'recorded_at'>

export type Vehicle = Pick<Tables<'vehicles'>,
  | 'id' | 'vehicle_code' | 'plate_number' | 'make' | 'model' | 'model_year' | 'vehicle_class' | 'service_tier' | 'seating_capacity'
  | 'ownership_type' | 'status' | 'current_odometer_km' | 'service_interval_km' | 'last_service_odometer_km' | 'last_service_at'
  | 'service_config_verified_at' | 'created_at' | 'updated_at'
> & { notes: string | null; documents: DocumentRecord[]; maintenance: MaintenanceRecord[]; odometer_logs: OdometerLog[] }

export type VehicleInput = Pick<Vehicle,
  | 'vehicle_code' | 'plate_number' | 'make' | 'model' | 'model_year' | 'vehicle_class' | 'service_tier' | 'seating_capacity'
  | 'ownership_type' | 'status' | 'current_odometer_km' | 'notes' | 'documents'>

export type MaintenanceInput = {
  service_type: string
  service_category: NonNullable<MaintenanceRecord['service_category']>
  /** Calendar date, YYYY-MM-DD. */
  performed_on: string
  odometer_km: number
  next_service_due_km: number | null
  evidence: string
  notes: string | null
}

/** For fleet auditing: document status and history, without document numbers, evidence references or notes. */
export type VehicleAudit = {
  documents: Pick<DocumentRecord, 'document_type' | 'valid_until' | 'is_verified'>[]
  maintenance: Pick<MaintenanceRecord, 'id' | 'service_type' | 'service_category' | 'performed_at' | 'odometer_km' | 'next_service_due_km' | 'is_verified'>[]
  odometer_logs: OdometerLog[]
}

export type Availability = 'dispatch_ready' | 'held_compliance' | 'on_trip' | 'maintenance' | 'grounded' | 'inactive'

/** What a signed-in role receives. `full` is null unless the role may manage the fleet. */
export type VehicleView = Pick<Vehicle,
  'id' | 'vehicle_code' | 'plate_number' | 'make' | 'model' | 'model_year' | 'vehicle_class' | 'service_tier' | 'seating_capacity' | 'status' | 'current_odometer_km'
> & {
  compliance: Outcome
  checks: Check[]
  availability: Availability
  milestone: Milestone['status']
  onActiveTrip: boolean
  /** Set only for the auditing role, which does not receive `full`. */
  audit: VehicleAudit | null
  full: Vehicle | null
}

/** Identification and service history only, for stock and maintenance planning. No evidence, notes or documents. */
export type ServiceVehicle = Pick<Vehicle, 'id' | 'vehicle_code' | 'plate_number' | 'make' | 'model' | 'model_year' | 'vehicle_class' | 'status' | 'current_odometer_km'> & {
  milestone: Milestone['status']
  history: Pick<MaintenanceRecord, 'id' | 'service_type' | 'service_category' | 'performed_at' | 'odometer_km' | 'next_service_due_km'>[]
}

export interface VehicleRepository {
  list(): Promise<VehicleView[]>
  get(id: string): Promise<VehicleView | null>
  /** The limited view, for roles with inventory work. */
  serviceList(): Promise<ServiceVehicle[]>
  serviceGet(id: string): Promise<ServiceVehicle | null>
  create(input: VehicleInput): Promise<string>
  update(id: string, input: VehicleInput): Promise<void>
  /** Maintenance history is add-only and needs service evidence. */
  addMaintenance(id: string, input: MaintenanceInput): Promise<void>
  remove(id: string): Promise<void>
}
