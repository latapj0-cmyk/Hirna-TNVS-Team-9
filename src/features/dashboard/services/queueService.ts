import { supabase } from '../../../lib/supabase/client.ts'
import { formatDate, formatDateTime } from '../../../utils/datetime.ts'
import { formatNumber, formatPhp, humanize } from '../../../utils/format.ts'
import { DOCUMENT_LABELS } from '../documentLabels.ts'
import { ACTIVE_TRIP_STATUSES, UNRESOLVED_INTEGRATION_STATUSES } from '../logic.ts'
import type { QueueKey } from '../queues.ts'
import { listExpiringDocuments, listLowStock, todayRange } from './metricsService.ts'

export const QUEUE_LIMIT = 200

export type QueueTable = { columns: string[]; rows: { id: string; cells: string[] }[]; total: number }

type Result<Row> = { data: Row[] | null; error: { message: string } | null; count: number | null }

function toTable<Row>(columns: string[], result: Result<Row>, map: (row: Row) => { id: string; cells: string[] }): QueueTable {
  if (result.error || !result.data) throw new Error(result.error?.message || 'Request failed')
  return { columns, rows: result.data.map(map), total: result.count ?? result.data.length }
}

const COUNT = { count: 'exact' } as const

export const QUEUE_LOADERS: Record<QueueKey, () => Promise<QueueTable>> = {
  drivers: async () => toTable(
    ['Code', 'Name', 'Mobile', 'LTO license valid until'],
    await supabase.from('drivers').select('id, driver_code, first_name, last_name, mobile_number, license_valid_until', COUNT)
      .eq('status', 'qualified').order('license_valid_until').limit(QUEUE_LIMIT),
    (d) => ({ id: d.id, cells: [d.driver_code, `${d.first_name} ${d.last_name}`, d.mobile_number ?? '—', d.license_valid_until ? formatDate(d.license_valid_until) : 'Missing'] }),
  ),
  vehicles: async () => toTable(
    ['Code', 'Plate', 'Vehicle', 'Service tier', 'Odometer (km)'],
    await supabase.from('vehicles').select('id, vehicle_code, plate_number, make, model, service_tier, current_odometer_km', COUNT)
      .eq('status', 'available').order('vehicle_code').limit(QUEUE_LIMIT),
    (v) => ({ id: v.id, cells: [v.vehicle_code, v.plate_number, `${v.make} ${v.model}`, v.service_tier, formatNumber(v.current_odometer_km)] }),
  ),
  trips: async () => toTable(
    ['Assigned', 'Status', 'Driver', 'Plate', 'Pickup', 'Drop-off'],
    await supabase.from('trips')
      .select('id, status, assigned_at, drivers(first_name, last_name), vehicles(plate_number), bookings(pickup_label, dropoff_label)', COUNT)
      .in('status', ACTIVE_TRIP_STATUSES).order('assigned_at').limit(QUEUE_LIMIT),
    (t) => ({ id: t.id, cells: [formatDateTime(t.assigned_at), humanize(t.status), t.drivers ? `${t.drivers.first_name} ${t.drivers.last_name}` : '—', t.vehicles?.plate_number ?? '—', t.bookings?.pickup_label ?? '—', t.bookings?.dropoff_label ?? '—'] }),
  ),
  bookings: async () => {
    const { from, to } = todayRange()
    return toTable(
      ['Requested', 'Status', 'Service', 'Pickup', 'Drop-off', 'Quoted fare'],
      await supabase.from('bookings').select('id, requested_at, status, service_type, pickup_label, dropoff_label, quoted_fare', COUNT)
        .gte('requested_at', from).lt('requested_at', to).order('requested_at').limit(QUEUE_LIMIT),
      (b) => ({ id: b.id, cells: [formatDateTime(b.requested_at), humanize(b.status), humanize(b.service_type), b.pickup_label, b.dropoff_label, formatPhp(b.quoted_fare)] }),
    )
  },
  compliance: async () => {
    const documents = await listExpiringDocuments()
    return {
      columns: ['Driver / vehicle', 'Document', 'Valid until', 'State'],
      rows: documents.map((d) => ({ id: `${d.ownerId}:${d.documentType}`, cells: [d.ownerLabel, DOCUMENT_LABELS[d.documentType], formatDate(d.validUntil), d.expired ? 'Expired' : 'Expiring'] })),
      total: documents.length,
    }
  },
  'low-stock': async () => {
    const items = await listLowStock()
    return {
      columns: ['SKU', 'Item', 'On hand', 'Reorder threshold', 'Unit'],
      rows: items.map((i) => ({ id: i.id, cells: [i.sku, i.name, formatNumber(i.quantity_on_hand), formatNumber(i.reorder_threshold), i.unit] })),
      total: items.length,
    }
  },
  integrations: async () => toTable(
    ['Created', 'Status', 'Route', 'Event', 'Attempts', 'Last error'],
    // Payloads are deliberately not selected.
    await supabase.from('integration_logs').select('id, created_at, status, source_team, target_team, event_type, attempts, last_error', COUNT)
      .in('status', UNRESOLVED_INTEGRATION_STATUSES).order('created_at', { ascending: false }).limit(QUEUE_LIMIT),
    (l) => ({ id: l.id, cells: [formatDateTime(l.created_at), humanize(l.status), `${l.source_team} → ${l.target_team}`, l.event_type, String(l.attempts), l.last_error ?? '—'] }),
  ),
}
