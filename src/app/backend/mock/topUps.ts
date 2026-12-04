// SIMULATED prepaid-load top-ups. The administrator records one; no payment is received and Team 5 is not told. Like
// settlement.ts, everything works on records inside one store transaction: a refusal throws and saves nothing. The
// driver's status plays no part, and no driver, vehicle or trip is changed.
import { cleanReference, LEDGER_TYPES, referenceKey, topUpProblems } from '../../../features/wallet/rules.ts'
import type { TopUpRequest, WalletTopUp, WalletTransaction } from '../../../features/wallet/types.ts'
import { isRequestId, RecordsError } from '../../../lib/records.ts'
import type { DemoRecords } from './seed.ts'
import { isTime, same } from './settlement.ts'
import { find } from './shared.ts'

const blocked = (message: string) => new RecordsError('blocked', message)

type Terms = Pick<WalletTopUp, 'driver_id' | 'amount_centavos' | 'external_reference' | 'reason'>

/** The two records of one top-up. Also used to check saved ones, so a change here needs a new schema version. */
function topUpRecords(requestId: string, { driver_id, amount_centavos, external_reference, reason }: Terms, at: string) {
  const id = `top-up-${requestId}`
  const entry: Omit<WalletTransaction, 'balance_after_centavos'> = {
    id: `ledger-${id}`, driver_id, wallet_kind: 'prepaid_load', transaction_type: 'top_up', direction: 'credit', amount_centavos, trip_id: null,
    description: `${LEDGER_TYPES.top_up.label}. No payment was received and no money moved.`, created_at: at,
  }
  const topUp: WalletTopUp = {
    id, request_id: requestId, driver_id, amount_centavos, currency: 'PHP', external_reference, reason,
    wallet_transaction_id: entry.id, recorded_by: 'administrator', created_at: at, simulated: true,
  }
  return { topUp, entry }
}

/**
 * Adds the top-up, its ledger entry and the new prepaid load together. `posted` is false if this very request was
 * recorded before: then nothing is written, however often it is repeated.
 */
export function postTopUp(records: DemoRecords, request: TopUpRequest, now: Date): { posted: boolean; top_up_id: string } {
  if (!isRequestId(request.request_id)) throw new RecordsError('invalid', 'The request ID is missing or malformed. Nothing was recorded.')
  const problems = topUpProblems(request)
  if (Object.keys(problems).length > 0) throw new RecordsError('invalid', Object.values(problems).join(' '), problems)
  const { driver_id, amount_centavos } = request
  const terms: Terms = { driver_id, amount_centavos, external_reference: cleanReference(request.external_reference), reason: request.reason.trim() }

  const earlier = records.walletTopUps.find((topUp) => topUp.request_id === request.request_id)
  if (earlier) {
    if (same(topUpRecords(request.request_id, terms, earlier.created_at).topUp, earlier)) return { posted: false, top_up_id: earlier.id }
    throw blocked('This request was already recorded with other details, and nothing was added now. Check the list of top-ups, then clear the form to enter another one.')
  }

  find(records.drivers, driver_id, 'driver')
  const wallet = records.driverWallets.find((candidate) => candidate.driver_id === driver_id)
  if (!wallet) throw blocked('This driver has no wallet. Nothing was recorded.')
  const own = records.walletTopUps.filter((topUp) => topUp.driver_id === driver_id)
  const reference = terms.external_reference
  if (reference !== null && own.some((topUp) => topUp.external_reference !== null && referenceKey(topUp.external_reference) === referenceKey(reference))) {
    const message = 'This driver already has a top-up with this reference. Nothing was recorded.'
    throw new RecordsError('invalid', message, { external_reference: message })
  }
  // Two people or tabs that enter the same top-up have different request IDs, so the second one has to look again.
  if (own.length !== request.seen_top_ups) {
    throw blocked('Another top-up was recorded for this driver since this screen was loaded. Nothing was added now. Check the last top-up, then confirm again if this one is still needed.')
  }

  const { topUp, entry } = topUpRecords(request.request_id, terms, now.toISOString())
  wallet.prepaid_load_centavos += amount_centavos
  wallet.updated_at = topUp.created_at
  records.walletTransactions.push({ ...entry, balance_after_centavos: wallet.prepaid_load_centavos })
  records.walletTopUps.push(topUp)
  return { posted: true, top_up_id: topUp.id }
}

const unique = (values: readonly unknown[]) => new Set(values).size === values.length

/**
 * Every saved top-up keeps the rules above and has exactly its own ledger entry, in the same order, and no such entry
 * is left over. Balances are checked by `ledgerAgrees`, and that the drivers exist by `isDemoRecords`.
 */
export function topUpsAgree({ walletTopUps: topUps, walletTransactions }: Pick<DemoRecords, 'walletTopUps' | 'walletTransactions'>): boolean {
  const entries = walletTransactions.filter((entry) => entry.transaction_type === 'top_up')
  return entries.length === topUps.length
    && topUps.every((topUp, index) => {
      if (typeof topUp !== 'object' || topUp === null || !isRequestId(topUp.request_id) || !isTime(topUp.created_at)) return false
      if (Object.keys(topUpProblems(topUp)).length > 0 || topUp.reason !== topUp.reason.trim() || topUp.external_reference !== cleanReference(topUp.external_reference)) return false
      const expected = topUpRecords(topUp.request_id, topUp, topUp.created_at)
      const { balance_after_centavos: _balance, ...entry } = entries[index]
      return same(topUp, expected.topUp) && same(entry, expected.entry)
    })
    && unique(topUps.map((topUp) => topUp.request_id))
    && unique(topUps.flatMap((topUp) => (topUp.external_reference === null ? [] : [JSON.stringify([topUp.driver_id, referenceKey(topUp.external_reference)])])))
}
