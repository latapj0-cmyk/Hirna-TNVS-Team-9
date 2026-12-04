// SIMULATED corrections of prepaid-load top-ups. The top-up and its ledger entry stay as they are: a correction adds its
// own entry beside them and queues a provisional Team 5 event that nothing sends. Only a top-up can be corrected. Like
// topUps.ts, everything works on records inside one store transaction: a refusal throws and saves nothing.
import {
  cleanReference, CORRECTION_ENTRY, correctionLimits, correctionProblems, correctionRefusal, isIssueUsed, ISSUE_USED, LEDGER_TYPES, netCorrection, referenceKey,
} from '../../../features/wallet/rules.ts'
import type { AdjustmentEvent, CorrectionRequest, WalletCorrection, WalletTopUp, WalletTransaction } from '../../../features/wallet/types.ts'
import { isRequestId, RecordsError } from '../../../lib/records.ts'
import type { DemoRecords } from './seed.ts'
import { follows, isAdjustmentEvent, isTime, same } from './settlement.ts'
import { find } from './shared.ts'

const blocked = (message: string) => new RecordsError('blocked', message)

type Terms = Pick<WalletCorrection, 'direction' | 'amount_centavos' | 'issue_reference' | 'reason'>

/**
 * The records of one correction, given the earlier ones of the same top-up in order. Also used to check saved ones, so a
 * change here needs a new schema version.
 */
function correctionRecords(requestId: string, topUp: WalletTopUp, earlier: readonly WalletCorrection[], { direction, amount_centavos, issue_reference, reason }: Terms, at: string) {
  const id = `correction-${requestId}`
  const key = `wallet-${id}`
  const { driver_id } = topUp
  const sequence = earlier.length + 1
  const before = netCorrection(earlier)
  const after = netCorrection([...earlier, { direction, amount_centavos }])
  const entry: Omit<WalletTransaction, 'balance_after_centavos'> = {
    id: `ledger-${id}`, driver_id, wallet_kind: 'prepaid_load', transaction_type: CORRECTION_ENTRY[direction], direction, amount_centavos, trip_id: null,
    description: `${LEDGER_TYPES[CORRECTION_ENTRY[direction]].label}. No money moved.`, created_at: at,
  }
  // Team 5 was not told of the top-up, so the event says what it was and what it amounts to now. Typed text is left out.
  const event: AdjustmentEvent = {
    id: `event-${key}`, direction: 'outbound', source_team: 'team9', target_team: 'team5', event_type: 'wallet.adjustment.posted', schema_version: '1.0',
    correlation_id: topUp.id, idempotency_key: key, occurred_at: at,
    payload: {
      correction_id: id, sequence, original_type: 'top_up', original_id: topUp.id, original_created_at: topUp.created_at,
      original_amount_centavos: topUp.amount_centavos, original_notified_to_team5: false, direction, amount_centavos,
      net_before_centavos: before, net_after_centavos: after, effective_amount_centavos: topUp.amount_centavos + after,
      driver_id, currency: 'PHP', wallet_kind: 'prepaid_load', wallet_transaction_id: entry.id, simulated: true,
    },
    simulated: true, provisional: true, status: 'queued', attempts: 0, created_at: at,
  }
  const correction: WalletCorrection = {
    id, request_id: requestId, sequence, top_up_id: topUp.id, original_wallet_transaction_id: topUp.wallet_transaction_id,
    prior_correction_ids: earlier.map((other) => other.id), driver_id, direction, amount_centavos, currency: 'PHP', issue_reference, reason,
    wallet_transaction_id: entry.id, outbox_event_id: event.id, recorded_by: 'administrator', created_at: at, simulated: true,
  }
  return { correction, entry, event }
}

/** A correction is never dated before the top-up or the correction before it, not even when the clock of the computer went back. */
const isTooEarly = (at: string, topUp: WalletTopUp, earlier: readonly WalletCorrection[]) =>
  Date.parse(at) < Date.parse((earlier.at(-1) ?? topUp).created_at)

/**
 * Adds the correction, its ledger entry, the new prepaid load and the queued event together. `posted` is false if this
 * very request was recorded before: then nothing is written, however often it is repeated.
 */
export function postCorrection(records: DemoRecords, request: CorrectionRequest, now: Date): { posted: boolean; correction_id: string } {
  if (!isRequestId(request.request_id)) throw new RecordsError('invalid', 'The request ID is missing or malformed. Nothing was recorded.')
  const problems = correctionProblems(request)
  if (Object.keys(problems).length > 0) throw new RecordsError('invalid', Object.values(problems).join(' '), problems)
  const { direction, amount_centavos } = request
  const terms: Terms = { direction, amount_centavos, issue_reference: cleanReference(request.issue_reference) ?? '', reason: request.reason.trim() }

  const repeated = records.walletCorrections.find((correction) => correction.request_id === request.request_id)
  if (repeated) {
    if (repeated.top_up_id === request.top_up_id && (Object.keys(terms) as (keyof Terms)[]).every((key) => repeated[key] === terms[key])) {
      return { posted: false, correction_id: repeated.id }
    }
    throw blocked('This request was already recorded with other details, and nothing was added now. Check the corrections of this top-up, then clear the form to enter another one.')
  }

  const topUp = find(records.walletTopUps, request.top_up_id, 'top-up')
  const wallet = records.driverWallets.find((candidate) => candidate.driver_id === topUp.driver_id)
  if (!wallet) throw blocked('This driver has no wallet. Nothing was recorded.')
  const reversals = records.settlementReversals.filter((reversal) => reversal.driver_id === topUp.driver_id)
  if (isIssueUsed(terms.issue_reference, [...records.walletCorrections.filter((other) => other.driver_id === topUp.driver_id), ...reversals])) {
    const message = `${ISSUE_USED} Nothing was recorded.`
    throw new RecordsError('invalid', message, { issue_reference: message })
  }
  const earlier = records.walletCorrections.filter((correction) => correction.top_up_id === topUp.id)
  // Two people or tabs that correct the same mistake have different request IDs, so the second one has to look again.
  if (earlier.length !== request.seen_corrections) {
    throw blocked('Another correction of this top-up was recorded since this screen was loaded. Nothing was added now. Check it, then confirm again if this one is still needed.')
  }
  // The same for a reversal, which may have put the same mistake right under another reference.
  if (reversals.length !== request.seen_reversals) {
    throw blocked('A settlement reversal of this driver was recorded since this screen was loaded. Nothing was added now. Check it, then confirm again if this correction is still needed.')
  }
  const refusal = correctionRefusal(topUp.amount_centavos, netCorrection(earlier), wallet.prepaid_load_centavos, terms)
  if (refusal) throw new RecordsError('blocked', `${refusal} Nothing was recorded.`, { amount: refusal })
  const at = now.toISOString()
  if (isTooEarly(at, topUp, earlier)) {
    throw blocked("Nothing was recorded: this computer's clock shows a time before the top-up or its last correction. Check the clock, then try again.")
  }

  const { correction, entry, event } = correctionRecords(request.request_id, topUp, earlier, terms, at)
  wallet.prepaid_load_centavos += direction === 'credit' ? amount_centavos : -amount_centavos
  wallet.updated_at = at
  records.walletTransactions.push({ ...entry, balance_after_centavos: wallet.prepaid_load_centavos })
  records.integrationEvents.push(event)
  records.walletCorrections.push(correction)
  return { posted: true, correction_id: correction.id }
}

const unique = (values: readonly unknown[]) => new Set(values).size === values.length

/**
 * Every saved correction belongs to a saved top-up, kept the limits at its turn, and has exactly its own ledger entry and
 * event, in the same order, with none left over. The entry stands after the one of the top-up in the stored ledger. Expects
 * top-ups that `topUpsAgree` accepts. That no correction took more than the load is checked by `ledgerAgrees`, and what
 * corrections share with reversals by `reversalsAgree`.
 */
export function correctionsAgree(
  { walletTopUps, walletCorrections: corrections, walletTransactions, integrationEvents }: Pick<DemoRecords, 'walletTopUps' | 'walletCorrections' | 'walletTransactions' | 'integrationEvents'>,
): boolean {
  const entries = walletTransactions.filter((entry) => LEDGER_TYPES[entry.transaction_type].owner === 'correction')
  const events = integrationEvents.filter(isAdjustmentEvent)
  const history = new Map<string, WalletCorrection[]>()
  return entries.length === corrections.length && events.length === corrections.length
    && corrections.every((correction, index) => {
      if (typeof correction !== 'object' || correction === null || !isRequestId(correction.request_id) || !isTime(correction.created_at)) return false
      if (Object.keys(correctionProblems(correction)).length > 0 || correction.reason !== correction.reason.trim()
        || correction.issue_reference !== cleanReference(correction.issue_reference)) return false
      const topUp = walletTopUps.find((candidate) => candidate.id === correction.top_up_id)
      if (!topUp) return false
      const earlier = history.get(topUp.id) ?? []
      history.set(topUp.id, [...earlier, correction])
      if (correction.amount_centavos > correctionLimits(topUp.amount_centavos, netCorrection(earlier))[correction.direction]) return false
      if (isTooEarly(correction.created_at, topUp, earlier)) return false
      const expected = correctionRecords(correction.request_id, topUp, earlier, correction, correction.created_at)
      const { balance_after_centavos: _balance, ...entry } = entries[index]
      return same(correction, expected.correction) && same(entry, expected.entry) && same(events[index], expected.event)
        && follows(walletTransactions, entries[index], correction.original_wallet_transaction_id)
    })
    && unique([...walletTopUps, ...corrections].map((record) => record.request_id))
    && unique(corrections.map((correction) => JSON.stringify([correction.driver_id, referenceKey(correction.issue_reference)])))
}
