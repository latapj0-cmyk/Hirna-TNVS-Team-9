// Wallet repository over browser storage, administrator only. It shows fictional balances, ledger entries and
// settlements, keeps the share rates, runs the two simulated steps in settlement.ts and records the simulated top-ups
// of topUps.ts, their corrections of corrections.ts and the settlement reversals of reversals.ts. No money moves.
// The first read may create the demo records or upgrade older ones, like a read by any other module. The
// role check is demo behaviour only, not security.
import { paymentState } from '../../../features/dispatch/rules.ts'
import type { Trip } from '../../../features/dispatch/types.ts'
import { fullName } from '../../../features/drivers/rules.ts'
import { currentShareRule, isShareBps, netCorrection, SERVICE_TYPES } from '../../../features/wallet/rules.ts'
import type { CompensationView, CompletedTripSettlement, DriverWallet, ReversalView, TripSettlement, WalletRepository } from '../../../features/wallet/types.ts'
import { RecordsError } from '../../../lib/records.ts'
import type { Team9Role } from '../../../types/database.ts'
import { postCorrection } from './corrections.ts'
import { postReversal } from './reversals.ts'
import type { DemoRecords } from './seed.ts'
import { isAdjustmentEvent, isReversalEvent, postSettlement, receivePaymentEvent, settlementStatus, simulatedPaymentEvent } from './settlement.ts'
import { find, newId } from './shared.ts'
import type { RecordsStore } from './storage.ts'
import { postTopUp } from './topUps.ts'

/** What has been put right for a driver so far, by corrections of top-ups and by reversals of settlements. Oldest first. */
function driverHistory(driverId: string, { walletCorrections, settlementReversals }: DemoRecords): CompensationView[] {
  const corrections = walletCorrections.filter((row) => row.driver_id === driverId).map((row): CompensationView => ({
    kind: 'correction', id: row.id, original_id: row.top_up_id, issue_reference: row.issue_reference, wallet_kind: 'prepaid_load',
    direction: row.direction, amount_centavos: row.amount_centavos, created_at: row.created_at,
  }))
  const reversals = settlementReversals.filter((row) => row.driver_id === driverId).map((row): CompensationView => ({
    kind: 'reversal', id: row.id, original_id: row.trip_id, issue_reference: row.issue_reference, created_at: row.created_at,
    ...(row.payment_method === 'cash' ? { wallet_kind: 'prepaid_load', direction: 'credit', amount_centavos: row.platform_fee_centavos }
      : { wallet_kind: 'earned_payout', direction: 'debit', amount_centavos: row.driver_share_centavos }),
  }))
  return [...corrections, ...reversals].sort((a, b) => a.created_at.localeCompare(b.created_at))
}

function reversalViews(settlement: TripSettlement, { settlementReversals, walletTransactions, integrationEvents }: DemoRecords): ReversalView[] {
  return settlementReversals.filter((reversal) => reversal.settlement_id === settlement.id).map(({ request_id: _id, ...reversal }) => ({
    ...reversal,
    balance_after_centavos: walletTransactions.find((entry) => entry.id === reversal.wallet_transaction_id)?.balance_after_centavos ?? null,
    outbox_event: integrationEvents.filter(isReversalEvent).find((event) => event.id === reversal.outbox_event_id) ?? null,
  }))
}

/** Fields are picked one by one so that new trip or booking data is not exposed by default. */
function settlementView(trip: Trip, records: DemoRecords): CompletedTripSettlement {
  const driver = find(records.drivers, trip.driver_id, 'driver')
  const vehicle = find(records.vehicles, trip.vehicle_id, 'vehicle')
  const booking = records.bookings.find((candidate) => candidate.id === trip.booking_id)
  const { state, amounts, balance_centavos, payment_event, settled, outbox_event } = settlementStatus(trip, records)
  return {
    trip_id: trip.id,
    completed_at: trip.completed_at,
    driver_code: driver.driver_code,
    driver_name: fullName(driver),
    plate_number: vehicle.plate_number,
    pickup_label: trip.pickup_label,
    dropoff_label: trip.dropoff_label,
    service_type: booking?.service_type ?? null,
    payment_method: booking?.payment_method ?? null,
    quoted_fare: booking?.quoted_fare ?? null,
    currency: booking?.currency ?? null,
    driver_share_bps: trip.driver_share_bps,
    payment_record: !booking ? 'unknown' : paymentState(booking) === 'demo_confirmed' ? 'mock_confirmation' : 'none',
    settlement: state,
    amounts, balance_centavos, payment_event, settled, outbox_event,
    reversals: settled ? reversalViews(settled, records) : [],
    driver_history: settled ? driverHistory(trip.driver_id, records) : [],
    missing: [
      ...(booking ? [] : ['Booking link', 'Payment method', 'Quoted fare']),
      ...(trip.completed_at ? [] : ['Completion time']),
      ...(trip.driver_share_bps === null ? ['Share rate'] : []),
      ...(booking?.service_type === 'metered_taxi' ? ['Verified meter reading'] : []),
    ],
  }
}

/** Simulated earnings come from settlements only. Opening balances are not in them. What was reversed is kept apart. */
function earnings({ driver_id }: DriverWallet, { tripSettlements, settlementReversals }: DemoRecords) {
  const own = tripSettlements.filter((settlement) => settlement.driver_id === driver_id)
  const reversals = settlementReversals.filter((reversal) => reversal.driver_id === driver_id)
  const share = (cash: boolean) => own.filter((settlement) => (settlement.payment_method === 'cash') === cash)
    .reduce((sum, settlement) => sum + settlement.driver_net_share_centavos, 0)
  const reversed = (cash: boolean) => reversals.filter((reversal) => (reversal.payment_method === 'cash') === cash)
    .reduce((sum, reversal) => sum + reversal.driver_share_centavos, 0)
  return {
    settled_trips: own.length, digital_share_centavos: share(false), cash_share_centavos: share(true),
    digital_share_reversed_centavos: reversed(false), cash_share_reversed_centavos: reversed(true),
  }
}

export function createWallet(
  store: RecordsStore, currentRole: () => Team9Role | null, now: () => Date = () => new Date(),
): WalletRepository {
  // Checked before storage is touched, so a refused call reads and changes nothing.
  const administrator = () => {
    if (currentRole() !== 'administrator') throw new RecordsError('forbidden', 'Your role does not allow this.')
  }

  return {
    async listCompletedTrips() {
      administrator()
      const records = await store.read()
      return records.trips
        .filter((trip) => trip.status === 'completed')
        .map((trip) => settlementView(trip, records))
        .sort((a, b) => (b.completed_at ?? '').localeCompare(a.completed_at ?? ''))
    },
    async getOverview() {
      administrator()
      const records = await store.read()
      const { drivers, driverWallets, walletTransactions, walletSetup } = records
      const named = (driverId: string) => {
        const driver = find(drivers, driverId, 'driver')
        return { driver_code: driver.driver_code, driver_name: fullName(driver), driver_status: driver.status }
      }
      return {
        wallets: driverWallets
          .map((wallet) => ({
            driver_id: wallet.driver_id, earned_payout_centavos: wallet.earned_payout_centavos, prepaid_load_centavos: wallet.prepaid_load_centavos,
            ...named(wallet.driver_id), ...earnings(wallet, records),
          }))
          .sort((a, b) => a.driver_code.localeCompare(b.driver_code)),
        // Newest first. Sorting is stable, so entries of the same moment stay in the order in which they are stored.
        ledger: walletTransactions.map(({ id, driver_id, wallet_kind, transaction_type, direction, amount_centavos, balance_after_centavos, trip_id, description, created_at }) => {
          const { driver_code, driver_name } = named(driver_id)
          return { id, driver_id, wallet_kind, transaction_type, direction, amount_centavos, balance_after_centavos, trip_id, description, created_at, driver_code, driver_name }
        }).sort((a, b) => b.created_at.localeCompare(a.created_at)),
        setup: { source: walletSetup.source, created_at: walletSetup.created_at, eligibility_reference_date: walletSetup.eligibility_reference_date },
      }
    },
    async listRates() {
      administrator()
      const { fareSplitRules } = await store.read()
      return fareSplitRules.sort((a, b) => SERVICE_TYPES.indexOf(a.service_type) - SERVICE_TYPES.indexOf(b.service_type) || b.effective_from.localeCompare(a.effective_from))
    },
    async setRate(service, driverShareBps) {
      administrator()
      const refuse = (message: string) => new RecordsError('invalid', message, { driver_share: message })
      if (!isShareBps(driverShareBps)) throw refuse('Enter a driver share above 0% and up to 100%, with at most two decimals.')
      return store.update((records) => {
        const current = currentShareRule(records.fareSplitRules, service)
        if (!current) throw new RecordsError('not_found', 'This service type has no share rate.')
        if (current.driver_share_bps === driverShareBps) throw refuse('This is already the current rate.')
        // A rule always applies for some time, even when two changes share a millisecond or the clock went back.
        const from = new Date(Math.max(now().getTime(), Date.parse(current.effective_from) + 1)).toISOString()
        current.is_active = false
        current.effective_until = from
        records.fareSplitRules.push({
          id: newId('rate'), service_type: service, driver_share_bps: driverShareBps,
          effective_from: from, effective_until: null, is_active: true, changed_by: 'administrator',
        })
      })
    },
    // Two actions and two transactions: recording an event never touches money, and settling is always asked for.
    async simulatePayment(tripId) {
      administrator()
      return store.update((records) => {
        const recorded = receivePaymentEvent(records, simulatedPaymentEvent(tripId, records), now())
        return { recorded, state: settlementStatus(find(records.trips, tripId, 'trip'), records).state }
      })
    },
    async settle(tripId) {
      administrator()
      return store.update((records) => postSettlement(records, tripId, now()))
    },
    async getTopUps() {
      administrator()
      const records = await store.read()
      const { drivers, driverWallets, walletTransactions, walletTopUps, walletCorrections, integrationEvents } = records
      const balanceAfter = new Map(walletTransactions.map((entry) => [entry.id, entry.balance_after_centavos]))
      const events = new Map(integrationEvents.filter(isAdjustmentEvent).map((event) => [event.id, event]))
      return {
        drivers: driverWallets.map(({ driver_id, prepaid_load_centavos }) => {
          const driver = find(drivers, driver_id, 'driver')
          const own = walletTopUps.filter((topUp) => topUp.driver_id === driver_id)
          const last = own.at(-1)
          return {
            driver_id, driver_code: driver.driver_code, driver_name: fullName(driver), driver_status: driver.status, prepaid_load_centavos, top_up_count: own.length,
            history: driverHistory(driver_id, records),
            last_top_up: last ? { amount_centavos: last.amount_centavos, external_reference: last.external_reference, created_at: last.created_at } : null,
          }
        }).sort((a, b) => a.driver_code.localeCompare(b.driver_code)),
        top_ups: walletTopUps.map(({ request_id: _requestId, ...topUp }) => {
          const driver = find(drivers, topUp.driver_id, 'driver')
          const corrections = walletCorrections.filter((correction) => correction.top_up_id === topUp.id)
          return {
            ...topUp, driver_code: driver.driver_code, driver_name: fullName(driver), balance_after_centavos: balanceAfter.get(topUp.wallet_transaction_id) ?? 0,
            corrections: corrections.map(({ request_id: _id, ...correction }) => ({
              ...correction, balance_after_centavos: balanceAfter.get(correction.wallet_transaction_id) ?? 0, outbox_event: events.get(correction.outbox_event_id) ?? null,
            })),
            net_correction_centavos: netCorrection(corrections),
          }
        }).sort((a, b) => b.created_at.localeCompare(a.created_at)),
      }
    },
    async recordTopUp(request) {
      administrator()
      return store.update((records) => {
        administrator() // the session can have changed while this waited for another tab
        return postTopUp(records, request, now())
      })
    },
    async recordCorrection(request) {
      administrator()
      return store.update((records) => {
        administrator()
        return postCorrection(records, request, now())
      })
    },
    async reverseSettlement(request) {
      administrator()
      return store.update((records) => {
        administrator()
        return postReversal(records, request, now())
      })
    },
  }
}
