import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MODULES, moduleForPath, modulesFor } from '../src/app/modules.ts'
import { filterColumnIndex, filterRows, paginate } from '../src/components/ui/tableLogic.ts'
import { dashboardGaps } from '../src/features/dashboard/coverage.ts'
import { QUEUES, queuesFor } from '../src/features/dashboard/queues.ts'
import type { Team9Role } from '../src/types/database.ts'

const ROLES: readonly Team9Role[] = ['administrator', 'operational_dispatcher', 'store_keeper', 'fleet_auditor']
const keys = (role: Team9Role) => modulesFor(role).map((module) => module.key)

test('each role sees only its modules', () => {
  assert.equal(keys('administrator').length, 10)
  assert.deepEqual(keys('operational_dispatcher'), ['dashboard', 'drivers', 'fleet', 'dispatch', 'fuel'])
  assert.deepEqual(keys('store_keeper'), ['dashboard', 'store-room'])
  assert.deepEqual(keys('fleet_auditor'), ['dashboard', 'drivers', 'fleet', 'logs', 'reports'])
})

test('every queue is reachable from a module the same role can open', () => {
  for (const role of ROLES) {
    const reachable = modulesFor(role).flatMap((module) => module.queues)
    for (const queue of queuesFor(role)) assert.ok(reachable.includes(queue.key), `${role} cannot reach ${queue.key}`)
  }
  for (const queue of QUEUES) assert.equal(MODULES.filter((module) => module.queues.includes(queue.key)).length, 1)
})

test('queue deep links highlight their owning module', () => {
  assert.equal(moduleForPath('/queues/compliance')?.key, 'drivers')
  assert.equal(moduleForPath('/store-room')?.key, 'store-room')
  assert.equal(moduleForPath('/queues/nope'), undefined)
})

test('financial gaps are only listed for administrators', () => {
  for (const role of ROLES) {
    const listed = dashboardGaps(role).some((gap) => gap.area === 'Financial overview')
    assert.equal(listed, role === 'administrator')
  }
})

test('dispatch monitoring stops being a gap only where local records supply it', () => {
  const listed = (role: Team9Role, records: boolean) => dashboardGaps(role, records).some((gap) => gap.area === 'Dispatch monitoring')
  for (const role of ROLES) {
    assert.equal(listed(role, true), false)
    assert.equal(listed(role, false), role === 'administrator' || role === 'operational_dispatcher')
  }
})

test('table search, filter and paging', () => {
  const rows = [{ id: '1', cells: ['ABC 1234', 'Expired'] }, { id: '2', cells: ['XYZ 9876', 'Expiring'] }]
  assert.equal(filterColumnIndex(['Plate', 'State']), 1)
  assert.equal(filterColumnIndex(['Plate']), -1)
  assert.deepEqual(filterRows(rows, ' xyz ', 1, '').map((row) => row.id), ['2'])
  assert.deepEqual(filterRows(rows, '', 1, 'Expired').map((row) => row.id), ['1'])
  assert.deepEqual(filterRows(rows, 'xyz', 1, 'Expired'), [])
  const last = paginate([1, 2, 3], 9, 2)
  assert.deepEqual([last.page, last.pages, last.first, last.last, last.rows], [2, 2, 3, 3, [3]])
  assert.deepEqual([paginate([], 1).first, paginate([], 1).pages], [0, 1])
})
