// What the interface needs from a data source. Implemented by supabaseBackend and mock/mockBackend.
import type { StockRisk, TrendPoint } from '../../features/dashboard/logic.ts'
import type { Milestone } from '../../features/dashboard/maintenance.ts'
import type { QueueKey } from '../../features/dashboard/queues.ts'
import type { QueueTable } from '../../features/dashboard/queueTables.ts'
import type { IntegrationStatus, Team9Role, TeamCode } from '../../types/database.ts'
import type { Profile } from '../../types/domain.ts'
import type { AppMode } from './appMode.ts'

export type AuthGateway = {
  /** Reports the restored session and every later change. Returns an unsubscribe function. */
  subscribe: (listener: (userId: string | null) => void) => () => void
  loadProfile: (userId: string) => Promise<{ profile: Profile | null; error: string | null }>
  /** Resolves to an error message, or null on success. */
  signIn: (email: string, password: string) => Promise<string | null>
  signOut: () => Promise<void>
}

export type IntegrationHealthRow = {
  team: Exclude<TeamCode, 'team9'>
  counts: { status: IntegrationStatus; count: number }[]
}

export type DashboardData = {
  metrics: Record<QueueKey, () => Promise<number>>
  queues: Record<QueueKey, () => Promise<QueueTable>>
  loadTrend: (from: string, to: string) => Promise<TrendPoint[]>
  loadStockRisks: () => Promise<StockRisk[]>
  loadMaintenanceMilestones: () => Promise<Milestone[]>
  loadIntegrationHealth: () => Promise<IntegrationHealthRow[]>
}

export type DemoAccount = { email: string; fullName: string; role: Team9Role }

export type Backend = {
  mode: AppMode
  auth: AuthGateway
  data: DashboardData
  /** Selectable demo identities. Empty outside mock mode. */
  demoAccounts: readonly DemoAccount[]
}
