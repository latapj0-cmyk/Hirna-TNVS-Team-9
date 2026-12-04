// SIMULATED reversals of settlements. The settlement, its ledger entry and its events stay as they are: a reversal adds its
// own entry beside them and queues a provisional Team 5 event that nothing sends. A digital trip loses the driver's share
// from the earned payout balance, which can end below zero; a cash trip gets its platform commission back as prepaid load.
// No passenger is refunded. Like settlement.ts, everything works on records inside one store transaction: a refusal throws
// and saves nothing.
import {
  balanceOf, cleanReference, isIssueUsed, ISSUE_USED, LEDGER_TYPES, referenceKey, reversalProblems, reversalRefusal, reversedSoFar, splitReversal,
} from '../../../features/wallet/rules.ts'
import type { ReversalEvent, ReversalRequest, SettlementEvent, SettlementReversal, TripSettlement, WalletTransaction } from '../../../features/wallet/types.ts'
import { isRequestId, RecordsError } from '../../../lib/records.ts'
import type { DemoRecords } from './seed.ts'
import { follows, isReversalEvent, isTime, same, settlementEventOf, verifiedSettlement } from './settlement.ts'
import { find } from './shared.ts'

const blocked = (message: string) => new RecordsError('blocked', message)

type Terms = Pick<SettlementReversal, 'gross_reversed_centavos' | 'issue_reference' | 'reason'>

/**
 * The records of one reversal, given the earlier ones of the same settlement in order. Every amount but the gross is worked
 * out here. Also used to check saved ones, so a change here needs a new schema version.
 */
function reversalRecords(
  requestId: string, settlement: TripSettlement, posted: SettlementEvent, earlier: readonly SettlementReversal[],
  { gross_reversed_centavos, issue_reference, reason }: Terms, at: string,
) {
  const { trip_id, booking_id, driver_id, payment_method, gross_fare_centavos, driver_net_share_centavos, platform_fee_centavos } = settlement
  const sequence = earlier.length + 1
  // Made from the trip and the sequence: the request ID is not for Team 5, and no sequence can exist twice.
  const id = `settlement-reversal-${trip_id}-${sequence}`
  const key = `trip-${id}`
  const before = reversedSoFar(earlier)
  const { share, fee, transaction_type, wallet_kind, direction, change_centavos } = splitReversal(settlement, before.gross, gross_reversed_centavos)
  // No entry of zero is written. The reversal and the event still carry the exact amounts.
  const entry: Omit<WalletTransaction, 'balance_after_centavos'> | null = change_centavos === 0 ? null : {
    id: `ledger-${id}`, driver_id, wallet_kind, transaction_type, direction, amount_centavos: change_centavos, trip_id,
    description: `${LEDGER_TYPES[transaction_type].label}. No money moved.`, created_at: at,
  }
  const event: ReversalEvent = {
    id: `event-${key}`, direction: 'outbound', source_team: 'team9', target_team: 'team5', event_type: 'trip.settlement.reversed', schema_version: '1.0',
    correlation_id: posted.correlation_id, idempotency_key: key, external_reference: posted.external_reference, occurred_at: at,
    payload: {
      reversal_id: id, sequence, settlement_id: settlement.id, settlement_event_id: posted.id, trip_id, booking_id,
      external_booking_id: posted.payload.external_booking_id, driver_id, payment_method, currency: 'PHP',
      original_gross_fare_centavos: gross_fare_centavos, original_driver_net_share_centavos: driver_net_share_centavos, original_platform_fee_centavos: platform_fee_centavos,
      gross_reversed_centavos, driver_share_reversed_centavos: share, platform_fee_reversed_centavos: fee,
      cumulative_gross_reversed_centavos: before.gross + gross_reversed_centavos, cumulative_driver_share_reversed_centavos: before.share + share,
      cumulative_platform_fee_reversed_centavos: before.fee + fee, fully_reversed: before.gross + gross_reversed_centavos === gross_fare_centavos,
      driver_share_effect: payment_method === 'cash' ? 'informational' : 'debited', wallet_kind, wallet_direction: direction, wallet_change_centavos: change_centavos,
      original_wallet_transaction_id: settlement.wallet_transaction_id, wallet_transaction_id: entry?.id ?? null, reversed_at: at, simulated: true,
    },
    simulated: true, provisional: true, status: 'queued', attempts: 0, created_at: at,
  }
  const reversal: SettlementReversal = {
    id, request_id: requestId, sequence, settlement_id: settlement.id, trip_id, booking_id, driver_id, payment_event_id: settlement.payment_event_id,
    settlement_event_id: posted.id, original_wallet_transaction_id: settlement.wallet_transaction_id, prior_reversal_ids: earlier.map((other) => other.id),
    payment_method, currency: 'PHP', gross_reversed_centavos, driver_share_centavos: share, platform_fee_centavos: fee,
    wallet_transaction_id: entry?.id ?? null, outbox_event_id: event.id, issue_reference, reason, recorded_by: 'administrator', created_at: at, simulated: true,
  }
  return { reversal, entry, event }
}

/** A reversal is never dated before the settlement or the reversal before it, not even when the clock of the computer went back. */
const isTooEarly = (at: string, settlement: TripSettlement, earlier: readonly SettlementReversal[]) =>
  Date.parse(at) < Date.parse(earlier.at(-1)?.created_at ?? settlement.settled_at)

/**
 * Adds the reversal, its ledger entry, the new balance and the queued event together. `posted` is false if this very
 * request was recorded before: then nothing is written, however often it is repeated. The driver's status plays no part.
 */
export function postReversal(records: DemoRecords, request: ReversalRequest, now: Date): { posted: boolean; reversal_id: string } {
  if (!isRequestId(request.request_id)) throw new RecordsError('invalid', 'The request ID is missing or malformed. Nothing was recorded.')
  const problems = reversalProblems(request)
  if (Object.keys(problems).length > 0) throw new RecordsError('invalid', Object.values(problems).join(' '), problems)
  const { gross_reversed_centavos } = request
  const terms: Terms = { gross_reversed_centavos, issue_reference: cleanReference(request.issue_reference) ?? '', reason: request.reason.trim() }

  const repeated = records.settlementReversals.find((reversal) => reversal.request_id === request.request_id)
  if (repeated) {
    if (repeated.settlement_id === request.settlement_id && (Object.keys(terms) as (keyof Terms)[]).every((key) => repeated[key] === terms[key])) {
      return { posted: false, reversal_id: repeated.id }
    }
    throw blocked('This request was already recorded with other details, and nothing was added now. Check the reversals of this trip, then clear the form to enter another one.')
  }

  const settlement = find(records.tripSettlements, request.settlement_id, 'settlement')
  const posted = verifiedSettlement(settlement, records)
  const wallet = records.driverWallets.find((candidate) => candidate.driver_id === settlement.driver_id)
  if (!posted || !wallet) {
    throw blocked('The settlement cannot be reversed: it does not agree with its trip, booking, driver, payment event, ledger entry or Team 5 event. Nothing was recorded.')
  }

  const corrections = records.walletCorrections.filter((correction) => correction.driver_id === settlement.driver_id)
  const reversals = records.settlementReversals.filter((reversal) => reversal.driver_id === settlement.driver_id)
  if (isIssueUsed(terms.issue_reference, [...corrections, ...reversals])) {
    const message = `${ISSUE_USED} Nothing was recorded.`
    throw new RecordsError('invalid', message, { issue_reference: message })
  }
  // Someone else may have just put the same mistake right, by either way and under another reference, so look again.
  if (reversals.length !== request.seen_reversals || corrections.length !== request.seen_corrections) {
    throw blocked('Another reversal or correction of this driver was recorded since this screen was loaded. Nothing was added now. Check it, then confirm again if this one is still needed.')
  }
  const earlier = reversals.filter((reversal) => reversal.settlement_id === settlement.id)
  const refusal = reversalRefusal(settlement.gross_fare_centavos, reversedSoFar(earlier).gross, gross_reversed_centavos)
  if (refusal) throw new RecordsError('blocked', `${refusal} Nothing was recorded.`, { amount: refusal })
  const at = now.toISOString()
  if (isTooEarly(at, settlement, earlier)) {
    throw blocked("Nothing was recorded: this computer's clock shows a time before the settlement or its last reversal. Check the clock, then try again.")
  }

  const { reversal, entry, event } = reversalRecords(request.request_id, settlement, posted, earlier, terms, at)
  if (entry) {
    const balance = balanceOf(wallet, entry.wallet_kind) + (entry.direction === 'credit' ? entry.amount_centavos : -entry.amount_centavos)
    if (entry.wallet_kind === 'earned_payout') wallet.earned_payout_centavos = balance
    else wallet.prepaid_load_centavos = balance
    wallet.updated_at = at
    records.walletTransactions.push({ ...entry, balance_after_centavos: balance })
  }
  records.integrationEvents.push(event)
  records.settlementReversals.push(reversal)
  return { posted: true, reversal_id: reversal.id }
}

const unique = (values: readonly unknown[]) => new Set(values).size === values.length

/**
 * Every saved reversal belongs to a saved settlement, kept the limit at its turn, and has exactly its own ledger entry and
 * event, in the same order, with none left over. All amounts are worked out again from the gross amounts in order. The entry
 * stands after the one it reverses in the stored ledger, and the event after the one of the settlement in the stored queue.
 *
 * No request ID is used twice by top-ups, corrections and reversals, and no issue reference by the corrections and reversals
 * of a driver. Expects settlements, top-ups and corrections that their own checks accept. Balances are checked by `ledgerAgrees`.
 */
export function reversalsAgree(
  { tripSettlements, settlementReversals: reversals, walletTopUps, walletCorrections, walletTransactions, integrationEvents }:
  Pick<DemoRecords, 'tripSettlements' | 'settlementReversals' | 'walletTopUps' | 'walletCorrections' | 'walletTransactions' | 'integrationEvents'>,
): boolean {
  const entries = walletTransactions.filter((entry) => LEDGER_TYPES[entry.transaction_type].owner === 'reversal')
  const events = integrationEvents.filter(isReversalEvent)
  const history = new Map<string, SettlementReversal[]>()
  let used = 0
  return events.length === reversals.length
    && reversals.every((reversal, index) => {
      if (typeof reversal !== 'object' || reversal === null || !isRequestId(reversal.request_id) || !isTime(reversal.created_at)) return false
      if (Object.keys(reversalProblems(reversal)).length > 0 || reversal.reason !== reversal.reason.trim()
        || reversal.issue_reference !== cleanReference(reversal.issue_reference)) return false
      const settlement = tripSettlements.find((candidate) => candidate.id === reversal.settlement_id)
      const posted = settlement && settlementEventOf(settlement, integrationEvents)
      if (!settlement || !posted) return false
      const earlier = history.get(settlement.id) ?? []
      history.set(settlement.id, [...earlier, reversal])
      if (reversalRefusal(settlement.gross_fare_centavos, reversedSoFar(earlier).gross, reversal.gross_reversed_centavos) !== null) return false
      if (isTooEarly(reversal.created_at, settlement, earlier)) return false
      const expected = reversalRecords(reversal.request_id, settlement, posted, earlier, reversal, reversal.created_at)
      if (!same(reversal, expected.reversal) || !same(events[index], expected.event)) return false
      // Before the next line, so that it also counts for a reversal without a ledger entry.
      if (!follows(integrationEvents, events[index], reversal.settlement_event_id)) return false
      if (expected.entry === null) return true
      const saved = entries.at(used)
      used += 1
      if (!saved) return false
      const { balance_after_centavos: _balance, ...entry } = saved
      // The credit of a digital trip, or the commission debit of a cash trip. `same` above checked that it is the settlement's own.
      return same(entry, expected.entry) && follows(walletTransactions, saved, reversal.original_wallet_transaction_id)
    })
    && used === entries.length
    && unique([...walletTopUps, ...walletCorrections, ...reversals].map((record) => record.request_id))
    && unique([...walletCorrections, ...reversals].map((record) => JSON.stringify([record.driver_id, referenceKey(record.issue_reference)])))
}
