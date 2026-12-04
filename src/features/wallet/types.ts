// Wallet, settlement and event records of the mock prototype. Field names follow public.driver_wallets,
// wallet_transactions, fare_split_rules, trip_settlements and integration_logs, except that money is in whole
// centavos and rates are in basis points. All amounts are FICTIONAL and every event is SIMULATED in this
// browser: no money moves, and no other team sends or receives anything.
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

/**
 * Append-only. `opening_balance` is a fictional starting balance: not a trip, not earned and not settled. `top_up` is
 * written by a top-up, the two corrections by a correction of a top-up, the next two by a settlement and the last two by
 * its reversal. `opening_balance`, the corrections, the reversals and `direction` exist in the mock only, not in SQL.
 */
export type WalletTransaction = {
  id: string
  driver_id: string
  wallet_kind: WalletKind
  transaction_type: 'opening_balance' | 'top_up' | 'correction_credit' | 'correction_debit' | 'trip_credit' | 'cash_commission_debit'
    | 'settlement_reversal_debit' | 'commission_restoration_credit'
  direction: 'credit' | 'debit'
  amount_centavos: number
  /** Below zero only in the earned payout balance, after a reversal. */
  balance_after_centavos: number
  /** Null for an opening balance, a top-up and a correction. */
  trip_id: string | null
  description: string
  created_at: string
}

/**
 * A SIMULATED prepaid-load top-up, recorded by the administrator: no payment was received, and Team 5 is not told.
 * Written together with its ledger entry and balance, and never changed or removed.
 */
export type WalletTopUp = {
  /** The transaction ID, made from the request ID. */
  id: string
  /** The same request can be repeated and is recorded once. */
  request_id: string
  driver_id: string
  amount_centavos: number
  currency: 'PHP'
  /** As typed, with single spaces. Unique per driver, whatever the spacing and letter case. */
  external_reference: string | null
  reason: string
  wallet_transaction_id: string
  recorded_by: 'administrator'
  created_at: string
  simulated: true
}

/** What the administrator enters, and what the screen showed at that moment. */
export type TopUpRequest = Pick<WalletTopUp, 'request_id' | 'driver_id' | 'amount_centavos' | 'external_reference' | 'reason'> & {
  /** How many top-ups of this driver the screen knew. Another number means that one was added since. */
  seen_top_ups: number
}

/**
 * A SIMULATED correction of one top-up, recorded by the administrator. It is written together with its ledger entry,
 * balance and queued Team 5 event, and never changed or removed. The top-up itself stays as it is. A mistaken correction
 * is put right by another one of the same top-up.
 */
export type WalletCorrection = {
  /** The transaction ID, made from the request ID. */
  id: string
  request_id: string
  /** 1 for the first correction of the top-up. */
  sequence: number
  top_up_id: string
  original_wallet_transaction_id: string
  /** Every earlier correction of the same top-up, in order. */
  prior_correction_ids: string[]
  driver_id: string
  /** `credit` adds prepaid load and `debit` takes it away. */
  direction: 'credit' | 'debit'
  amount_centavos: number
  currency: 'PHP'
  /** Names the mistake that is corrected. Used once per driver, in corrections and reversals together, whatever the spacing and letter case. */
  issue_reference: string
  reason: string
  wallet_transaction_id: string
  outbox_event_id: string
  recorded_by: 'administrator'
  created_at: string
  simulated: true
}

/** What the administrator enters, and what the screen showed at that moment. */
export type CorrectionRequest = Pick<WalletCorrection, 'request_id' | 'top_up_id' | 'direction' | 'amount_centavos' | 'issue_reference' | 'reason'> & {
  /** How many corrections of this top-up the screen knew. Another number means that one was added since. */
  seen_corrections: number
  /** How many settlement reversals of this driver the screen knew. One added since may be about the same mistake. */
  seen_reversals: number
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

/**
 * A SIMULATED Team 10 event, created in this browser by the administrator. Team 10 did not send or verify it.
 * Append-only. It records a payment only: settling the trip is a separate action.
 */
export type PaymentEvent = {
  id: string
  direction: 'inbound'
  source_team: 'team10'
  target_team: 'team9'
  /** `payment.cash_collected` is a PROVISIONAL, mock-only contract that Team 10 has not approved. */
  event_type: 'payment.cash_collected' | 'payment.confirmed'
  schema_version: '1.0'
  correlation_id: string
  idempotency_key: string
  /** Fictional: `DEMO-T10-<booking id>`. */
  external_reference: string
  occurred_at: string
  payload: { external_booking_id: string; amount_centavos: number; currency: 'PHP'; payment_reference: string }
  simulated: true
  provisional: boolean
  /** Recorded here. Not proof that another team sent it. */
  status: 'received'
  created_at: string
}

/** What a sender supplies. The other fields are added when the event is recorded. */
export type SentPaymentEvent = Omit<PaymentEvent, 'id' | 'status' | 'created_at'>

/** The demo outbox entry for Team 5. It stays queued: nothing here can send it. */
export type SettlementEvent = {
  id: string
  direction: 'outbound'
  source_team: 'team9'
  target_team: 'team5'
  event_type: 'trip.settlement.posted'
  schema_version: '1.0'
  /** The same as in the payment event. */
  correlation_id: string
  idempotency_key: string
  external_reference: string
  occurred_at: string
  payload: {
    trip_id: string
    booking_id: string
    external_booking_id: string
    driver_id: string
    gross_fare_centavos: number
    driver_net_share_centavos: number
    platform_fee_centavos: number
    payment_method: PaymentMethod
    currency: 'PHP'
    wallet_transaction_id: string | null
    settled_at: string
    simulated: true
  }
  simulated: true
  provisional: false
  status: 'queued'
  attempts: 0
  created_at: string
}

/**
 * The demo outbox entry for Team 5 about a corrected top-up. PROVISIONAL: Team 5 has agreed neither the name nor the
 * fields. Team 5 is not told of top-ups, so the event describes the original itself and is not a difference to post on
 * its own. It is no top-up notice, payment or ledger posting. It stays queued: nothing here can send it.
 */
export type AdjustmentEvent = {
  id: string
  direction: 'outbound'
  source_team: 'team9'
  target_team: 'team5'
  event_type: 'wallet.adjustment.posted'
  schema_version: '1.0'
  /** The top-up, so that all its corrections belong together. */
  correlation_id: string
  idempotency_key: string
  occurred_at: string
  payload: {
    correction_id: string
    sequence: number
    original_type: 'top_up'
    original_id: string
    original_created_at: string
    original_amount_centavos: number
    original_notified_to_team5: false
    direction: 'credit' | 'debit'
    amount_centavos: number
    /** The sum of all corrections of the top-up, below zero if more was taken away than added. */
    net_before_centavos: number
    net_after_centavos: number
    /** The original and all its corrections together. */
    effective_amount_centavos: number
    driver_id: string
    currency: 'PHP'
    wallet_kind: 'prepaid_load'
    wallet_transaction_id: string
    simulated: true
  }
  simulated: true
  provisional: true
  status: 'queued'
  attempts: 0
  created_at: string
}

/**
 * The demo outbox entry for Team 5 about a reversed settlement. PROVISIONAL: Team 5 has agreed neither the name nor the
 * fields. It stays queued: nothing here can send it. It is no passenger refund.
 */
export type ReversalEvent = {
  id: string
  direction: 'outbound'
  source_team: 'team9'
  target_team: 'team5'
  event_type: 'trip.settlement.reversed'
  schema_version: '1.0'
  /** The same as in the settlement event. */
  correlation_id: string
  /** Made from the trip and the sequence, so that no reversal can be reported twice. */
  idempotency_key: string
  external_reference: string
  occurred_at: string
  payload: {
    reversal_id: string
    sequence: number
    settlement_id: string
    settlement_event_id: string
    trip_id: string
    booking_id: string
    external_booking_id: string
    driver_id: string
    payment_method: PaymentMethod
    currency: 'PHP'
    original_gross_fare_centavos: number
    original_driver_net_share_centavos: number
    original_platform_fee_centavos: number
    gross_reversed_centavos: number
    driver_share_reversed_centavos: number
    platform_fee_reversed_centavos: number
    /** This reversal and all earlier ones of the settlement. */
    cumulative_gross_reversed_centavos: number
    cumulative_driver_share_reversed_centavos: number
    cumulative_platform_fee_reversed_centavos: number
    fully_reversed: boolean
    /** `informational` for a cash trip: the driver was paid in cash, and no balance is reduced by the share. */
    driver_share_effect: 'debited' | 'informational'
    wallet_kind: WalletKind
    wallet_direction: 'credit' | 'debit'
    wallet_change_centavos: number
    original_wallet_transaction_id: string | null
    wallet_transaction_id: string | null
    reversed_at: string
    simulated: true
  }
  simulated: true
  provisional: true
  status: 'queued'
  attempts: 0
  created_at: string
}

export type IntegrationEvent = PaymentEvent | SettlementEvent | AdjustmentEvent | ReversalEvent

/** At most one per trip, written together with its ledger entry, balance and outbox event. Never changed, also not by a reversal. */
export type TripSettlement = {
  id: string
  trip_id: string
  booking_id: string
  driver_id: string
  service_type: ServiceType
  payment_method: PaymentMethod
  currency: 'PHP'
  /** Copied from the trip. */
  driver_share_bps: number
  /** Copied from the booking. */
  gross_fare_centavos: number
  driver_net_share_centavos: number
  platform_fee_centavos: number
  /** Null when there is nothing to credit or deduct: no entry of zero is written. */
  wallet_transaction_id: string | null
  payment_event_id: string
  outbox_event_id: string
  settled_at: string
  settled_by: 'administrator'
  simulated: true
}

/**
 * A SIMULATED reversal of all or part of one settlement, recorded by the administrator. It is written together with its
 * ledger entry, balance and queued Team 5 event, and never changed or removed. The settlement itself stays as it is. No
 * passenger is refunded, and a reversal cannot itself be reversed.
 */
export type SettlementReversal = {
  /** Made from the trip and the sequence. */
  id: string
  request_id: string
  /** 1 for the first reversal of the settlement. */
  sequence: number
  settlement_id: string
  trip_id: string
  booking_id: string
  driver_id: string
  payment_event_id: string
  /** The Team 5 event of the settlement. */
  settlement_event_id: string
  /** The credit of a digital trip or the commission debit of a cash trip. Null if the settlement changed no balance. */
  original_wallet_transaction_id: string | null
  /** Every earlier reversal of the same settlement, in order. */
  prior_reversal_ids: string[]
  payment_method: PaymentMethod
  currency: 'PHP'
  gross_reversed_centavos: number
  /** Worked out from the amounts of the settlement and the earlier reversals. The two add up to the gross. */
  driver_share_centavos: number
  platform_fee_centavos: number
  /** Null when there is nothing to debit or restore: no entry of zero is written. */
  wallet_transaction_id: string | null
  outbox_event_id: string
  /** Names what went wrong. Used once per driver, in corrections and reversals together, whatever the spacing and letter case. */
  issue_reference: string
  reason: string
  recorded_by: 'administrator'
  created_at: string
  simulated: true
}

/** What the administrator enters, and what the screen showed at that moment. Every other amount comes from the saved records. */
export type ReversalRequest = Pick<SettlementReversal, 'request_id' | 'settlement_id' | 'gross_reversed_centavos' | 'issue_reference' | 'reason'> & {
  /** How many reversals of this driver the screen knew, and how many corrections. Another number means that one was added since. */
  seen_reversals: number
  seen_corrections: number
}

/** A correction or reversal of a driver, as shown beside the other kind. Both can put the same mistake right, but only one should. */
export type CompensationView = {
  kind: 'correction' | 'reversal'
  id: string
  /** The top-up or the trip. */
  original_id: string
  issue_reference: string
  wallet_kind: WalletKind
  direction: 'credit' | 'debit'
  amount_centavos: number
  created_at: string
}

/** Where a trip stands. Worked out from the records each time and never stored. */
export type SettlementState =
  | 'not_completed' | 'not_settleable' | 'awaiting_fare' | 'awaiting_payment' | 'insufficient_prepaid_load' | 'ready_to_settle' | 'settled'

export type SettlementAmounts = {
  gross_fare_centavos: number
  driver_net_share_centavos: number
  platform_fee_centavos: number
  /** The balance a settlement changes: earned payout for a digital trip, prepaid load for a cash trip. */
  wallet_kind: WalletKind
  direction: 'credit' | 'debit'
  change_centavos: number
}

export type ReversalView = Omit<SettlementReversal, 'request_id'> & {
  /** Null if no entry was written. */
  balance_after_centavos: number | null
  outbox_event: ReversalEvent | null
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
  settlement: SettlementState
  /** What a settlement posts or has posted. Null where the fare or rate is unknown. */
  amounts: SettlementAmounts | null
  /** The driver's balance that `amounts` refers to, as it is now. */
  balance_centavos: number | null
  payment_event: PaymentEvent | null
  settled: TripSettlement | null
  outbox_event: SettlementEvent | null
  /** Reversals of this settlement, oldest first. The trip stays settled, whatever was reversed. */
  reversals: ReversalView[]
  /** Every correction and reversal of the driver, oldest first. Empty until the trip is settled. */
  driver_history: CompensationView[]
  /** Information this particular trip lacks. */
  missing: string[]
}

export type WalletView = Pick<DriverWallet, 'driver_id' | 'earned_payout_centavos' | 'prepaid_load_centavos'> & {
  driver_code: string
  driver_name: string
  driver_status: DriverStatus
  /** SIMULATED earnings, from settlements only: opening balances are never included. */
  settled_trips: number
  /** Driver share of digital trips, credited to the earned payout balance. */
  digital_share_centavos: number
  /** Driver share of cash trips. The driver keeps it in cash, so it is in no balance. */
  cash_share_centavos: number
  /** The parts of the two that were reversed. */
  digital_share_reversed_centavos: number
  cash_share_reversed_centavos: number
}

export type WalletTransactionView = WalletTransaction & { driver_code: string; driver_name: string }

export type WalletOverview = {
  wallets: WalletView[]
  /** Newest first. */
  ledger: WalletTransactionView[]
  setup: Pick<WalletSetup, 'source' | 'created_at' | 'eligibility_reference_date'>
}

export type CorrectionView = Omit<WalletCorrection, 'request_id'> & { balance_after_centavos: number; outbox_event: AdjustmentEvent | null }

export type TopUpView = Omit<WalletTopUp, 'request_id'> & {
  driver_code: string
  driver_name: string
  balance_after_centavos: number
  /** Oldest first. */
  corrections: CorrectionView[]
  /** Worked out from the corrections each time and never stored. */
  net_correction_centavos: number
}

export type TopUpDriver = {
  driver_id: string
  driver_code: string
  driver_name: string
  /** For information. A driver of any status can be topped up, and a top-up changes no status. */
  driver_status: DriverStatus
  prepaid_load_centavos: number
  top_up_count: number
  /** Every correction and reversal of the driver, oldest first. */
  history: CompensationView[]
  last_top_up: Pick<WalletTopUp, 'amount_centavos' | 'external_reference' | 'created_at'> | null
}

export type TopUpOverview = {
  /** Every driver on record. */
  drivers: TopUpDriver[]
  /** Newest first. */
  top_ups: TopUpView[]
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
  /**
   * Records the SIMULATED Team 10 payment event of a completed trip, built from the saved records. It changes no
   * balance and settles nothing. `recorded` is false if the event was there already.
   */
  simulatePayment: (tripId: string) => Promise<{ recorded: boolean; state: SettlementState }>
  /** Settles the trip if nothing blocks it. `posted` is true only for the one call that settled it. */
  settle: (tripId: string) => Promise<{ posted: boolean; state: SettlementState }>
  getTopUps: () => Promise<TopUpOverview>
  /** Adds a SIMULATED top-up to the prepaid load. `posted` is false if this very request was recorded before. */
  recordTopUp: (request: TopUpRequest) => Promise<{ posted: boolean; top_up_id: string }>
  /**
   * Adds a SIMULATED correction to a top-up, which itself stays as it is, and queues its Team 5 event. `posted` is false
   * if this very request was recorded before.
   */
  recordCorrection: (request: CorrectionRequest) => Promise<{ posted: boolean; correction_id: string }>
  /**
   * Adds a SIMULATED reversal of all or part of a settlement, which itself stays as it is, and queues its Team 5 event.
   * `posted` is false if this very request was recorded before.
   */
  reverseSettlement: (request: ReversalRequest) => Promise<{ posted: boolean; reversal_id: string }>
}
