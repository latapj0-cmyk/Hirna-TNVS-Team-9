// What the interface needs from a data source. Implemented by supabaseBackend and mock/mockBackend.
import type { StockRisk, TrendPoint } from '../../features/dashboard/logic.ts'
import type { DispatchSummary } from '../../features/dispatch/summary.ts'
import type { DispatchRepository } from '../../features/dispatch/types.ts'
import type { Milestone } from '../../features/dashboard/maintenance.ts'
import type { QueueKey } from '../../features/dashboard/queues.ts'
import type { QueueTable } from '../../features/dashboard/queueTables.ts'
import type { DriverRepository } from '../../features/drivers/types.ts'
import type { VehicleRepository } from '../../features/fleet/types.ts'
import type { WalletRepository } from '../../features/wallet/types.ts'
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
  /** Only where local booking and trip records exist. */
  loadDispatchSummary?: () => Promise<DispatchSummary>
  loadStockRisks: () => Promise<StockRisk[]>
  loadMaintenanceMilestones: () => Promise<Milestone[]>
  loadIntegrationHealth: () => Promise<IntegrationHealthRow[]>
}

/** Driver, vehicle and dispatch records that can be browsed and, by permitted roles, changed. In the wallet, share rates can be changed, and settlements, their reversals, top-ups and their corrections simulated. */
export type Records = {
  drivers: DriverRepository
  vehicles: VehicleRepository
  dispatch: DispatchRepository
  wallet: WalletRepository
  /** Restores the demo records to their starting state. */
  reset: () => Promise<void>
}

export type DemoAccount = { email: string; fullName: string; role: Team9Role }

export type Backend = {
  mode: AppMode
  auth: AuthGateway
  data: DashboardData
  /** Null where no repository exists yet (Supabase mode keeps the read-only queues). */
  records: Records | null
  /** Selectable demo identities. Empty outside mock mode. */
  demoAccounts: readonly DemoAccount[]
}
