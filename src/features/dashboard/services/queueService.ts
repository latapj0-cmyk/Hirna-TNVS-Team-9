import { supabase } from '../../../lib/supabase/client.ts'
import { ACTIVE_TRIP_STATUSES, todayRange, UNRESOLVED_INTEGRATION_STATUSES } from '../logic.ts'
import type { QueueKey } from '../queues.ts'
import {
  bookingsTable, complianceTable, driversTable, integrationsTable, lowStockTable, QUEUE_LIMIT, tripsTable, vehiclesTable, type QueueTable,
} from '../queueTables.ts'
import { listExpiringDocuments, listLowStock } from './metricsService.ts'

type Result<Row> = { data: Row[] | null; error: { message: string } | null; count: number | null }

function toTable<Row>(build: (rows: readonly Row[], total?: number) => QueueTable, result: Result<Row>): QueueTable {
  if (result.error || !result.data) throw new Error(result.error?.message || 'Request failed')
  return build(result.data, result.count ?? result.data.length)
}

const COUNT = { count: 'exact' } as const

export const QUEUE_LOADERS: Record<QueueKey, () => Promise<QueueTable>> = {
  drivers: async () => toTable(
    driversTable,
    await supabase.from('drivers').select('id, driver_code, first_name, last_name, mobile_number, license_valid_until', COUNT)
      .eq('status', 'qualified').order('license_valid_until').limit(QUEUE_LIMIT),
  ),
  vehicles: async () => toTable(
    vehiclesTable,
    await supabase.from('vehicles').select('id, vehicle_code, plate_number, make, model, service_tier, current_odometer_km', COUNT)
      .eq('status', 'available').order('vehicle_code').limit(QUEUE_LIMIT),
  ),
  trips: async () => toTable(
    tripsTable,
    await supabase.from('trips')
      .select('id, status, assigned_at, drivers(first_name, last_name), vehicles(plate_number), bookings(pickup_label, dropoff_label)', COUNT)
      .in('status', ACTIVE_TRIP_STATUSES).order('assigned_at').limit(QUEUE_LIMIT),
  ),
  bookings: async () => {
    const { from, to } = todayRange()
    return toTable(
      bookingsTable,
      await supabase.from('bookings').select('id, requested_at, status, service_type, pickup_label, dropoff_label, quoted_fare', COUNT)
        .gte('requested_at', from).lt('requested_at', to).order('requested_at').limit(QUEUE_LIMIT),
    )
  },
  compliance: async () => complianceTable(await listExpiringDocuments()),
  'low-stock': async () => lowStockTable(await listLowStock()),
  integrations: async () => toTable(
    integrationsTable,
    // Payloads are deliberately not selected.
    await supabase.from('integration_logs').select('id, created_at, status, source_team, target_team, event_type, attempts, last_error', COUNT)
      .in('status', UNRESOLVED_INTEGRATION_STATUSES).order('created_at', { ascending: false }).limit(QUEUE_LIMIT),
  ),
}
