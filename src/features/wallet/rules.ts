// Wallet rules: share rates, money in centavos, the fare split, top-up input and ledger consistency. Settling is in
// mock/settlement.ts and recording a top-up in mock/topUps.ts.
import type { ServiceType } from '../../types/database.ts'
import { formatPhp } from '../../utils/format.ts'
import type { DriverWallet, FareSplitRule, SettlementState, WalletKind, WalletTopUp, WalletTransaction } from './types.ts'

export const SERVICE_TYPES: readonly ServiceType[] = ['city_ride', 'airport_transfer', 'intercity', 'parcel_delivery', 'metered_taxi']

/** Driver share in basis points: 8500 is 85%. The starting policy; the administrator can change it. */
export const DEFAULT_SHARE_BPS: Record<ServiceType, number> = {
  city_ride: 8500, airport_transfer: 8500, intercity: 8500, parcel_delivery: 8500, metered_taxi: 9500,
}

export const WALLET_KINDS: readonly WalletKind[] = ['earned_payout', 'prepaid_load']
export const WALLET_KIND_LABELS: Record<WalletKind, string> = { earned_payout: 'Earned Payout Balance', prepaid_load: 'Prepaid Load Balance' }

export const isWhole = (value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
export const isShareBps = (value: unknown): value is number => isWhole(value, 1, 10_000)

export const formatCentavos = (centavos: number): string => formatPhp(centavos / 100)
export const formatShare = (bps: number): string => `${bps / 100}%`

/** Reads a typed percentage without going through a fraction. Null unless above 0, at most 100 and at most two decimals. */
export function parseShare(value: string): number | null {
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(value.trim())
  if (!match) return null
  const bps = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  return isShareBps(bps) ? bps : null
}

/** ₱9,999,999,999.99, the most that `numeric(12,2)` holds. Far above it, two amounts a centavo apart are the same number. */
const MAX_FARE_CENTAVOS = 999_999_999_999

/** A booking fare in whole centavos. Null unless it is in PHP, above zero, within the limit and has at most two decimals. */
export function fareCentavos(fare: unknown, currency: unknown): number | null {
  if (currency !== 'PHP' || typeof fare !== 'number') return null
  const centavos = Math.round(fare * 100)
  return isWhole(centavos, 1, MAX_FARE_CENTAVOS) && centavos / 100 === fare ? centavos : null
}

/**
 * The driver's share, rounded to the nearest centavo with halves up as in the SQL, and the rest as platform fee.
 * The fare is split at 10,000 so that no step leaves the range of exact integers.
 */
export function splitFare(grossCentavos: number, driverShareBps: number): { share: number; fee: number } {
  const share = Math.floor(grossCentavos / 10_000) * driverShareBps + Math.floor(((grossCentavos % 10_000) * driverShareBps + 5_000) / 10_000)
  return { share, fee: grossCentavos - share }
}

export const TOP_UP_MIN_CENTAVOS = 100
/** Per top-up. There is no limit per day or in total. */
export const TOP_UP_MAX_CENTAVOS = 5_000_000

/** Reads typed pesos digit by digit, without a fraction. Null unless it is a plain amount with at most two decimals. */
export function parsePesos(value: string): number | null {
  const match = /^(\d+|[1-9]\d{0,2}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(value.trim())
  return match && Number(match[1].replaceAll(',', '')) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
}

/** Single spaces, none around it; blank becomes null. */
export const cleanReference = (value: string | null): string | null => value?.trim().replace(/\s+/g, ' ') || null
/** Two references with the same key are the same reference. */
export const referenceKey = (reference: string): string => reference.trim().replace(/\s+/g, ' ').toLowerCase()

/** What is wrong with a top-up, by field. Used by the form, when one is recorded, and to check saved ones. */
export function topUpProblems(
  { driver_id, amount_centavos, external_reference, reason }: { [Key in 'driver_id' | 'amount_centavos' | 'external_reference' | 'reason']: WalletTopUp[Key] | null },
): Partial<Record<'driver_id' | 'amount' | 'external_reference' | 'reason', string>> {
  const tooMuch = typeof amount_centavos === 'number' && amount_centavos > TOP_UP_MAX_CENTAVOS
  const amount = tooMuch ? `The largest top-up is ${formatCentavos(TOP_UP_MAX_CENTAVOS)}.`
    : !isWhole(amount_centavos, Number.MIN_SAFE_INTEGER) ? 'Enter an amount in pesos with at most two decimals.'
    : amount_centavos < TOP_UP_MIN_CENTAVOS ? `The smallest top-up is ${formatCentavos(TOP_UP_MIN_CENTAVOS)}.` : null
  return {
    ...(typeof driver_id === 'string' && driver_id !== '' ? {} : { driver_id: 'Choose a driver.' }),
    ...(amount === null ? {} : { amount }),
    ...(external_reference === null || typeof external_reference === 'string' ? {} : { external_reference: 'The reference is not text.' }),
    ...(typeof reason === 'string' && reason.trim() !== '' ? {} : { reason: 'Enter a reason.' }),
  }
}

/** What each ledger type does. An opening balance exists for both balances. */
export const LEDGER_TYPES: Record<WalletTransaction['transaction_type'], { label: string; direction: 'credit' | 'debit'; kinds: readonly WalletKind[] }> = {
  opening_balance: { label: 'Fictional opening balance', direction: 'credit', kinds: WALLET_KINDS },
  top_up: { label: 'Simulated top-up', direction: 'credit', kinds: ['prepaid_load'] },
  trip_credit: { label: 'Simulated digital trip: driver share', direction: 'credit', kinds: ['earned_payout'] },
  cash_commission_debit: { label: 'Simulated cash trip: platform commission', direction: 'debit', kinds: ['prepaid_load'] },
}
export const formatEntry = ({ direction, amount_centavos }: Pick<WalletTransaction, 'direction' | 'amount_centavos'>): string =>
  `${direction === 'credit' ? '+' : '−'}${formatCentavos(amount_centavos)}`

export const SETTLEMENT_STATES: Record<SettlementState, { label: string; tone: 'good' | 'warn' | 'bad' | 'neutral'; detail: string }> = {
  not_completed: { label: 'Not completed', tone: 'neutral', detail: 'The ride has not been completed.' },
  not_settleable: { label: 'Cannot be settled', tone: 'neutral', detail: 'The trip has no linked booking or no share rate saved at assignment. Neither is filled in later, so it can never be settled.' },
  awaiting_fare: { label: 'Awaiting verified fare', tone: 'warn', detail: 'There is no final fare. Metered Taxi needs a meter reading verified by a second person, which is not built.' },
  awaiting_payment: { label: 'Awaiting payment event', tone: 'warn', detail: 'No payment event is recorded for this trip.' },
  insufficient_prepaid_load: { label: 'Insufficient prepaid load', tone: 'bad', detail: "The payment event is recorded, but the driver's prepaid load does not cover the platform fee. Nothing was posted." },
  ready_to_settle: { label: 'Ready to settle', tone: 'warn', detail: 'The payment event is recorded and nothing blocks settlement. Nothing has been posted yet.' },
  settled: { label: 'Settled (simulated)', tone: 'good', detail: 'The simulated settlement is posted and final.' },
}

/** The rate a new assignment gets. Exactly one rule per service type is active. */
export const currentShareRule = (rules: readonly FareSplitRule[], service: ServiceType): FareSplitRule | undefined =>
  rules.find((rule) => rule.service_type === service && rule.is_active)

export const balanceOf = (wallet: DriverWallet, kind: WalletKind): number =>
  kind === 'earned_payout' ? wallet.earned_payout_centavos : wallet.prepaid_load_centavos

/** Wallet history or money that must be kept. An untouched, empty wallet is neither. */
export function hasFinancialRecords(driverId: string, wallets: readonly DriverWallet[], ledger: readonly WalletTransaction[]): boolean {
  return ledger.some((entry) => entry.driver_id === driverId)
    || wallets.some((wallet) => wallet.driver_id === driverId && WALLET_KINDS.some((kind) => balanceOf(wallet, kind) !== 0))
}

/** Every balance is the sum of its ledger entries, and each entry records the balance it led to. */
export function ledgerAgrees(wallets: readonly DriverWallet[], ledger: readonly WalletTransaction[]): boolean {
  const totals = new Map<string, number>()
  for (const entry of ledger) {
    const key = `${entry.wallet_kind} ${entry.driver_id}`
    const total = (totals.get(key) ?? 0) + (entry.direction === 'credit' ? entry.amount_centavos : -entry.amount_centavos)
    if (total < 0 || entry.balance_after_centavos !== total) return false
    totals.set(key, total)
  }
  return wallets.every((wallet) => WALLET_KINDS.every((kind) => balanceOf(wallet, kind) === (totals.get(`${kind} ${wallet.driver_id}`) ?? 0)))
}
