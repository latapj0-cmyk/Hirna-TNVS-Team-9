import { supabase } from '../../../lib/supabase/client.ts'
import { fetchAll } from '../../../lib/supabase/fetchAll.ts'
import { addDays, manilaDate, manilaDayStartIso } from '../../../utils/datetime.ts'
import { ACTIVE_TRIP_STATUSES, expiringDocuments, isLowStock, UNRESOLVED_INTEGRATION_STATUSES, type ComplianceDocument, type ExpiringDocument } from '../logic.ts'
import type { QueueKey } from '../queues.ts'

type CountResult = { count: number | null; error: { message: string } | null; status: number }

export function readCount({ count, error, status }: CountResult): number {
  // HEAD requests can fail with an empty message, so fall back to the HTTP status.
  if (error || count === null) throw new Error(error?.message || `Request failed (HTTP ${status})`)
  return count
}

export function todayRange() {
  const today = manilaDate(new Date())
  return { from: manilaDayStartIso(today), to: manilaDayStartIso(addDays(today, 1)) }
}

const HEAD = { count: 'exact', head: true } as const

export async function listExpiringDocuments(): Promise<ExpiringDocument[]> {
  const [drivers, driverDocs, vehicleDocs] = await Promise.all([
    fetchAll((from, to) => supabase.from('drivers')
      .select('id, driver_code, first_name, last_name, license_valid_until')
      .neq('status', 'inactive').order('id').range(from, to)),
    // The LTO professional license is authoritative on drivers.license_valid_until.
    fetchAll((from, to) => supabase.from('driver_documents')
      .select('driver_id, document_type, valid_until')
      .neq('document_type', 'lto_professional_license').not('valid_until', 'is', null).order('id').range(from, to)),
    fetchAll((from, to) => supabase.from('vehicle_documents')
      .select('vehicle_id, document_type, valid_until, vehicles!inner(vehicle_code, plate_number, status)')
      .neq('vehicles.status', 'inactive').not('valid_until', 'is', null).order('id').range(from, to)),
  ])
  const labels = new Map(drivers.map((d) => [d.id, `${d.driver_code} · ${d.first_name} ${d.last_name}`]))
  const documents: ComplianceDocument[] = [
    ...drivers.map((d): ComplianceDocument => ({
      ownerId: d.id, ownerLabel: labels.get(d.id) ?? d.driver_code,
      documentType: 'lto_professional_license', validUntil: d.license_valid_until,
    })),
    // Documents of inactive drivers have no label and are skipped.
    ...driverDocs.flatMap((doc): ComplianceDocument[] => {
      const ownerLabel = labels.get(doc.driver_id)
      return ownerLabel ? [{ ownerId: doc.driver_id, ownerLabel, documentType: doc.document_type, validUntil: doc.valid_until }] : []
    }),
    ...vehicleDocs.map((doc): ComplianceDocument => ({
      ownerId: doc.vehicle_id, ownerLabel: `${doc.vehicles.vehicle_code} · ${doc.vehicles.plate_number}`,
      documentType: doc.document_type, validUntil: doc.valid_until,
    })),
  ]
  return expiringDocuments(documents, manilaDate(new Date()))
}

export async function listLowStock() {
  // PostgREST cannot compare two columns, so the threshold rule is applied here.
  const items = await fetchAll((from, to) => supabase.from('inventory_items')
    .select('id, sku, name, unit, quantity_on_hand, reorder_threshold').order('sku').range(from, to))
  return items.filter(isLowStock)
}

export const METRIC_LOADERS: Record<QueueKey, () => Promise<number>> = {
  drivers: async () => readCount(await supabase.from('drivers').select('*', HEAD).eq('status', 'qualified')),
  vehicles: async () => readCount(await supabase.from('vehicles').select('*', HEAD).eq('status', 'available')),
  trips: async () => readCount(await supabase.from('trips').select('*', HEAD).in('status', ACTIVE_TRIP_STATUSES)),
  bookings: async () => {
    const { from, to } = todayRange()
    return readCount(await supabase.from('bookings').select('*', HEAD).gte('requested_at', from).lt('requested_at', to))
  },
  compliance: async () => (await listExpiringDocuments()).length,
  'low-stock': async () => (await listLowStock()).length,
  integrations: async () => readCount(await supabase.from('integration_logs').select('*', HEAD).in('status', UNRESOLVED_INTEGRATION_STATUSES)),
}
