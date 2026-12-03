// Wallet records of the mock prototype. Field names follow public.driver_wallets, wallet_transactions and
// fare_split_rules, except that money is in whole centavos and rates are in basis points. All amounts are
// FICTIONAL. Nothing here settles a trip, moves money or talks to another team.
import type { DriverStatus, PaymentMethod, ServiceType } from '../../types/database.ts'

export type WalletKind = 'earned_payout' | 'prepaid_load'

/** Exactly one per driver. The two balances are separate and never merged. */
export type DriverWallet = {
  driver_id: string
  earned_payout_centavos: number
  prepaid_load_centavos: number
  currency: 'PHP'
  updated_at: string
}

/** Append-only. `opening_balance` and `direction` exist in the mock only, not in the SQL schema. */
export type WalletTransaction = {
  id: string
  driver_id: string
  wallet_kind: WalletKind
  /** A fictional starting balance: not a trip, not earned and not settled. The only type so far. */
  transaction_type: 'opening_balance'
  direction: 'credit' | 'debit'
  amount_centavos: number
  balance_after_centavos: number
  trip_id: null
  description: string
  created_at: string
}

/** One rate and the time it applied. A change closes the current rule and adds a new one. */
export type FareSplitRule = {
  id: string
  service_type: ServiceType
  driver_share_bps: number
  effective_from: string
  effective_until: string | null
  is_active: boolean
  changed_by: 'demo_default' | 'administrator'
}

/** How the stored records came to have wallets. Written once and never recalculated. */
export type WalletSetup = {
  source: 'seed' | 'upgrade'
  /** The version the records were upgraded from; null for new demo data. */
  from_version: number | null
  created_at: string
  /** The Manila date on which driver eligibility was judged. */
  eligibility_reference_date: string
  opening_balance_driver_ids: string[]
  /** Where the original text is kept, when there was one. */
  backup_key: string | null
}

export type CompletedTripSettlement = {
  trip_id: string
  completed_at: string | null
  driver_code: string
  driver_name: string
  plate_number: string
  pickup_label: string
  dropoff_label: string
  /** These four are null where the trip has no linked booking. They are never filled in. */
  service_type: ServiceType | null
  payment_method: PaymentMethod | null
  /** The booking quote. Not a final fare, a collected payment or an earning. */
  quoted_fare: number | null
  currency: string | null
  /** The rate saved when the trip was assigned. Null for older trips, and never filled in later. */
  driver_share_bps: number | null
  /** `mock_confirmation` is seed data: no payment exists. `unknown` means there is no booking to check. */
  payment_record: 'none' | 'mock_confirmation' | 'unknown'
  /** Nothing can be settled yet. Metered Taxi also lacks its fare: a meter reading verified by a second person. */
  settlement: 'not_settled' | 'awaiting_fare'
  /** Information this particular trip lacks. */
  missing: string[]
}

export type WalletView = Pick<DriverWallet, 'driver_id' | 'earned_payout_centavos' | 'prepaid_load_centavos'> & {
  driver_code: string
  driver_name: string
  driver_status: DriverStatus
}

export type WalletTransactionView = Omit<WalletTransaction, 'trip_id'> & { driver_code: string; driver_name: string }

export type WalletOverview = {
  wallets: WalletView[]
  /** Newest first. */
  ledger: WalletTransactionView[]
  setup: Pick<WalletSetup, 'source' | 'created_at' | 'eligibility_reference_date'>
}

/** Administrator only, every method. */
export type WalletRepository = {
  /** Newest completion first; trips without a completion time last. */
  listCompletedTrips: () => Promise<CompletedTripSettlement[]>
  getOverview: () => Promise<WalletOverview>
  /** Every rule, current and past, newest first within a service type. */
  listRates: () => Promise<FareSplitRule[]>
  /** Applies to assignments made from now on. Trips already assigned keep their rate. */
  setRate: (service: ServiceType, driverShareBps: number) => Promise<void>
}
