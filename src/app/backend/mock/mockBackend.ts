// Local demonstration backend. It makes no network requests. Drivers, vehicles, bookings, trips, wallets and simulated settlements
// persist in the browser's database (IndexedDB); low stock, parts usage and integration events are read-only
// sample data. It must not import the Supabase client or any feature service; tests/mockMode.test.ts checks that.
//
// Demo sign-in is a development convenience, not authentication: anyone can pick any role, and the
// role guards in the interface protect nothing.
import {
  buildTrend, type ComplianceDocument, expiringDocuments, INTEGRATION_STATUSES, isLowStock, PARTNER_TEAMS, stockRisks, UNRESOLVED_INTEGRATION_STATUSES,
} from '../../../features/dashboard/logic.ts'
import { maintenanceMilestones } from '../../../features/dashboard/maintenance.ts'
import { fullName } from '../../../features/drivers/rules.ts'
import { preventiveRecords } from '../../../features/fleet/rules.ts'
import { canOpenQueue, findQueue, type QueueKey } from '../../../features/dashboard/queues.ts'
import {
  bookingsTable, complianceTable, driversTable, integrationsTable, lowStockTable, tripsTable, vehiclesTable, withoutColumn, type QueueTable,
} from '../../../features/dashboard/queueTables.ts'
import { can, canAny, canContactDrivers, type Permission } from '../../../lib/permissions/permissions.ts'
import { RecordsError } from '../../../lib/records.ts'
import type { Team9Role } from '../../../types/database.ts'
import { manilaDate } from '../../../utils/datetime.ts'
import type { Backend, DashboardData, DemoAccount } from '../types.ts'
import { hasDate, summarizeDispatch } from '../../../features/dispatch/summary.ts'
import type { DispatchRepository } from '../../../features/dispatch/types.ts'
import { demoData } from './fixtures.ts'
import type { DocumentStore } from './documentStore.ts'
import { createRecords } from './repositories.ts'
import type { DemoRecords } from './seed.ts'
import { createRecordsStore, isOpenTrip, type KeyValueStore, type RecordsStore } from './storage.ts'

export const DEMO_SESSION_KEY = 'hirna.demo.account'

export const DEMO_ACCOUNTS: readonly DemoAccount[] = [
  { role: 'administrator', fullName: 'Andrea Demo', email: 'admin@demo.invalid' },
  { role: 'operational_dispatcher', fullName: 'Danilo Demo', email: 'dispatcher@demo.invalid' },
  { role: 'store_keeper', fullName: 'Sofia Demo', email: 'storekeeper@demo.invalid' },
  { role: 'fleet_auditor', fullName: 'Aurelio Demo', email: 'auditor@demo.invalid' },
]

/** Mirrors the compliance queue of the database service: inactive drivers and vehicles are left out. */
function complianceDocuments({ drivers, vehicles }: DemoRecords): ComplianceDocument[] {
  return [
    ...drivers.filter((d) => d.status !== 'inactive').flatMap((d) => {
      const owner = { ownerId: d.id, ownerLabel: `${d.driver_code} · ${fullName(d)}` }
      return [
        { ...owner, documentType: 'lto_professional_license' as const, validUntil: d.license_valid_until },
        ...d.documents.map((doc) => ({ ...owner, documentType: doc.document_type, validUntil: doc.valid_until })),
      ]
    }),
    ...vehicles.filter((v) => v.status !== 'inactive').flatMap((v) => v.documents.map((doc) => ({
      ownerId: v.id, ownerLabel: `${v.vehicle_code} · ${v.plate_number}`, documentType: doc.document_type, validUntil: doc.valid_until,
    }))),
  ]
}

function demoDashboard(store: RecordsStore, currentRole: () => Team9Role | null, dispatch: DispatchRepository): DashboardData {
  const data = () => demoData(new Date())
  // Demo behaviour like the route guards, so a direct call gets no more than the screens would.
  const forbidden = () => new RecordsError('forbidden', 'Your role does not allow this.')
  const require = (permission: Permission) => {
    if (!can(currentRole(), permission)) throw forbidden()
  }
  const requireQueue = (key: QueueKey) => {
    if (!canOpenQueue(currentRole(), findQueue(key)!, true)) throw forbidden()
  }

  const loaders: Record<QueueKey, () => Promise<QueueTable>> = {
    drivers: async () => {
      const table = driversTable((await store.read()).drivers.filter((d) => d.status === 'qualified')
        .sort((a, b) => (a.license_valid_until ?? '9999').localeCompare(b.license_valid_until ?? '9999')))
      return canContactDrivers(currentRole()) ? table : withoutColumn(table, 'Mobile')
    },
    vehicles: async () => vehiclesTable((await store.read()).vehicles.filter((v) => v.status === 'available')
      .sort((a, b) => a.vehicle_code.localeCompare(b.vehicle_code))),
    trips: async () => {
      const { trips, drivers, vehicles } = await store.read()
      return tripsTable(trips.filter(isOpenTrip).map((trip) => ({
        id: trip.id, status: trip.status, assigned_at: trip.assigned_at,
        drivers: drivers.find((d) => d.id === trip.driver_id) ?? null,
        vehicles: vehicles.find((v) => v.id === trip.vehicle_id) ?? null,
        bookings: { pickup_label: trip.pickup_label, dropoff_label: trip.dropoff_label },
      })))
    },
    bookings: async () => {
      const today = manilaDate(new Date())
      const table = bookingsTable((await store.read()).bookings.filter((b) => manilaDate(new Date(b.requested_at)) === today)
        .sort((a, b) => a.requested_at.localeCompare(b.requested_at)))
      return can(currentRole(), 'dispatch.manage') ? table : withoutColumn(table, 'Quoted fare')
    },
    compliance: async () => complianceTable(expiringDocuments(complianceDocuments(await store.read()), manilaDate(new Date()))),
    'low-stock': async () => lowStockTable(data().items.filter(isLowStock)),
    integrations: async () => integrationsTable(data().integrationLogs.filter((log) => UNRESOLVED_INTEGRATION_STATUSES.includes(log.status))),
  }
  const guarded = (key: QueueKey) => async () => {
    requireQueue(key)
    return loaders[key]()
  }
  const queues: Record<QueueKey, () => Promise<QueueTable>> = {
    drivers: guarded('drivers'), vehicles: guarded('vehicles'), trips: guarded('trips'), bookings: guarded('bookings'),
    compliance: guarded('compliance'), 'low-stock': guarded('low-stock'), integrations: guarded('integrations'),
  }
  // Counts come from the queues, so a card can never disagree with the table it opens.
  const count = (key: QueueKey) => async () => (await queues[key]()).total

  return {
    queues,
    metrics: {
      drivers: count('drivers'), vehicles: count('vehicles'), trips: count('trips'), bookings: count('bookings'),
      compliance: count('compliance'), 'low-stock': count('low-stock'), integrations: count('integrations'),
    },
    loadTrend: async (from, to) => {
      if (!canAny(currentRole(), ['reports.read', 'dispatch.manage'])) throw forbidden()
      // Saved trips only, on their recorded completion date. Settlements here are simulated, so no revenue is shown.
      const completed = (await store.read()).trips.filter((trip) => hasDate(trip.completed_at))
        .map(({ status, completed_at }) => ({ status, completed_at, settlement_id: null, final_gross_fare: null }))
      return buildTrend(completed, from, to).map((point) => ({ ...point, revenue: null }))
    },
    // The repository applies the role's access, so the counts hold nothing the screens would not.
    loadDispatchSummary: async () => {
      const [bookings, trips] = await Promise.all([dispatch.listBookings(), dispatch.listTrips()])
      return summarizeDispatch(bookings, trips, can(currentRole(), 'dispatch.manage'))
    },
    loadStockRisks: async () => {
      require('inventory.manage')
      return stockRisks(data().items, data().stockIssues)
    },
    loadMaintenanceMilestones: async () => {
      require('fleet.read')
      const vehicles = (await store.read()).vehicles.filter((v) => v.status !== 'inactive')
      // A milestone carries its vehicle, so pass on only what it needs: no documents, evidence or notes.
      const identified = vehicles.map(({
        id, vehicle_code, plate_number, current_odometer_km, service_interval_km, last_service_odometer_km, last_service_at, service_config_verified_at,
      }) => ({ id, vehicle_code, plate_number, current_odometer_km, service_interval_km, last_service_odometer_km, last_service_at, service_config_verified_at }))
      return maintenanceMilestones(identified, preventiveRecords(vehicles))
    },
    loadIntegrationHealth: async () => {
      require('integrations.read')
      const logs = data().integrationLogs
      return PARTNER_TEAMS.map((team) => ({
        team,
        counts: INTEGRATION_STATUSES.map((status) => ({
          status,
          count: logs.filter((log) => log.status === status && (log.source_team === team || log.target_team === team)).length,
        })),
      }))
    },
  }
}

/** `store` keeps the demo sign-in and is where older demo records are upgraded from; `documents` keeps the records. */
export function createMockBackend(store: KeyValueStore, documents: DocumentStore): Backend {
  const listeners = new Set<(userId: string | null) => void>()
  const find = (email: string | null) => DEMO_ACCOUNTS.find((account) => account.email === email)
  // The email doubles as the user id; an unrecognised stored value counts as signed out.
  const current = () => find(store.getItem(DEMO_SESSION_KEY))?.email ?? null
  const notify = () => listeners.forEach((listener) => listener(current()))

  const recordsStore = createRecordsStore(documents, store)
  const currentRole = () => find(store.getItem(DEMO_SESSION_KEY))?.role ?? null

  const records = createRecords(recordsStore, currentRole)

  return {
    mode: 'mock',
    demoAccounts: DEMO_ACCOUNTS,
    data: demoDashboard(recordsStore, currentRole, records.dispatch),
    records,
    auth: {
      subscribe(listener) {
        listeners.add(listener)
        queueMicrotask(() => { if (listeners.has(listener)) listener(current()) })
        return () => { listeners.delete(listener) }
      },
      async loadProfile(userId) {
        const account = find(userId)
        const epoch = new Date(0).toISOString()
        return {
          profile: account
            ? { id: account.email, full_name: account.fullName, email: account.email, role: account.role, is_active: true, created_at: epoch, updated_at: epoch }
            : null,
          error: null,
        }
      },
      /** The password is ignored: demo accounts have none. */
      async signIn(email) {
        if (!find(email)) return 'Unknown demo account.'
        store.setItem(DEMO_SESSION_KEY, email)
        notify()
        return null
      },
      async signOut() {
        store.removeItem(DEMO_SESSION_KEY)
        notify()
      },
    },
  }
}
