// FICTIONAL demonstration data for the parts of mock mode that are still read-only. No record
// describes a real person, vehicle, trip or payment. Amounts are sample values, not tariffs, and
// reorder figures are not policy. Dates are relative to today so the screens stay meaningful.
// Drivers, vehicles and open trips are persisted records instead: see seed.ts.
import type { StockIssue, StockItem, TrendTrip } from '../../../features/dashboard/logic.ts'
import type { BookingQueueRow, IntegrationQueueRow } from '../../../features/dashboard/queueTables.ts'
import type { IntegrationStatus, TeamCode } from '../../../types/database.ts'
import { addDays, manilaDate, manilaDayStartIso } from '../../../utils/datetime.ts'

const range = (count: number): number[] => Array.from({ length: count }, (_, index) => index + 1)

export function demoData(now: Date) {
  const today = manilaDate(now)
  /** An instant on the Manila calendar day `offset` days from today. */
  const at = (offset: number, hour: number) => new Date(Date.parse(manilaDayStartIso(addDays(today, offset))) + hour * 3_600_000).toISOString()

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

  return { bookings, completedTrips, items, stockIssues, integrationLogs }
}
