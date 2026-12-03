// Columns and cell formatting for each queue, shared by every data source so they cannot drift apart.
import { formatDate, formatDateTime } from '../../utils/datetime.ts'
import { formatNumber, formatPhp, humanize } from '../../utils/format.ts'
import { DOCUMENT_LABELS } from './documentLabels.ts'
import type { ExpiringDocument, StockItem } from './logic.ts'

export const QUEUE_LIMIT = 200

export type QueueTable = { columns: string[]; rows: { id: string; cells: string[] }[]; total: number }

export type DriverQueueRow = { id: string; driver_code: string; first_name: string; last_name: string; mobile_number: string | null; license_valid_until: string | null }
export type VehicleQueueRow = { id: string; vehicle_code: string; plate_number: string; make: string; model: string; service_tier: string; current_odometer_km: number }
export type TripQueueRow = {
  id: string; status: string; assigned_at: string
  drivers: { first_name: string; last_name: string } | null
  vehicles: { plate_number: string } | null
  bookings: { pickup_label: string; dropoff_label: string } | null
}
export type BookingQueueRow = { id: string; requested_at: string; status: string; service_type: string; pickup_label: string; dropoff_label: string; quoted_fare: number }
export type IntegrationQueueRow = { id: string; created_at: string; status: string; source_team: string; target_team: string; event_type: string; attempts: number; last_error: string | null }

function table<Row>(columns: string[], map: (row: Row) => { id: string; cells: string[] }) {
  return (rows: readonly Row[], total: number = rows.length): QueueTable => ({ columns, rows: rows.map(map), total })
}

export function withoutColumn({ columns, rows, total }: QueueTable, name: string): QueueTable {
  const keep = (_: string, index: number) => columns[index] !== name
  return { columns: columns.filter(keep), rows: rows.map((row) => ({ id: row.id, cells: row.cells.filter(keep) })), total }
}

export const driversTable = table<DriverQueueRow>(
  ['Code', 'Name', 'Mobile', 'LTO license valid until'],
  (d) => ({ id: d.id, cells: [d.driver_code, `${d.first_name} ${d.last_name}`, d.mobile_number ?? '—', d.license_valid_until ? formatDate(d.license_valid_until) : 'Missing'] }),
)

export const vehiclesTable = table<VehicleQueueRow>(
  ['Code', 'Plate', 'Vehicle', 'Service tier', 'Odometer (km)'],
  (v) => ({ id: v.id, cells: [v.vehicle_code, v.plate_number, `${v.make} ${v.model}`, v.service_tier, formatNumber(v.current_odometer_km)] }),
)

export const tripsTable = table<TripQueueRow>(
  ['Assigned', 'Status', 'Driver', 'Plate', 'Pickup', 'Drop-off'],
  (t) => ({ id: t.id, cells: [formatDateTime(t.assigned_at), humanize(t.status), t.drivers ? `${t.drivers.first_name} ${t.drivers.last_name}` : '—', t.vehicles?.plate_number ?? '—', t.bookings?.pickup_label ?? '—', t.bookings?.dropoff_label ?? '—'] }),
)

export const bookingsTable = table<BookingQueueRow>(
  ['Requested', 'Status', 'Service', 'Pickup', 'Drop-off', 'Quoted fare'],
  (b) => ({ id: b.id, cells: [formatDateTime(b.requested_at), humanize(b.status), humanize(b.service_type), b.pickup_label, b.dropoff_label, formatPhp(b.quoted_fare)] }),
)

export const complianceTable = table<ExpiringDocument>(
  ['Driver / vehicle', 'Document', 'Valid until', 'State'],
  (d) => ({ id: `${d.ownerId}:${d.documentType}`, cells: [d.ownerLabel, DOCUMENT_LABELS[d.documentType], formatDate(d.validUntil), d.expired ? 'Expired' : 'Expiring'] }),
)

export const lowStockTable = table<StockItem>(
  ['SKU', 'Item', 'On hand', 'Reorder threshold', 'Unit'],
  (i) => ({ id: i.id, cells: [i.sku, i.name, formatNumber(i.quantity_on_hand), formatNumber(i.reorder_threshold), i.unit] }),
)

export const integrationsTable = table<IntegrationQueueRow>(
  ['Created', 'Status', 'Route', 'Event', 'Attempts', 'Last error'],
  (l) => ({ id: l.id, cells: [formatDateTime(l.created_at), humanize(l.status), `${l.source_team} → ${l.target_team}`, l.event_type, String(l.attempts), l.last_error ?? '—'] }),
)
