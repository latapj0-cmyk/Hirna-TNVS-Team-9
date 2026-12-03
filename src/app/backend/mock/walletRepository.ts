// Wallet repository over browser storage, administrator only. It shows fictional balances and ledger entries
// and keeps the share rates. It settles nothing and moves no money: the only thing it can change is a rate.
// The first read may create the demo records or upgrade older ones, like a read by any other module. The
// role check is demo behaviour only, not security.
import { paymentState } from '../../../features/dispatch/rules.ts'
import type { Trip } from '../../../features/dispatch/types.ts'
import { fullName } from '../../../features/drivers/rules.ts'
import { currentShareRule, isShareBps, SERVICE_TYPES } from '../../../features/wallet/rules.ts'
import type { CompletedTripSettlement, WalletRepository } from '../../../features/wallet/types.ts'
import { RecordsError } from '../../../lib/records.ts'
import type { Team9Role } from '../../../types/database.ts'
import type { DemoRecords } from './seed.ts'
import { find, newId } from './shared.ts'
import type { RecordsStore } from './storage.ts'

/** Fields are picked one by one so that new trip or booking data is not exposed by default. */
function settlementView(trip: Trip, records: DemoRecords): CompletedTripSettlement {
  const driver = find(records.drivers, trip.driver_id, 'driver')
  const vehicle = find(records.vehicles, trip.vehicle_id, 'vehicle')
  const booking = records.bookings.find((candidate) => candidate.id === trip.booking_id)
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
    // A metered fare needs a reading verified by a second person, which nothing can record yet.
    settlement: booking?.service_type === 'metered_taxi' ? 'awaiting_fare' : 'not_settled',
    missing: [
      ...(booking ? [] : ['Booking link', 'Payment method', 'Quoted fare']),
      ...(trip.completed_at ? [] : ['Completion time']),
      ...(trip.driver_share_bps === null ? ['Share rate'] : []),
      ...(booking?.service_type === 'metered_taxi' ? ['Verified meter reading'] : []),
    ],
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
      const { drivers, driverWallets, walletTransactions, walletSetup } = await store.read()
      const named = (driverId: string) => {
        const driver = find(drivers, driverId, 'driver')
        return { driver_code: driver.driver_code, driver_name: fullName(driver), driver_status: driver.status }
      }
      return {
        wallets: driverWallets
          .map(({ driver_id, earned_payout_centavos, prepaid_load_centavos }) => ({ driver_id, earned_payout_centavos, prepaid_load_centavos, ...named(driver_id) }))
          .sort((a, b) => a.driver_code.localeCompare(b.driver_code)),
        ledger: walletTransactions.map(({ id, driver_id, wallet_kind, transaction_type, direction, amount_centavos, balance_after_centavos, description, created_at }) => {
          const { driver_code, driver_name } = named(driver_id)
          return { id, driver_id, wallet_kind, transaction_type, direction, amount_centavos, balance_after_centavos, description, created_at, driver_code, driver_name }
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
  }
}
