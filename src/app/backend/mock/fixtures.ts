// FICTIONAL demonstration data for mock mode. No record describes a real person, vehicle, trip or
// payment. Amounts are sample values, not tariffs, and reorder or service figures are not policy.
// Dates are relative to today so the screens stay meaningful.
import type { ComplianceDocument, StockIssue, StockItem, TrendTrip } from '../../../features/dashboard/logic.ts'
import type { MaintenanceVehicle, PreventiveRecord } from '../../../features/dashboard/maintenance.ts'
import type { BookingQueueRow, DriverQueueRow, IntegrationQueueRow, TripQueueRow, VehicleQueueRow } from '../../../features/dashboard/queueTables.ts'
import type { IntegrationStatus, TeamCode } from '../../../types/database.ts'
import { addDays, manilaDate, manilaDayStartIso } from '../../../utils/datetime.ts'

const range = (count: number): number[] => Array.from({ length: count }, (_, index) => index + 1)
const pad = (n: number) => String(n).padStart(3, '0')

export function demoData(now: Date) {
  const today = manilaDate(now)
  const date = (offset: number) => addDays(today, offset)
  /** An instant on the Manila calendar day `offset` days from today. */
  const at = (offset: number, hour: number) => new Date(Date.parse(manilaDayStartIso(date(offset))) + hour * 3_600_000).toISOString()

  const drivers: DriverQueueRow[] = range(12).map((n) => ({
    id: `demo-driver-${n}`, driver_code: `DEMO-D${pad(n)}`, first_name: 'Demo', last_name: `Driver ${n}`,
    mobile_number: null, license_valid_until: date(n === 1 ? -6 : n === 2 ? 12 : 200 + n * 10),
  }))

  const vehicle = (n: number, current_odometer_km: number): VehicleQueueRow & MaintenanceVehicle => ({
    id: `demo-vehicle-${n}`, vehicle_code: `DEMO-V${pad(n)}`, plate_number: `DEMO ${pad(n)}`, make: 'Sample',
    model: n % 2 ? 'Sedan' : 'MPV', service_tier: n % 2 ? 'standard' : 'premium', current_odometer_km,
    service_interval_km: 5000, last_service_odometer_km: 20_000, last_service_at: at(-90, 9),
    service_config_verified_at: n <= 3 ? at(-80, 9) : null,
  })
  const vehicles = [vehicle(1, 24_600), vehicle(2, 25_400), vehicle(3, 21_800), vehicle(4, 18_200), vehicle(5, 30_150), vehicle(6, 12_900)]
  const availableVehicles = vehicles.slice(0, 3)

  const maintenanceRecords: PreventiveRecord[] = [
    { vehicle_id: 'demo-vehicle-5', performed_at: at(-40, 10), odometer_km: 29_000, next_service_due_km: 34_000 },
  ]

  const documents: ComplianceDocument[] = [
    ...drivers.map((d): ComplianceDocument => ({ ownerId: d.id, ownerLabel: `${d.driver_code} · ${d.first_name} ${d.last_name}`, documentType: 'lto_professional_license', validUntil: d.license_valid_until })),
    { ownerId: 'demo-vehicle-2', ownerLabel: 'DEMO-V002 · DEMO 002', documentType: 'pami_ctpl', validUntil: date(21) },
  ]

  const trips: TripQueueRow[] = (['driver_en_route', 'passenger_onboard', 'in_progress'] as const).map((status, index) => ({
    id: `demo-trip-${index + 1}`, status, assigned_at: at(0, index),
    drivers: { first_name: 'Demo', last_name: `Driver ${index + 3}` },
    vehicles: { plate_number: `DEMO ${pad(index + 4)}` },
    bookings: { pickup_label: `Demo pickup ${index + 1}`, dropoff_label: `Demo drop-off ${index + 1}` },
  }))

  const bookings: BookingQueueRow[] = (['new', 'queued', 'assigned', 'cancelled'] as const).map((status, index) => ({
    id: `demo-booking-${index + 1}`, requested_at: at(0, index + 1), status,
    service_type: index % 2 ? 'airport_transfer' : 'city_ride',
    pickup_label: `Demo pickup ${index + 4}`, dropoff_label: `Demo drop-off ${index + 4}`, quoted_fare: 100 * (index + 1),
  }))

  const completedTrips: TrendTrip[] = range(29).flatMap((day) => range((day % 4) + 1).map((n): TrendTrip => ({
    status: 'completed', settlement_id: n === 1 && day % 3 === 0 ? null : `demo-settlement-${day}-${n}`,
    completed_at: at(-day, 8 + n), final_gross_fare: 100 + n * 20,
  })))

  const items: StockItem[] = [
    { id: 'demo-item-1', sku: 'DEMO-SKU-001', name: 'Sample brake pad set', unit: 'set', quantity_on_hand: 2, reorder_threshold: 4 },
    { id: 'demo-item-2', sku: 'DEMO-SKU-002', name: 'Sample oil filter', unit: 'pc', quantity_on_hand: 9, reorder_threshold: 6 },
    { id: 'demo-item-3', sku: 'DEMO-SKU-003', name: 'Sample wiper blade', unit: 'pc', quantity_on_hand: 5, reorder_threshold: 5 },
    { id: 'demo-item-4', sku: 'DEMO-SKU-004', name: 'Sample tire', unit: 'pc', quantity_on_hand: 24, reorder_threshold: 8 },
  ]
  const stockIssues: StockIssue[] = [
    { inventory_item_id: 'demo-item-2', quantity_delta: -20 },
    { inventory_item_id: 'demo-item-2', quantity_delta: -18 },
  ]

  const log = (n: number, status: IntegrationStatus, source_team: TeamCode, target_team: TeamCode, event_type: string): IntegrationQueueRow & { status: IntegrationStatus; source_team: TeamCode; target_team: TeamCode } => ({
    id: `demo-log-${n}`, created_at: at(-n, 10), status, source_team, target_team, event_type,
    attempts: status === 'queued' ? 0 : n, last_error: status === 'failed' ? 'Demo error: simulated timeout' : null,
  })
  const integrationLogs = [
    log(1, 'queued', 'team9', 'team5', 'trip.settlement.posted'),
    log(2, 'failed', 'team9', 'team6', 'purchase_order.created'),
    log(3, 'retrying', 'team9', 'team10', 'trip.status_changed'),
    log(4, 'succeeded', 'team9', 'team10', 'driver.assigned'),
    log(5, 'succeeded', 'team10', 'team9', 'booking.created'),
  ]

  return { drivers, vehicles, availableVehicles, maintenanceRecords, documents, trips, bookings, completedTrips, items, stockIssues, integrationLogs }
}
