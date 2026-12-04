import type { IconName } from '../components/ui/iconPaths.ts'
import { findQueue, type QueueKey } from '../features/dashboard/queues.ts'
import { can, type Permission } from '../lib/permissions/permissions.ts'
import type { Team9Role } from '../types/database.ts'

export type ModuleGroup = 'Overview' | 'Operations' | 'Finance & Supply' | 'Administration'

export type AppModule = {
  key: string
  path: string
  label: string
  icon: IconName
  group: ModuleGroup
  description: string
  /** A permission, or an explicit role list where no permission exists for the module. */
  access: { permission: Permission } | { roles: readonly Team9Role[] }
  /** Also opens the module, but only where record screens exist (they provide a limited view). */
  recordsPermission?: Permission
  /** Existing read-only queues shown inside this module. */
  queues: readonly QueueKey[]
  /** Capabilities that are not built yet; shown to users as such. */
  planned: readonly string[]
  /** What is still missing where record screens exist and replace `planned`. */
  notBuilt?: readonly string[]
}

// UI visibility only; RLS enforces data access. The role lists follow the read/write policies in
// schema.sql and migration 000003 (wallets: administrator only).
export const MODULES: readonly AppModule[] = [
  {
    key: 'dashboard', path: '/dashboard', label: 'Administrator Dashboard', icon: 'dashboard', group: 'Overview',
    description: 'Operational queues, exceptions and trends.',
    access: { permission: 'dashboard.read' }, queues: [], planned: [],
  },
  {
    key: 'drivers', path: '/drivers', label: 'Driver Information', icon: 'driver', group: 'Operations',
    description: 'Driver eligibility, LTO licensing and compliance expiry.',
    access: { permission: 'drivers.read' }, queues: ['drivers', 'compliance'],
    planned: ['Full driver list across every status', 'Driver profile with LTO license and LTFRB accreditation', 'NBI, police clearance and drug test records', 'Adding and updating driver records'],
  },
  {
    key: 'fleet', path: '/fleet', label: 'Fleet Management', icon: 'vehicle', group: 'Operations',
    description: 'Vehicle availability and identification.',
    access: { permission: 'fleet.read' }, recordsPermission: 'inventory.manage', queues: ['vehicles'],
    planned: ['Full vehicle list including grounded and under-maintenance units', 'Vehicle detail with OR/CR, MVIR, PAMI/CTPL and PA/CPC records', 'Grounding with a recorded reason', 'Maintenance history and odometer logs'],
  },
  {
    key: 'dispatch', path: '/dispatch', label: 'Dispatch & Trip Management', icon: 'route', group: 'Operations',
    description: "Active trips and today's bookings.",
    access: { permission: 'dispatch.manage' }, recordsPermission: 'reports.read', queues: ['trips', 'bookings'],
    planned: ['Driver and vehicle assignment', 'Trip status updates and trip detail', 'Cash collection and meter readings', 'Dispatch activity history'],
    notBuilt: [
      'Reassigning a trip, or cancelling a booking that has no trip', 'Cash collection and meter readings',
      'Settlement at completion: the administrator simulates it in the wallet', 'Real payment confirmation and delivery to partner teams',
      'GPS, maps and live updates', 'Activity log entries for dispatch actions',
    ],
  },
  {
    key: 'wallet', path: '/wallet', label: 'Driver Wallet & Earnings', icon: 'wallet', group: 'Finance & Supply',
    description: 'Driver wallet balances, earnings and settlements.',
    access: { roles: ['administrator'] }, queues: [],
    planned: ['Earned Payout Balance and Prepaid Load per driver', 'Earnings and wallet ledger history', 'Settlement status per completed trip', 'Payout requests to Team 5'],
    notBuilt: [
      'Real cash collection and payment confirmation: both are simulated here',
      'Meter readings, so Metered Taxi trips cannot be settled',
      'Real top-up payments: top-ups are simulated here',
      'Adjustments that do not correct a top-up, passenger refunds, and reversing a reversal',
      'Payout requests and approvals',
      'Delivery to Team 5 and its acknowledgements',
    ],
  },
  {
    key: 'fuel', path: '/fuel', label: 'Fuel & Consumables', icon: 'fuel', group: 'Finance & Supply',
    description: 'Fuel records and consumption history.',
    access: { roles: ['administrator', 'operational_dispatcher'] }, queues: [],
    planned: ['Fuel log entry per vehicle', 'Consumption history by vehicle and date range', 'Consumable usage records'],
  },
  {
    key: 'store-room', path: '/store-room', label: 'Store Room & Suppliers', icon: 'box', group: 'Finance & Supply',
    description: 'Stock levels against reorder thresholds.',
    access: { permission: 'inventory.manage' }, queues: ['low-stock'],
    planned: ['Full inventory catalog with stock movements', 'Maintenance requisitions', 'Supplier records', 'Purchase orders and Team 6 reorder requests'],
  },
  {
    key: 'users', path: '/users', label: 'User Management', icon: 'users', group: 'Administration',
    description: 'Team 9 accounts, roles and account status.',
    access: { roles: ['administrator'] }, queues: [],
    planned: ['User account list with role and status', 'Account detail', 'Trusted role provisioning by an administrator'],
  },
  {
    key: 'logs', path: '/logs', label: 'Activity & API Integration Logs', icon: 'activity', group: 'Administration',
    description: 'Event history and partner integration status.',
    access: { permission: 'activity_logs.read' }, queues: ['integrations'],
    planned: ['Activity history with timestamps and categories', 'Full integration history including succeeded events', 'Error detail and retry status'],
  },
  {
    key: 'reports', path: '/reports', label: 'System Reports', icon: 'report', group: 'Administration',
    description: 'Date-range reports with CSV and print output.',
    access: { permission: 'reports.read' }, queues: [],
    planned: ['Report categories with date and status filters', 'Summary tables and charts', 'CSV download and print / save as PDF layout'],
  },
]

export function canOpen(role: Team9Role, module: AppModule, records = false): boolean {
  if (records && module.recordsPermission && can(role, module.recordsPermission)) return true
  return 'permission' in module.access ? can(role, module.access.permission) : module.access.roles.includes(role)
}

/** Modules shown in the sidebar for a role. */
export function modulesFor(role: Team9Role, records = false): AppModule[] {
  return MODULES.filter((module) => canOpen(role, module, records))
}

export const moduleByKey = (key: string): AppModule | undefined => MODULES.find((module) => module.key === key)

export const moduleForQueue = (queue: QueueKey): AppModule | undefined => MODULES.find((module) => module.queues.includes(queue))

/** Which sidebar entry a URL belongs to, including the /queues/:key deep links. */
export function moduleForPath(pathname: string): AppModule | undefined {
  const [, first, second] = pathname.split('/')
  if (first === 'queues') {
    const queue = findQueue(second)
    return queue && moduleForQueue(queue.key)
  }
  return MODULES.find((module) => module.path === `/${first}`)
}

/** The dashboard keeps its role-neutral name for non-administrators. */
export const moduleLabel = (module: AppModule, role: Team9Role): string =>
  module.key === 'dashboard' && role !== 'administrator' ? 'Operations Dashboard' : module.label
