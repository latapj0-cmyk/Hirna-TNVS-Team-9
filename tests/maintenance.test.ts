import assert from 'node:assert/strict'
import { test } from 'node:test'
import { maintenanceMilestones, verifiedPreventive, type MaintenanceVehicle, type PreventiveRecord } from '../src/features/dashboard/maintenance.ts'

const vehicle = (id: string, over: Partial<MaintenanceVehicle> = {}): MaintenanceVehicle => ({
  id, vehicle_code: id, plate_number: id, current_odometer_km: 12_000,
  service_interval_km: 5_000, last_service_odometer_km: null, last_service_at: null, service_config_verified_at: '2026-01-01T00:00:00Z', ...over,
})
const record = (vehicle_id: string, performed_at: string, odometer_km: number, next_service_due_km: number | null = null): PreventiveRecord =>
  ({ vehicle_id, performed_at, odometer_km, next_service_due_km })

const only = (v: MaintenanceVehicle, records: PreventiveRecord[] = []) => {
  const [result] = maintenanceMilestones([v], records)
  return result.status === 'insufficient_data'
    ? [result.status, result.reason]
    : [result.status, result.nextDueKm, result.remainingKm, result.basis]
}

test('uses the newest preventive record plus the configured interval', () => {
  const records = [record('a', '2026-01-01', 2_000), record('a', '2026-06-01', 9_000)]
  assert.deepEqual(only(vehicle('a'), records), ['upcoming', 14_000, 2_000, 'interval'])
})

test('a recorded due reading takes precedence, and reaching it is overdue', () => {
  assert.deepEqual(only(vehicle('a'), [record('a', '2026-06-01', 9_000, 12_000)]), ['overdue', 12_000, 0, 'recorded_due'])
  assert.deepEqual(only(vehicle('a'), [record('a', '2026-06-01', 9_000, 11_500.5)]), ['overdue', 11_500.5, -499.5, 'recorded_due'])
})

test('vehicle last-service values apply without records or when dated later', () => {
  const baseline = { last_service_odometer_km: 10_000, last_service_at: '2026-08-01T00:00:00Z' }
  assert.deepEqual(only(vehicle('a', baseline)), ['upcoming', 15_000, 3_000, 'interval'])
  assert.deepEqual(only(vehicle('a', baseline), [record('a', '2026-06-01', 6_000)]), ['upcoming', 15_000, 3_000, 'interval'])
  assert.deepEqual(only(vehicle('a', baseline), [record('a', '2026-09-01', 11_000)]), ['upcoming', 16_000, 4_000, 'interval'])
})

test('reports insufficient data instead of inventing an interval', () => {
  assert.deepEqual(only(vehicle('a')), ['insufficient_data', 'No verified preventive service on record'])
  assert.deepEqual(only(vehicle('a', { service_interval_km: null }), [record('a', '2026-06-01', 9_000)]),
    ['insufficient_data', 'No verified service interval configured'])
  assert.deepEqual(only(vehicle('a'), [record('a', '2026-06-01', 13_000)]),
    ['insufficient_data', 'Current odometer is below the last service reading'])
  assert.deepEqual(only(vehicle('a'), [record('other', '2026-06-01', 9_000)]),
    ['insufficient_data', 'No verified preventive service on record'])
})

test('unverified vehicle values and records cannot produce a milestone', () => {
  const unverified = { service_config_verified_at: null, last_service_odometer_km: 10_000, last_service_at: '2026-08-01T00:00:00Z' }
  assert.deepEqual(only(vehicle('a', unverified)), ['insufficient_data', 'No verified preventive service on record'])
  assert.deepEqual(only(vehicle('a', unverified), [record('a', '2026-06-01', 9_000)]),
    ['insufficient_data', 'No verified service interval configured'])
  const rows = [
    { id: 'legacy' },
    { id: 'unverified', is_verified: false, service_category: 'preventive' },
    { id: 'repair', is_verified: true, service_category: 'repair' },
    { id: 'ok', is_verified: true, service_category: 'preventive' },
  ]
  assert.deepEqual(verifiedPreventive(rows).map((row) => row.id), ['ok'])
})

test('sorts overdue, then nearest upcoming, then insufficient', () => {
  const result = maintenanceMilestones(
    [vehicle('none'), vehicle('far'), vehicle('near'), vehicle('late')],
    [record('far', '2026-06-01', 11_000), record('near', '2026-06-01', 8_000), record('late', '2026-06-01', 1_000)],
  )
  assert.deepEqual(result.map((m) => m.vehicle.id), ['late', 'near', 'far', 'none'])
})

test('a vehicle with unknown service history stays unknown', () => {
  const unknown = { service_interval_km: null, last_service_odometer_km: null, last_service_at: null }
  for (const verifiedAt of [null, '2026-01-01T00:00:00Z']) {
    assert.deepEqual(only(vehicle('a', { ...unknown, service_config_verified_at: verifiedAt })),
      ['insufficient_data', 'No verified preventive service on record'])
  }
})
