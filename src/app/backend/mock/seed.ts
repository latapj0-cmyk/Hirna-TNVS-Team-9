// FICTIONAL starting records for drivers, vehicles and open trips. No record describes a real person
// or vehicle, and service figures are samples, not policy. Dates are relative to the day of seeding.
import type { Driver } from '../../../features/drivers/types.ts'
import type { Vehicle } from '../../../features/fleet/types.ts'
import { VEHICLE_DOCUMENT_TYPES } from '../../../features/fleet/rules.ts'
import type { DocumentRecord } from '../../../lib/compliance.ts'
import type { DocumentType, DriverStatus, VehicleStatus } from '../../../types/database.ts'
import { addDays, manilaDate, manilaDayStartIso } from '../../../utils/datetime.ts'
import type { DemoRecords, DemoTrip } from './storage.ts'

const range = (count: number): number[] => Array.from({ length: count }, (_, index) => index + 1)
const pad = (n: number) => String(n).padStart(3, '0')

export function seedRecords(now: Date): DemoRecords {
  const today = manilaDate(now)
  const date = (offset: number) => addDays(today, offset)
  const at = (offset: number, hour: number) => new Date(Date.parse(manilaDayStartIso(date(offset))) + hour * 3_600_000).toISOString()
  const doc = (type: DocumentType, number: string, expiresIn: number, is_verified = true): DocumentRecord => ({
    document_type: type, document_number: number, issued_at: date(-200), valid_until: date(expiresIn), is_verified,
  })

  // Variations that exercise each eligibility result. Drivers 3-5 are on the open trips.
  const statuses: Partial<Record<number, DriverStatus>> = { 7: 'pending', 10: 'suspended', 11: 'inactive', 12: 'disqualified' }
  const drivers: Driver[] = range(30).map((n) => ({
    id: `demo-driver-${n}`, driver_code: `DEMO-D${pad(n)}`, first_name: 'Demo', middle_name: null, last_name: `Driver ${n}`,
    mobile_number: null, email: null, lto_license_number: `DEMO-LIC-${pad(n)}`, lto_dl_codes: [],
    license_valid_until: date(n === 1 ? -6 : n === 2 ? 12 : 200 + n * 10),
    ltfrb_accreditation_number: `DEMO-ACC-${pad(n)}`, status: statuses[n] ?? 'qualified', notes: null,
    created_at: at(-120 + n, 9), updated_at: at(-120 + n, 9),
    documents: [
      doc('ltfrb_driver_accreditation', `DEMO-ACC-${pad(n)}`, 400),
      doc('nbi_clearance', `DEMO-NBI-${pad(n)}`, 300, n !== 9),
      ...(n === 8 ? [] : [doc('drug_test', `DEMO-DT-${pad(n)}`, 150)]),
    ],
  }))

  const statusOf: Partial<Record<number, VehicleStatus>> = { 4: 'on_trip', 5: 'on_trip', 6: 'on_trip', 7: 'grounded', 8: 'maintenance', 9: 'inactive' }
  const odometers = [24_600, 25_400, 21_800, 18_200, 30_150, 12_900, 41_300, 27_050, 52_700]
  const vehicles: Vehicle[] = odometers.map((km, index) => {
    const n = index + 1
    return {
      id: `demo-vehicle-${n}`, vehicle_code: `DEMO-V${pad(n)}`, plate_number: `DEMO ${pad(n)}`, make: 'Sample',
      model: n % 2 ? 'Sedan' : 'MPV', model_year: 2020 + (n % 4), vehicle_class: n % 2 ? 'Sedan' : 'MPV',
      service_tier: n % 2 ? 'standard' : 'premium', seating_capacity: n % 2 ? 4 : 7, ownership_type: 'operator_owned',
      status: statusOf[n] ?? 'available', current_odometer_km: km, notes: null,
      service_interval_km: 5000, last_service_odometer_km: 20_000, last_service_at: at(-90, 9),
      service_config_verified_at: n <= 3 ? at(-80, 9) : null,
      // Vehicle 2 has a document expiring soon; vehicle 3 has no MVIR record.
      documents: VEHICLE_DOCUMENT_TYPES.filter((type) => !(n === 3 && type === 'mvir'))
        .map((type) => doc(type, `DEMO-${type.toUpperCase()}-${pad(n)}`, n === 2 && type === 'pami_ctpl' ? 21 : 300)),
      maintenance: n === 5 ? [{
        id: 'demo-service-1', service_type: 'Sample preventive service', service_category: 'preventive', performed_at: at(-40, 10),
        odometer_km: 29_000, next_service_due_km: 34_000, notes: null, is_verified: true, verification_evidence: 'DEMO-EVIDENCE-001',
      }] : [],
      odometer_logs: [],
      created_at: at(-150 + n, 9), updated_at: at(-150 + n, 9),
    }
  })

  const open: DemoTrip[] = (['driver_en_route', 'passenger_onboard', 'in_progress'] as const).map((status, index) => ({
    id: `demo-trip-${index + 1}`, status, assigned_at: at(0, index),
    driver_id: `demo-driver-${index + 3}`, vehicle_id: `demo-vehicle-${index + 4}`,
    pickup_label: `Demo pickup ${index + 1}`, dropoff_label: `Demo drop-off ${index + 1}`,
  }))

  // Closed trips: these drivers and vehicles have history and so cannot be deleted.
  const past = ([[1, 2, 'completed'], [6, 1, 'completed'], [13, 1, 'cancelled']] as const).map(([driver, vehicle, status], index): DemoTrip => ({
    id: `demo-past-trip-${index + 1}`, status, assigned_at: at(-10 - index, 8),
    driver_id: `demo-driver-${driver}`, vehicle_id: `demo-vehicle-${vehicle}`,
    pickup_label: `Demo past pickup ${index + 1}`, dropoff_label: `Demo past drop-off ${index + 1}`,
  }))

  return { drivers, vehicles, trips: [...open, ...past] }
}
