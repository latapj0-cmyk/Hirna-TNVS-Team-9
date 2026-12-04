// Wallet rules: share rates, money in centavos, the fare split, the input of top-ups, corrections and reversals, their
// limits, and ledger consistency. Settling is in mock/settlement.ts, and recording in mock/topUps.ts,
// mock/corrections.ts and mock/reversals.ts.
import type { ServiceType } from '../../types/database.ts'
import { formatPhp } from '../../utils/format.ts'
import type {
  DriverWallet, FareSplitRule, SettlementReversal, SettlementState, TripSettlement, WalletCorrection, WalletKind, WalletTopUp, WalletTransaction,
} from './types.ts'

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

/** An amount as `parsePesos` reads it. */
export const typedPesos = (centavos: number): string => `${Math.floor(centavos / 100)}.${String(centavos % 100).padStart(2, '0')}`

/** Single spaces, none around it; blank becomes null. */
export const cleanReference = (value: string | null): string | null => value?.trim().replace(/\s+/g, ' ') || null
/** Two references with the same key are the same reference. */
export const referenceKey = (reference: string): string => reference.trim().replace(/\s+/g, ' ').toLowerCase()
/** True if one of these corrections and reversals of a driver has the reference. One issue is put right once. */
export const isIssueUsed = (reference: string, used: readonly { issue_reference: string }[]): boolean =>
  used.some((other) => referenceKey(other.issue_reference) === referenceKey(reference))
export const ISSUE_USED = 'A correction or reversal of this driver already has this issue reference. One issue is put right once.'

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

/** What is wrong with a correction, by field. Used by the form, when one is recorded, and to check saved ones. The limits are separate. */
export function correctionProblems(
  { direction, amount_centavos, issue_reference, reason }: { [Key in 'direction' | 'amount_centavos' | 'issue_reference' | 'reason']: WalletCorrection[Key] | null },
): Partial<Record<'direction' | 'amount' | 'issue_reference' | 'reason', string>> {
  return {
    ...(direction === 'credit' || direction === 'debit' ? {} : { direction: 'Choose whether load is added or taken away.' }),
    ...(isWhole(amount_centavos, 1) ? {} : { amount: 'Enter an amount in pesos above zero, with at most two decimals.' }),
    ...(typeof issue_reference === 'string' && issue_reference.trim() !== '' ? {} : { issue_reference: 'Enter a reference for the issue.' }),
    ...(typeof reason === 'string' && reason.trim() !== '' ? {} : { reason: 'Enter a reason.' }),
  }
}

/** What all corrections of a top-up come to: below zero if more was taken away than added. */
export const netCorrection = (corrections: readonly Pick<WalletCorrection, 'direction' | 'amount_centavos'>[]): number =>
  corrections.reduce((net, { direction, amount_centavos }) => net + (direction === 'credit' ? amount_centavos : -amount_centavos), 0)

/**
 * The most one further correction may add or take away. Together, the corrections of a top-up never exceed its original
 * amount in either direction, and never raise it above the most a top-up can be.
 */
export const correctionLimits = (originalCentavos: number, netCentavos: number): Record<WalletCorrection['direction'], number> => ({
  credit: Math.min(originalCentavos, TOP_UP_MAX_CENTAVOS - originalCentavos) - netCentavos,
  debit: originalCentavos + netCentavos,
})

/** Why a correction of this size cannot be recorded, or null. It is refused in full and never made smaller to fit. */
export function correctionRefusal(
  originalCentavos: number, netCentavos: number, loadCentavos: number, { direction, amount_centavos }: Pick<WalletCorrection, 'direction' | 'amount_centavos'>,
): string | null {
  const limit = correctionLimits(originalCentavos, netCentavos)[direction]
  if (amount_centavos > limit) {
    return limit === 0 ? `Nothing more can be ${direction === 'credit' ? 'added to' : 'taken from'} this top-up.`
      : `At most ${formatCentavos(limit)} more can be ${direction === 'credit' ? 'added to' : 'taken from'} this top-up.`
  }
  return direction === 'debit' && amount_centavos > loadCentavos
    ? `The prepaid load is ${formatCentavos(loadCentavos)}. A correction cannot take more than that.` : null
}

/** What is wrong with a reversal, by field. Used by the form, when one is recorded, and to check saved ones. The limit is separate. */
export function reversalProblems(
  { gross_reversed_centavos, issue_reference, reason }: { [Key in 'gross_reversed_centavos' | 'issue_reference' | 'reason']: SettlementReversal[Key] | null },
): Partial<Record<'amount' | 'issue_reference' | 'reason', string>> {
  return {
    ...(isWhole(gross_reversed_centavos, 1) ? {} : { amount: 'Enter an amount in pesos above zero, with at most two decimals.' }),
    ...(typeof issue_reference === 'string' && issue_reference.trim() !== '' ? {} : { issue_reference: 'Enter a reference for the issue.' }),
    ...(typeof reason === 'string' && reason.trim() !== '' ? {} : { reason: 'Enter a reason.' }),
  }
}

/** What all given reversals of a settlement come to. */
export const reversedSoFar = (reversals: readonly Pick<SettlementReversal, 'gross_reversed_centavos' | 'driver_share_centavos' | 'platform_fee_centavos'>[]) =>
  reversals.reduce((sum, reversal) => ({
    gross: sum.gross + reversal.gross_reversed_centavos, share: sum.share + reversal.driver_share_centavos, fee: sum.fee + reversal.platform_fee_centavos,
  }), { gross: 0, share: 0, fee: 0 })

/** Why this much cannot be reversed, or null. It is refused in full and never made smaller to fit. */
export function reversalRefusal(grossCentavos: number, reversedCentavos: number, amountCentavos: number): string | null {
  const left = grossCentavos - reversedCentavos
  if (amountCentavos <= left) return null
  return left === 0 ? 'This settlement is fully reversed. Nothing more can be reversed.' : `At most ${formatCentavos(left)} more of this settlement can be reversed.`
}

/**
 * The driver's share of everything reversed so far, out of the amounts the settlement posted, to the nearest centavo with
 * halves up. It is 0 for nothing and the whole share for the whole fare, and each further centavo adds 0 or 1 to it.
 * The products are far above the exact range of numbers, so only the result is one.
 */
export function reversedShare(grossCentavos: number, shareCentavos: number, reversedCentavos: number): number {
  if (!isWhole(grossCentavos, 1) || !isWhole(shareCentavos, 0, grossCentavos) || !isWhole(reversedCentavos, 0, grossCentavos)) {
    throw new RangeError('A reversal needs whole centavos within the settlement.')
  }
  const [gross, share, reversed] = [BigInt(grossCentavos), BigInt(shareCentavos), BigInt(reversedCentavos)]
  return Number((2n * reversed * share + gross) / (2n * gross))
}

/**
 * What one reversal comes to after `reversedCentavos` were reversed before it. The share is the difference between two
 * running totals and is never rounded by itself, so that nothing is lost or gained over several reversals. The platform
 * fee is the rest. A digital trip had credited the share, which is debited; a cash trip had debited the fee, which is restored.
 */
export function splitReversal(
  { gross_fare_centavos: gross, driver_net_share_centavos, payment_method }: Pick<TripSettlement, 'gross_fare_centavos' | 'driver_net_share_centavos' | 'payment_method'>,
  reversedCentavos: number, amountCentavos: number,
) {
  const share = reversedShare(gross, driver_net_share_centavos, reversedCentavos + amountCentavos) - reversedShare(gross, driver_net_share_centavos, reversedCentavos)
  const fee = amountCentavos - share
  return payment_method === 'cash'
    ? { share, fee, transaction_type: 'commission_restoration_credit', wallet_kind: 'prepaid_load', direction: 'credit', change_centavos: fee } as const
    : { share, fee, transaction_type: 'settlement_reversal_debit', wallet_kind: 'earned_payout', direction: 'debit', change_centavos: share } as const
}

/**
 * What each ledger type does, and which kind of record owns its entries. An opening balance exists for both balances.
 * Every entry has exactly one owner, whose check compares it. Only a type with `mayOverdraw` can take a balance below zero.
 */
export const LEDGER_TYPES: Record<WalletTransaction['transaction_type'], {
  label: string; direction: 'credit' | 'debit'; kinds: readonly WalletKind[]; owner: 'opening' | 'top_up' | 'correction' | 'settlement' | 'reversal'; mayOverdraw?: true
}> = {
  opening_balance: { label: 'Fictional opening balance', direction: 'credit', kinds: WALLET_KINDS, owner: 'opening' },
  top_up: { label: 'Simulated top-up', direction: 'credit', kinds: ['prepaid_load'], owner: 'top_up' },
  correction_credit: { label: 'Simulated top-up correction: load added', direction: 'credit', kinds: ['prepaid_load'], owner: 'correction' },
  correction_debit: { label: 'Simulated top-up correction: load taken away', direction: 'debit', kinds: ['prepaid_load'], owner: 'correction' },
  trip_credit: { label: 'Simulated digital trip: driver share', direction: 'credit', kinds: ['earned_payout'], owner: 'settlement' },
  cash_commission_debit: { label: 'Simulated cash trip: platform commission', direction: 'debit', kinds: ['prepaid_load'], owner: 'settlement' },
  settlement_reversal_debit: { label: 'Simulated reversal, digital trip: driver share taken back', direction: 'debit', kinds: ['earned_payout'], owner: 'reversal', mayOverdraw: true },
  commission_restoration_credit: { label: 'Simulated reversal, cash trip: platform commission restored', direction: 'credit', kinds: ['prepaid_load'], owner: 'reversal' },
}
export const CORRECTION_ENTRY = { credit: 'correction_credit', debit: 'correction_debit' } as const
export const formatEntry = ({ direction, amount_centavos }: Pick<WalletTransaction, 'direction' | 'amount_centavos'>): string =>
  `${direction === 'credit' ? '+' : '−'}${formatCentavos(amount_centavos)}`
/** A sum of entries, with its sign. */
export const formatNet = (centavos: number): string =>
  centavos === 0 ? formatCentavos(0) : formatEntry({ direction: centavos > 0 ? 'credit' : 'debit', amount_centavos: Math.abs(centavos) })

export const SETTLEMENT_STATES: Record<SettlementState, { label: string; tone: 'good' | 'warn' | 'bad' | 'neutral'; detail: string }> = {
  not_completed: { label: 'Not completed', tone: 'neutral', detail: 'The ride has not been completed.' },
  not_settleable: { label: 'Cannot be settled', tone: 'neutral', detail: 'The trip has no linked booking or no share rate saved at assignment. Neither is filled in later, so it can never be settled.' },
  awaiting_fare: { label: 'Awaiting verified fare', tone: 'warn', detail: 'There is no final fare. Metered Taxi needs a meter reading verified by a second person, which is not built.' },
  awaiting_payment: { label: 'Awaiting payment event', tone: 'warn', detail: 'No payment event is recorded for this trip.' },
  insufficient_prepaid_load: { label: 'Insufficient prepaid load', tone: 'bad', detail: "The payment event is recorded, but the driver's prepaid load does not cover the platform fee. Nothing was posted." },
  ready_to_settle: { label: 'Ready to settle', tone: 'warn', detail: 'The payment event is recorded and nothing blocks settlement. Nothing has been posted yet.' },
  settled: { label: 'Settled (simulated)', tone: 'good', detail: 'The simulated settlement is posted and is never changed. A reversal is recorded beside it.' },
}

/** How much of a settlement was reversed. Worked out from the reversals each time and never stored. */
export const reversalState = (grossCentavos: number, reversedCentavos: number): { tone: 'warn' | 'bad'; label: string } | null =>
  reversedCentavos === 0 ? null : reversedCentavos < grossCentavos ? { tone: 'warn', label: 'Partly reversed' } : { tone: 'bad', label: 'Fully reversed' }

/** The rate a new assignment gets. Exactly one rule per service type is active. */
export const currentShareRule = (rules: readonly FareSplitRule[], service: ServiceType): FareSplitRule | undefined =>
  rules.find((rule) => rule.service_type === service && rule.is_active)

export const balanceOf = (wallet: DriverWallet, kind: WalletKind): number =>
  kind === 'earned_payout' ? wallet.earned_payout_centavos : wallet.prepaid_load_centavos

/** A driver who owes money cannot be paid out. Payouts are not built; whatever records one has to ask this in the same transaction. */
export const isPayoutBlocked = (earnedPayoutCentavos: number): boolean => earnedPayoutCentavos < 0

/** Wallet history or money that must be kept. An untouched, empty wallet is neither. */
export function hasFinancialRecords(driverId: string, wallets: readonly DriverWallet[], ledger: readonly WalletTransaction[]): boolean {
  return ledger.some((entry) => entry.driver_id === driverId)
    || wallets.some((wallet) => wallet.driver_id === driverId && WALLET_KINDS.some((kind) => balanceOf(wallet, kind) !== 0))
}

/**
 * Every balance is the sum of its ledger entries, and each entry records the balance it led to. A debit may end below zero
 * only if its type allows it. A credit may, because it can be too small to make up for what is owed.
 */
export function ledgerAgrees(wallets: readonly DriverWallet[], ledger: readonly WalletTransaction[]): boolean {
  const totals = new Map<string, number>()
  for (const entry of ledger) {
    const key = `${entry.wallet_kind} ${entry.driver_id}`
    const total = (totals.get(key) ?? 0) + (entry.direction === 'credit' ? entry.amount_centavos : -entry.amount_centavos)
    if (entry.direction === 'debit' && total < 0 && !LEDGER_TYPES[entry.transaction_type].mayOverdraw) return false
    if (entry.balance_after_centavos !== total) return false
    totals.set(key, total)
  }
  return wallets.every((wallet) => WALLET_KINDS.every((kind) => balanceOf(wallet, kind) === (totals.get(`${kind} ${wallet.driver_id}`) ?? 0)))
}

/**
 * An opening balance is the first entry of its driver and balance, in the order in which the ledger is stored, so there is never
 * a second one. Each of the two balances counts by itself. A driver without one starts at zero, with any other entry.
 */
export function openingsComeFirst(ledger: readonly Pick<WalletTransaction, 'driver_id' | 'wallet_kind' | 'transaction_type'>[]): boolean {
  const started = new Set<string>()
  return ledger.every(({ driver_id, wallet_kind, transaction_type }) => {
    const key = `${wallet_kind} ${driver_id}`
    if (transaction_type === 'opening_balance' && started.has(key)) return false
    started.add(key)
    return true
  })
}
