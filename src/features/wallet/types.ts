// Read-only view of completed trips for the wallet module. Nothing here is stored: it is derived from the
// saved trips and bookings. There is no wallet, ledger, settlement or payment record in mock mode.
import type { PaymentMethod } from '../../types/database.ts'

export type CompletedTripSettlement = {
  trip_id: string
  completed_at: string | null
  driver_code: string
  driver_name: string
  plate_number: string
  pickup_label: string
  dropoff_label: string
  /** The next three are null where the trip has no linked booking. They are never filled in. */
  payment_method: PaymentMethod | null
  /** The booking quote. Not a final fare, a collected payment or an earning. */
  quoted_fare: number | null
  currency: string | null
  /** `mock_confirmation` is seed data: no payment exists. `unknown` means there is no booking to check. */
  payment_record: 'none' | 'mock_confirmation' | 'unknown'
  /** Mock mode cannot settle, so there is only one value. */
  settlement: 'not_settled'
  /** Information this particular trip lacks. */
  missing: string[]
}

export type WalletRepository = {
  /** Administrator only. Newest completion first; trips without a completion time last. */
  listCompletedTrips: () => Promise<CompletedTripSettlement[]>
}
