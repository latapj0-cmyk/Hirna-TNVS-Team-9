import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildTrend, expiringDocuments, isLowStock, stockRisks, type StockItem } from '../src/features/dashboard/logic.ts'
import { addDays, manilaDate, manilaDayStartIso } from '../src/utils/datetime.ts'
import { formatPhp, humanize } from '../src/utils/format.ts'

test('Manila day boundaries differ from UTC', () => {
  assert.equal(manilaDate('2026-03-01T16:30:00Z'), '2026-03-02')
  assert.equal(manilaDayStartIso('2026-03-02'), '2026-03-01T16:00:00.000Z')
  assert.equal(addDays('2026-02-28', 1), '2026-03-01')
})

test('trend groups by Manila date, fills gaps and sums money exactly', () => {
  const settled = { status: 'completed', settlement_id: 's' } as const
  const trend = buildTrend([
    { ...settled, completed_at: '2026-03-01T16:30:00Z', final_gross_fare: 0.1 },
    { ...settled, completed_at: '2026-03-02T01:00:00Z', final_gross_fare: 0.2 },
    { ...settled, completed_at: null, final_gross_fare: 99 },
    // An unsettled trip is a ride without revenue; a cancelled trip is neither.
    { ...settled, settlement_id: null, completed_at: '2026-03-02T02:00:00Z', final_gross_fare: 99 },
    { ...settled, status: 'cancelled', completed_at: '2026-03-02T03:00:00Z', final_gross_fare: 99 },
  ], '2026-03-01', '2026-03-03')
  assert.deepEqual(trend.map((p) => [p.date, p.rides, p.revenue]), [
    ['2026-03-01', 0, 0], ['2026-03-02', 3, 0.3], ['2026-03-03', 0, 0],
  ])
})

test('expiry uses the newest document per owner and type', () => {
  const doc = { ownerId: 'a', ownerLabel: 'A', documentType: 'mvir' } as const
  assert.deepEqual(expiringDocuments([{ ...doc, validUntil: '2026-01-01' }, { ...doc, validUntil: '2027-01-01' }], '2026-03-01'), [])
  const result = expiringDocuments([
    { ...doc, validUntil: '2026-03-31' },
    { ...doc, ownerId: 'b', validUntil: '2026-02-28' },
    { ...doc, ownerId: 'c', validUntil: '2026-04-01' },
    { ...doc, ownerId: 'd', validUntil: null },
  ], '2026-03-01')
  assert.deepEqual(result.map((d) => [d.ownerId, d.expired]), [['b', true], ['a', false]])
})

test('stock rules: threshold, projection and insufficient data', () => {
  const item = (id: string, quantity_on_hand: number): StockItem =>
    ({ id, sku: id, name: id, unit: 'piece', quantity_on_hand, reorder_threshold: 5 })
  const issues = [
    { inventory_item_id: 'risk', quantity_delta: -45 },
    { inventory_item_id: 'risk', quantity_delta: -45 },
    { inventory_item_id: 'sparse', quantity_delta: -1 },
  ]
  const levels = Object.fromEntries(
    stockRisks([item('low', 5), item('risk', 10), item('sparse', 20)], issues).map((r) => [r.item.id, [r.level, r.daysToThreshold]]),
  )
  assert.deepEqual(levels, { low: ['at_threshold', 0], risk: ['at_risk', 5], sparse: ['insufficient_data', null] })
  assert.ok(isLowStock(item('x', 5)))
  assert.equal(isLowStock(item('x', 6)), false)
})

test('display formatting', () => {
  assert.equal(formatPhp(1250), '₱1,250.00')
  assert.equal(humanize('dead_letter'), 'Dead letter')
})
