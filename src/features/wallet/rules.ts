// Wallet rules: share rates, money in centavos and ledger consistency. Nothing here settles a trip.
import type { ServiceType } from '../../types/database.ts'
import { formatPhp } from '../../utils/format.ts'
import type { DriverWallet, FareSplitRule, WalletKind, WalletTransaction } from './types.ts'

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
