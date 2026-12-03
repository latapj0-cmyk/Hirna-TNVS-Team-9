export type MaintenanceVehicle = {
  id: string
  vehicle_code: string
  plate_number: string
  current_odometer_km: number
  service_interval_km: number | null
  last_service_odometer_km: number | null
  last_service_at: string | null
  /** Absent or null means the three service values above are unverified and must not be used. */
  service_config_verified_at?: string | null
}

/** A verified preventive service record; select them with verifiedPreventive(). */
export type PreventiveRecord = {
  vehicle_id: string
  performed_at: string
  odometer_km: number
  next_service_due_km: number | null
}

export type Milestone = { vehicle: MaintenanceVehicle } & (
  | { status: 'overdue' | 'upcoming'; nextDueKm: number; remainingKm: number; basis: 'recorded_due' | 'interval' }
  | { status: 'insufficient_data'; reason: string }
)

export const verifiedPreventive = <T extends { is_verified?: boolean; service_category?: string | null }>(
  records: readonly T[],
): T[] => records.filter((record) => record.is_verified === true && record.service_category === 'preventive')

const ORDER: Record<Milestone['status'], number> = { overdue: 0, upcoming: 1, insufficient_data: 2 }
const tenth = (value: number) => Math.round(value * 10) / 10

function lastService(vehicle: MaintenanceVehicle, records: readonly PreventiveRecord[]) {
  const latest = records
    .filter((record) => record.vehicle_id === vehicle.id)
    .sort((a, b) => Date.parse(b.performed_at) - Date.parse(a.performed_at) || b.odometer_km - a.odometer_km)[0]
  const baselineKm = vehicle.service_config_verified_at ? vehicle.last_service_odometer_km : null
  // The values on the vehicle win only when there is no record, or they are dated after the newest one.
  const baselineIsNewer = !latest
    || (vehicle.last_service_at !== null && Date.parse(vehicle.last_service_at) > Date.parse(latest.performed_at))
  if (baselineKm !== null && baselineIsNewer) return { odometerKm: baselineKm, recordedDueKm: null }
  return latest ? { odometerKm: latest.odometer_km, recordedDueKm: latest.next_service_due_km } : null
}

function milestone(vehicle: MaintenanceVehicle, records: readonly PreventiveRecord[]): Milestone {
  const missing = (reason: string): Milestone => ({ vehicle, status: 'insufficient_data', reason })
  const last = lastService(vehicle, records)
  if (!last) return missing('No verified preventive service on record')
  if (vehicle.current_odometer_km < last.odometerKm) return missing('Current odometer is below the last service reading')

  const interval = vehicle.service_config_verified_at ? vehicle.service_interval_km : null
  const nextDueKm = last.recordedDueKm ?? (interval === null ? null : tenth(last.odometerKm + interval))
  if (nextDueKm === null) return missing('No verified service interval configured')

  const remainingKm = tenth(nextDueKm - vehicle.current_odometer_km)
  return {
    vehicle,
    status: remainingKm <= 0 ? 'overdue' : 'upcoming',
    nextDueKm,
    remainingKm,
    basis: last.recordedDueKm === null ? 'interval' : 'recorded_due',
  }
}

/** Overdue first, then by fewest remaining kilometres, then vehicles without enough data. */
export function maintenanceMilestones(
  vehicles: readonly MaintenanceVehicle[],
  records: readonly PreventiveRecord[],
): Milestone[] {
  const remaining = (item: Milestone) => (item.status === 'insufficient_data' ? 0 : item.remainingKm)
  return vehicles
    .map((vehicle) => milestone(vehicle, records))
    .sort((a, b) => ORDER[a.status] - ORDER[b.status] || remaining(a) - remaining(b)
      || a.vehicle.vehicle_code.localeCompare(b.vehicle.vehicle_code))
}
