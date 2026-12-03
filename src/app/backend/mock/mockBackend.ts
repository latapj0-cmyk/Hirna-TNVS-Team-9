// In-memory, read-only demonstration backend. It makes no network requests. It must not import the
// Supabase client or any feature service; tests/mockMode.test.ts checks that.
//
// Demo sign-in is a development convenience, not authentication: anyone can pick any role, and the
// role guards in the interface protect nothing.
import {
  buildTrend, expiringDocuments, INTEGRATION_STATUSES, isLowStock, PARTNER_TEAMS, stockRisks, UNRESOLVED_INTEGRATION_STATUSES,
} from '../../../features/dashboard/logic.ts'
import { maintenanceMilestones } from '../../../features/dashboard/maintenance.ts'
import type { QueueKey } from '../../../features/dashboard/queues.ts'
import {
  bookingsTable, complianceTable, driversTable, integrationsTable, lowStockTable, tripsTable, vehiclesTable, type QueueTable,
} from '../../../features/dashboard/queueTables.ts'
import { manilaDate } from '../../../utils/datetime.ts'
import type { Backend, DashboardData, DemoAccount } from '../types.ts'
import { demoData } from './fixtures.ts'

export const DEMO_SESSION_KEY = 'hirna.demo.account'

export const DEMO_ACCOUNTS: readonly DemoAccount[] = [
  { role: 'administrator', fullName: 'Andrea Demo', email: 'admin@demo.invalid' },
  { role: 'operational_dispatcher', fullName: 'Danilo Demo', email: 'dispatcher@demo.invalid' },
  { role: 'store_keeper', fullName: 'Sofia Demo', email: 'storekeeper@demo.invalid' },
  { role: 'fleet_auditor', fullName: 'Aurelio Demo', email: 'auditor@demo.invalid' },
]

type SessionStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function demoDashboard(): DashboardData {
  const data = () => demoData(new Date())

  const queues: Record<QueueKey, () => Promise<QueueTable>> = {
    drivers: async () => driversTable(data().drivers),
    vehicles: async () => vehiclesTable(data().availableVehicles),
    trips: async () => tripsTable(data().trips),
    bookings: async () => bookingsTable(data().bookings),
    compliance: async () => complianceTable(expiringDocuments(data().documents, manilaDate(new Date()))),
    'low-stock': async () => lowStockTable(data().items.filter(isLowStock)),
    integrations: async () => integrationsTable(data().integrationLogs.filter((log) => UNRESOLVED_INTEGRATION_STATUSES.includes(log.status))),
  }
  // Counts come from the queues, so a card can never disagree with the table it opens.
  const count = (key: QueueKey) => async () => (await queues[key]()).total

  return {
    queues,
    metrics: {
      drivers: count('drivers'), vehicles: count('vehicles'), trips: count('trips'), bookings: count('bookings'),
      compliance: count('compliance'), 'low-stock': count('low-stock'), integrations: count('integrations'),
    },
    loadTrend: async (from, to) => buildTrend(data().completedTrips, from, to),
    loadStockRisks: async () => stockRisks(data().items, data().stockIssues),
    loadMaintenanceMilestones: async () => maintenanceMilestones(data().vehicles, data().maintenanceRecords),
    loadIntegrationHealth: async () => {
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

export function createMockBackend(store: SessionStore): Backend {
  const listeners = new Set<(userId: string | null) => void>()
  const find = (email: string | null) => DEMO_ACCOUNTS.find((account) => account.email === email)
  // The email doubles as the user id; an unrecognised stored value counts as signed out.
  const current = () => find(store.getItem(DEMO_SESSION_KEY))?.email ?? null
  const notify = () => listeners.forEach((listener) => listener(current()))

  return {
    mode: 'mock',
    demoAccounts: DEMO_ACCOUNTS,
    data: demoDashboard(),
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
