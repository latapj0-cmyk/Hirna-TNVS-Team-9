import type { DocumentType, IntegrationStatus, TeamCode, TripStatus } from '../../types/database.ts'
import { addDays, manilaDate, manilaDayStartIso } from '../../utils/datetime.ts'

export const ACTIVE_TRIP_STATUSES: readonly TripStatus[] = ['assigned', 'driver_en_route', 'arrived', 'passenger_onboard', 'in_progress']
export const UNRESOLVED_INTEGRATION_STATUSES: readonly IntegrationStatus[] = ['queued', 'retrying', 'failed', 'dead_letter']
export const INTEGRATION_STATUSES: readonly IntegrationStatus[] = ['queued', 'processing', 'received', 'succeeded', 'retrying', 'failed', 'dead_letter']
export const PARTNER_TEAMS: readonly Exclude<TeamCode, 'team9'>[] = ['team5', 'team6', 'team10']
export const EXPIRY_WINDOW_DAYS = 30

/** Start and end of today in Manila, as UTC instants. */
export function todayRange() {
  const today = manilaDate(new Date())
  return { from: manilaDayStartIso(today), to: manilaDayStartIso(addDays(today, 1)) }
}

export const isLowStock = (item: { quantity_on_hand: number; reorder_threshold: number }): boolean =>
  item.quantity_on_hand <= item.reorder_threshold

export type ComplianceDocument = {
  ownerId: string
  ownerLabel: string
  documentType: DocumentType
  validUntil: string | null
}
export type ExpiringDocument = ComplianceDocument & { validUntil: string; expired: boolean }

/** Keeps only the newest expiry per owner and type, so renewed documents are not reported. */
export function expiringDocuments(documents: readonly ComplianceDocument[], today: string): ExpiringDocument[] {
  const newest = new Map<string, ComplianceDocument & { validUntil: string }>()
  for (const document of documents) {
    const { validUntil } = document
    if (!validUntil) continue
    const key = `${document.ownerId}:${document.documentType}`
    const known = newest.get(key)
    if (!known || known.validUntil < validUntil) newest.set(key, { ...document, validUntil })
  }
  const horizon = addDays(today, EXPIRY_WINDOW_DAYS)
  return [...newest.values()]
    .filter((document) => document.validUntil <= horizon)
    .map((document) => ({ ...document, expired: document.validUntil < today }))
    .sort((a, b) => a.validUntil.localeCompare(b.validUntil))
}

/** `revenue` is null where no fare is ever settled, so there is no figure to show. */
export type TrendPoint = { date: string; rides: number; revenue: number | null }

export type TrendTrip = {
  status: TripStatus
  settlement_id: string | null
  completed_at: string | null
  final_gross_fare: number | null
}

/**
 * One point per Manila calendar day in [from, to], Rides are completed trips; revenue counts only the settled ones.
 * Sums in centavos to avoid float drift.
 */
export function buildTrend(
  trips: readonly TrendTrip[],
  from: string,
  to: string,
): TrendPoint[] {
  const days = new Map<string, { rides: number; centavos: number }>()
  for (let date = from; date <= to; date = addDays(date, 1)) days.set(date, { rides: 0, centavos: 0 })
  for (const trip of trips) {
    if (trip.status !== 'completed' || !trip.completed_at) continue
    const day = days.get(manilaDate(trip.completed_at))
    if (!day) continue
    day.rides += 1
    if (trip.settlement_id) day.centavos += Math.round((trip.final_gross_fare ?? 0) * 100)
  }
  return [...days].map(([date, day]) => ({ date, rides: day.rides, revenue: day.centavos / 100 }))
}

export const STOCK_LOOKBACK_DAYS = 90
export const STOCK_WARNING_DAYS = 14
export const MIN_ISSUE_RECORDS = 2

export type StockItem = { id: string; sku: string; name: string; unit: string; quantity_on_hand: number; reorder_threshold: number }
export type StockIssue = { inventory_item_id: string; quantity_delta: number }

export type StockRisk = {
  item: StockItem
  level: 'at_threshold' | 'at_risk' | 'ok' | 'insufficient_data'
  issueRecords: number
  issuedQuantity: number
  daysToThreshold: number | null
}

const RISK_ORDER: Record<StockRisk['level'], number> = { at_threshold: 0, at_risk: 1, insufficient_data: 2, ok: 3 }

/** Rule: average daily issue over the lookback window, projected down to the reorder threshold. */
export function stockRisks(items: readonly StockItem[], issues: readonly StockIssue[]): StockRisk[] {
  return items
    .map((item): StockRisk => {
      const own = issues.filter((issue) => issue.inventory_item_id === item.id && issue.quantity_delta < 0)
      const issuedQuantity = own.reduce((sum, issue) => sum - issue.quantity_delta, 0)
      const base = { item, issueRecords: own.length, issuedQuantity }
      if (isLowStock(item)) return { ...base, level: 'at_threshold', daysToThreshold: 0 }
      if (own.length < MIN_ISSUE_RECORDS) return { ...base, level: 'insufficient_data', daysToThreshold: null }
      const daily = issuedQuantity / STOCK_LOOKBACK_DAYS
      const days = Math.ceil((item.quantity_on_hand - item.reorder_threshold) / daily)
      return { ...base, level: days <= STOCK_WARNING_DAYS ? 'at_risk' : 'ok', daysToThreshold: days }
    })
    .sort((a, b) => RISK_ORDER[a.level] - RISK_ORDER[b.level] || (a.daysToThreshold ?? 0) - (b.daysToThreshold ?? 0))
}
