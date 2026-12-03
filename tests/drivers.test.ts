import assert from 'node:assert/strict'
import { test } from 'node:test'
import { filterRows } from '../src/components/ui/tableLogic.ts'
import { driverChecks, ELIGIBILITY_LABELS } from '../src/features/drivers/rules.ts'
import { worstOutcome, type DocumentRecord } from '../src/lib/compliance.ts'
import { can } from '../src/lib/permissions/permissions.ts'
import type { DocumentType } from '../src/types/database.ts'
import { driverInput, refuses, setup, TODAY } from './support/records.ts'

const doc = (document_type: DocumentType, valid_until: string | null = '2027-12-31', is_verified = true): DocumentRecord =>
  ({ document_type, document_number: 'X', issued_at: null, valid_until, is_verified })
const COMPLETE = [doc('ltfrb_driver_accreditation'), doc('nbi_clearance'), doc('drug_test')]
const eligibility = (change: Partial<Parameters<typeof driverChecks>[0]> = {}) =>
  worstOutcome(driverChecks({ status: 'qualified', license_valid_until: '2027-12-31', documents: COMPLETE, ...change }, TODAY))
const replace = (type: DocumentType, next?: DocumentRecord) => [...COMPLETE.filter((d) => d.document_type !== type), ...(next ? [next] : [])]

test('a driver is eligible only with status, license and all three required documents', () => {
  assert.equal(eligibility(), 'met')
  // Police clearance is not required by the database rule.
  assert.ok(!COMPLETE.some((d) => d.document_type === 'police_clearance'))
  // Valid on the expiry date itself; LTFRB accreditation may have no expiry.
  assert.equal(eligibility({ license_valid_until: TODAY }), 'met')
  assert.equal(eligibility({ documents: replace('ltfrb_driver_accreditation', doc('ltfrb_driver_accreditation', null)) }), 'met')
})

test('missing information is never treated as compliant', () => {
  assert.equal(eligibility({ license_valid_until: null }), 'insufficient_information')
  assert.equal(eligibility({ documents: replace('drug_test') }), 'insufficient_information')
  assert.equal(eligibility({ documents: replace('nbi_clearance', doc('nbi_clearance', null)) }), 'insufficient_information')
})

test('expired, barred and unverified results are distinguished', () => {
  assert.equal(eligibility({ license_valid_until: '2026-12-02' }), 'not_met')
  assert.equal(eligibility({ documents: replace('drug_test', doc('drug_test', '2026-12-02')) }), 'not_met')
  for (const status of ['suspended', 'inactive', 'disqualified'] as const) assert.equal(eligibility({ status }), 'not_met')
  assert.equal(eligibility({ status: 'pending' }), 'pending_verification')
  assert.equal(eligibility({ documents: replace('nbi_clearance', doc('nbi_clearance', '2027-01-01', false)) }), 'pending_verification')
  // The worst result wins.
  assert.equal(eligibility({ status: 'pending', documents: replace('drug_test') }), 'insufficient_information')
  assert.equal(ELIGIBILITY_LABELS.not_met, 'Not eligible')
})

test('the seed covers every eligibility result', async () => {
  const { drivers } = setup()
  const list = await drivers.list()
  assert.equal(list.length, 30)
  assert.deepEqual(new Set(list.map((d) => d.eligibility)), new Set(['met', 'pending_verification', 'insufficient_information', 'not_met']))
})

test('create, update and delete a driver, with validation', async () => {
  const { drivers, open } = setup()
  const id = await drivers.create(driverInput({ driver_code: ' demo-new ', first_name: ' New ' }))
  let saved = await open().drivers.get(id)
  assert.equal(saved?.driver_code, 'DEMO-NEW')
  assert.equal(saved?.first_name, 'New')
  assert.equal(saved?.eligibility, 'insufficient_information')

  await drivers.update(id, driverInput({ status: 'qualified', license_valid_until: '2027-06-30', documents: COMPLETE }))
  saved = await open().drivers.get(id)
  assert.equal(saved?.eligibility, 'met')

  await assert.rejects(drivers.create(driverInput({ driver_code: 'demo-d001' })), refuses('invalid', 'driver_code'))
  await assert.rejects(drivers.update(id, driverInput({ driver_code: 'DEMO-D001' })), refuses('invalid', 'driver_code'))
  await assert.rejects(drivers.create(driverInput({ driver_code: '', first_name: ' ', last_name: '', email: 'nope' })), (error: unknown) =>
    ['driver_code', 'first_name', 'last_name', 'email'].every((field) => refuses('invalid', field)(error)))
  await assert.rejects(
    drivers.update(id, driverInput({ documents: [{ ...doc('drug_test', '2026-01-01'), issued_at: '2026-02-01' }] })),
    refuses('invalid', 'documents.drug_test'),
  )

  await drivers.remove(id)
  assert.equal(await open().drivers.get(id), null)
  await assert.rejects(drivers.remove(id), refuses('not_found'))
})

test('a driver on an open trip cannot be deleted', async () => {
  const { drivers } = setup()
  assert.equal((await drivers.get('demo-driver-3'))?.onActiveTrip, true)
  await assert.rejects(drivers.remove('demo-driver-3'), refuses('blocked'))
  assert.ok(await drivers.get('demo-driver-3'))
})

test('search and the two filters narrow the directory rows', async () => {
  const { drivers } = setup()
  const rows = (await drivers.list()).map((d) => ({ id: d.id, cells: [d.driver_code, `${d.first_name} ${d.last_name}`, d.status, ELIGIBILITY_LABELS[d.eligibility]] }))
  assert.deepEqual(filterRows(rows, 'demo-d010', -1, '').map((r) => r.id), ['demo-driver-10'])
  assert.deepEqual(filterRows(filterRows(rows, '', 2, 'suspended'), '', 3, 'Not eligible').map((r) => r.id), ['demo-driver-10'])
})

test('administrator receives full records; other readers receive a reduced view', async () => {
  const { drivers, session } = setup()
  assert.ok((await drivers.get('demo-driver-1'))?.full?.lto_license_number)
  for (const role of ['operational_dispatcher', 'fleet_auditor'] as const) {
    session.role = role
    const view = await drivers.get('demo-driver-1')
    assert.equal(view?.full, null)
    const text = JSON.stringify([view, await drivers.list()])
    for (const secret of ['DEMO-LIC-001', 'DEMO-NBI-001', 'document_number', 'email', 'notes']) assert.ok(!text.includes(secret), `${role} received ${secret}`)
    assert.equal(view?.eligibility, 'not_met')
  }
})

test('only the administrator can change drivers, however the repository is called', async () => {
  const { drivers, session, values } = setup()
  await drivers.list()
  const before = [...values.values()]
  for (const role of ['operational_dispatcher', 'fleet_auditor', 'store_keeper', null] as const) {
    session.role = role
    assert.equal(can(role, 'drivers.manage'), false)
    await assert.rejects(drivers.create(driverInput()), refuses('forbidden'))
    await assert.rejects(drivers.update('demo-driver-1', driverInput()), refuses('forbidden'))
    await assert.rejects(drivers.remove('demo-driver-1'), refuses('forbidden'))
  }
  session.role = 'store_keeper'
  await assert.rejects(drivers.list(), refuses('forbidden'))
  assert.deepEqual([...values.values()], before)
  assert.ok(can('administrator', 'drivers.manage'))
})
