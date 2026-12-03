import type { Team9Role } from '../../types/database.ts'

export type Permission =
  | 'dashboard.read' | 'drivers.read' | 'fleet.read' | 'dispatch.manage' | 'trips.settle'
  | 'inventory.manage' | 'suppliers.manage' | 'requisitions.manage' | 'purchase_orders.manage'
  | 'reports.read' | 'activity_logs.read' | 'integrations.read' | 'drivers.manage' | 'fleet.manage'

// UI mirror of the role_permissions seed in schema.sql, kept static on purpose:
// - RLS policies and RPCs check the profile role directly and never read role_permissions, so loading
//   the table would not change what a user can access, only which controls are shown.
// - Guards stay synchronous, with no extra request or loading state that could fail open.
// tests/database.test.ts fails if this drifts from the seed. 'integrations.read' is not seeded; only the
// administrator wildcard grants it, matching the admin-only RLS policy on integration_logs. The same
// applies to 'drivers.manage' and 'fleet.manage' (admin-only writes in migration 000003).
export const ROLE_PERMISSIONS:Record<Team9Role, readonly Permission[] | '*'> = {
  administrator: '*',
  operational_dispatcher: ['dashboard.read', 'drivers.read', 'fleet.read', 'dispatch.manage', 'trips.settle'],
  store_keeper: ['dashboard.read', 'inventory.manage', 'suppliers.manage', 'requisitions.manage', 'purchase_orders.manage'],
  fleet_auditor: ['dashboard.read', 'drivers.read', 'fleet.read', 'reports.read', 'activity_logs.read'],
}

export const ROLE_LABELS: Record<Team9Role, string> = {
  administrator: 'Fleet Administrator',
  operational_dispatcher: 'Operational Dispatcher',
  store_keeper: 'Store Keeper',
  fleet_auditor: 'Fleet Auditor',
}

export function can(role: Team9Role | null | undefined, permission: Permission): boolean {
  if (!role) return false
  const granted = ROLE_PERMISSIONS[role]
  if (granted === undefined) return false
  return granted === '*' || granted.includes(permission)
}

/** Driver contact details are for administration and dispatch, not for compliance review. */
export const canContactDrivers = (role: Team9Role | null | undefined): boolean =>
  can(role, 'drivers.manage') || can(role, 'dispatch.manage')

/** Roles that review the fleet and its reports see document status and history. */
export const canAuditFleet = (role: Team9Role | null | undefined): boolean =>
  can(role, 'fleet.read') && can(role, 'reports.read')

/** Bookings and trips: dispatch manages them; the auditing role only reads. */
export const canViewDispatch = (role: Team9Role | null | undefined): boolean =>
  can(role, 'dispatch.manage') || canAuditFleet(role)

export function canAny(role: Team9Role | null | undefined, permissions: readonly Permission[]): boolean {
  return permissions.some((permission) => can(role, permission))
}
