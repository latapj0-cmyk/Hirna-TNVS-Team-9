import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findQueue, queuesFor } from '../src/features/dashboard/queues.ts'
import { can } from '../src/lib/permissions/permissions.ts'
import type { Team9Role } from '../src/types/database.ts'

const keys = (role: Team9Role) => queuesFor(role).map((queue) => queue.key)

test('administrator can open every queue', () => {
  assert.equal(keys('administrator').length, 7)
  assert.ok(can('administrator', 'integrations.read'))
})

test('other roles only reach their queues', () => {
  assert.deepEqual(keys('operational_dispatcher'), ['drivers', 'vehicles', 'trips', 'bookings', 'compliance'])
  assert.deepEqual(keys('store_keeper'), ['low-stock'])
  assert.deepEqual(keys('fleet_auditor'), ['drivers', 'vehicles', 'compliance'])
  assert.deepEqual(queuesFor('fleet_auditor', true).map((queue) => queue.key), ['drivers', 'vehicles', 'trips', 'bookings', 'compliance'])
  assert.deepEqual(queuesFor('store_keeper', true).map((queue) => queue.key), ['low-stock'])
})

test('denies privileged actions, missing roles and unknown queues', () => {
  assert.equal(can('fleet_auditor', 'dispatch.manage'), false)
  assert.equal(can('store_keeper', 'trips.settle'), false)
  assert.equal(can(null, 'dashboard.read'), false)
  assert.equal(can(undefined, 'dashboard.read'), false)
  assert.equal(findQueue('nope'), undefined)
})
