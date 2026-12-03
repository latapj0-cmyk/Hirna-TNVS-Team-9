import { can, type Permission } from '../../lib/permissions/permissions.ts'
import type { Team9Role } from '../../types/database.ts'

export type QueueKey = 'drivers' | 'vehicles' | 'trips' | 'bookings' | 'compliance' | 'low-stock' | 'integrations'

export type Queue = {
  key: QueueKey; title: string; kpiLabel: string; hint: string; permission: Permission; empty: string
  /** Also opens the queue, but only with the local records backend, which limits what such a role receives. */
  recordsPermission?: Permission
}

export const QUEUES: readonly Queue[] = [
  { key: 'drivers', title: 'Qualified drivers', kpiLabel: 'Qualified drivers', hint: 'Driver status = qualified. Dispatch still rechecks documents.', permission: 'drivers.read', empty: 'No qualified drivers.' },
  { key: 'vehicles', title: 'Available vehicles', kpiLabel: 'Available vehicles', hint: 'Vehicle status = available. Dispatch still rechecks documents.', permission: 'fleet.read', empty: 'No available vehicles.' },
  { key: 'trips', title: 'Active trips', kpiLabel: 'Active trips', hint: 'Assigned through in progress', permission: 'dispatch.manage', recordsPermission: 'reports.read', empty: 'No active trips.' },
  { key: 'bookings', title: "Today's bookings", kpiLabel: "Today's bookings", hint: 'Requested today, Asia/Manila', permission: 'dispatch.manage', recordsPermission: 'reports.read', empty: 'No bookings requested today.' },
  { key: 'compliance', title: 'Compliance expiry', kpiLabel: 'Expiring compliance', hint: 'Expired or due within 30 days', permission: 'drivers.read', empty: 'No documents are expired or due within 30 days.' },
  { key: 'low-stock', title: 'Low stock', kpiLabel: 'Low-stock items', hint: 'At or below reorder threshold', permission: 'inventory.manage', empty: 'All items are above their reorder thresholds.' },
  { key: 'integrations', title: 'Integration events', kpiLabel: 'Unresolved integrations', hint: 'Queued, retrying, failed or dead letter', permission: 'integrations.read', empty: 'No unresolved integration events.' },
]

export const findQueue = (key: string | undefined): Queue | undefined => QUEUES.find((queue) => queue.key === key)

export const canOpenQueue = (role: Team9Role | null, queue: Queue, records = false): boolean =>
  can(role, queue.permission) || (records && queue.recordsPermission !== undefined && can(role, queue.recordsPermission))

export const queuesFor = (role: Team9Role, records = false): Queue[] => QUEUES.filter((queue) => canOpenQueue(role, queue, records))
