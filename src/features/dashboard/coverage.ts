import { can } from '../../lib/permissions/permissions.ts'
import type { Team9Role } from '../../types/database.ts'

export type Gap = { area: string; detail: string }

/**
 * Dashboard information that has no data source in the app yet, limited to what the role may see.
 * `records` is true where local record repositories exist, which supply dispatch monitoring.
 */
export function dashboardGaps(role: Team9Role, records = false): Gap[] {
  const gaps: (Gap & { show: boolean })[] = [
    { area: 'Driver totals', detail: 'Registered drivers across every status', show: can(role, 'drivers.read') },
    { area: 'Fleet readiness', detail: 'Vehicles under maintenance, grounded vehicles and readiness summary', show: can(role, 'fleet.read') },
    { area: 'Dispatch monitoring', detail: 'Pending assignments, completed-trip counts and dispatch activity', show: !records && can(role, 'dispatch.manage') },
    { area: 'Requisitions', detail: 'Requisitions and purchase orders awaiting action', show: can(role, 'requisitions.manage') },
    { area: 'Financial overview', detail: records
      ? 'Driver earnings and settlement figures. No trip is settled in this demo, and wallet balances are fictional starting amounts'
      : 'Driver earnings, pending settlements and wallet summaries', show: role === 'administrator' },
    { area: 'Recent activity', detail: 'Driver, vehicle, maintenance and system events', show: can(role, 'activity_logs.read') },
  ]
  return gaps.filter((gap) => gap.show).map(({ area, detail }) => ({ area, detail }))
}
