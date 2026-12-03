// Wallet repository over browser storage. It does not create or modify financial records and calculates no
// money. It reads through the shared storage layer, so the first read may initialize the demo data or
// upgrade existing demo data, which writes to browser storage. Once the demo data is current, reading does
// not modify it. The role check is demo behaviour only, not security.
import { paymentState } from '../../../features/dispatch/rules.ts'
import type { Trip } from '../../../features/dispatch/types.ts'
import { fullName } from '../../../features/drivers/rules.ts'
import type { CompletedTripSettlement, WalletRepository } from '../../../features/wallet/types.ts'
import { RecordsError } from '../../../lib/records.ts'
import type { Team9Role } from '../../../types/database.ts'
import { find } from './shared.ts'
import type { DemoRecords, RecordsStore } from './storage.ts'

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
    payment_method: booking?.payment_method ?? null,
    quoted_fare: booking?.quoted_fare ?? null,
    currency: booking?.currency ?? null,
    payment_record: !booking ? 'unknown' : paymentState(booking) === 'demo_confirmed' ? 'mock_confirmation' : 'none',
    settlement: 'not_settled',
    missing: [
      ...(booking ? [] : ['Booking link', 'Payment method', 'Quoted fare']),
      ...(trip.completed_at ? [] : ['Completion time']),
    ],
  }
}

export function createWallet(store: RecordsStore, currentRole: () => Team9Role | null): WalletRepository {
  return {
    async listCompletedTrips() {
      // Checked before storage is touched, so a refused call reads and changes nothing.
      if (currentRole() !== 'administrator') throw new RecordsError('forbidden', 'Your role does not allow this.')
      const records = store.read()
      return records.trips
        .filter((trip) => trip.status === 'completed')
        .map((trip) => settlementView(trip, records))
        .sort((a, b) => (b.completed_at ?? '').localeCompare(a.completed_at ?? ''))
    },
  }
}
