// SIMULATED payment events and trip settlement. The administrator creates the event that Team 10 would send, and
// settling is a separate action. Every function works on records inside one store transaction: a refusal throws
// and saves nothing. Nothing here runs by itself, reaches another team or moves money, and no caller supplies an
// amount: the fare is the booking's and the rate is the one saved at assignment.
import { paymentState } from '../../../features/dispatch/rules.ts'
import type { Booking, Trip } from '../../../features/dispatch/types.ts'
import { balanceOf, fareCentavos, isShareBps, isWhole, LEDGER_TYPES, SETTLEMENT_STATES, splitFare } from '../../../features/wallet/rules.ts'
import type {
  AdjustmentEvent, IntegrationEvent, PaymentEvent, ReversalEvent, SentPaymentEvent, SettlementAmounts, SettlementEvent, SettlementState, TripSettlement, WalletTransaction,
} from '../../../features/wallet/types.ts'
import { RecordsError } from '../../../lib/records.ts'
import { MOCK_CONFIRMED_BOOKING_ID, type DemoRecords } from './seed.ts'
import { find } from './shared.ts'

const invalid = (message: string) => new RecordsError('invalid', `The payment event is not valid: ${message}`)
const blocked = (message: string) => new RecordsError('blocked', message)

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const hasExactly = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
const isText = (value: unknown): value is string => typeof value === 'string' && value !== '' && value === value.trim()
/** A UTC time exactly as the app writes it, so that one moment has one spelling. */
export const isTime = (value: unknown): value is string => {
  const time = typeof value === 'string' ? Date.parse(value) : Number.NaN
  return !Number.isNaN(time) && new Date(time).toISOString() === value
}
export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
/**
 * True if the item with the ID `originalId` is in the list and stands before `item`. The order of the ledger and of the queue
 * is the order in which they are stored: both are only added to at the end, and balances are added up that way, while times can
 * be equal. It is checked and never put right. Expects IDs that are unique, as `isDemoRecords` requires of both lists.
 */
export const follows = <T extends { id: string }>(list: readonly T[], item: T, originalId: string | null): boolean => {
  const original = list.findIndex((candidate) => candidate.id === originalId)
  return original !== -1 && original < list.indexOf(item)
}

/** Fictional. No Team 10 reference exists in this demo. */
export const externalBookingId = (bookingId: string) => `DEMO-T10-${bookingId}`

// ---- The fare, rate and amounts of a trip ----

type Terms = { booking: Booking; bps: number; amounts: SettlementAmounts }

/** What the saved records say about a trip, or why they cannot settle it. Nothing missing is filled in. */
function termsOf(trip: Trip, bookings: readonly Booking[]): Terms | 'not_completed' | 'not_settleable' | 'awaiting_fare' {
  if (trip.status !== 'completed') return 'not_completed'
  const booking = bookings.find((candidate) => candidate.id === trip.booking_id)
  const bps = trip.driver_share_bps
  if (!booking || bps === null || !isShareBps(bps)) return 'not_settleable'
  // A metered fare needs a reading verified by a second person, which nothing can record yet.
  const gross = booking.service_type === 'metered_taxi' ? null : fareCentavos(booking.quoted_fare, booking.currency)
  if (gross === null) return 'awaiting_fare'
  const { share, fee } = splitFare(gross, bps)
  const cash = booking.payment_method === 'cash'
  return { booking, bps, amounts: {
    gross_fare_centavos: gross, driver_net_share_centavos: share, platform_fee_centavos: fee,
    // The driver already holds the cash, so a cash trip costs them the fee; a digital trip credits their share.
    wallet_kind: cash ? 'prepaid_load' : 'earned_payout', direction: cash ? 'debit' : 'credit', change_centavos: cash ? fee : share,
  } }
}

const isPaymentEvent = (event: IntegrationEvent): event is PaymentEvent => event.direction === 'inbound'
/** The outbound events that belong to corrections. `correctionsAgree` checks them. */
export const isAdjustmentEvent = (event: IntegrationEvent): event is AdjustmentEvent => event.event_type === 'wallet.adjustment.posted'
/** The outbound events that belong to reversals. `reversalsAgree` checks them. */
export const isReversalEvent = (event: IntegrationEvent): event is ReversalEvent => event.event_type === 'trip.settlement.reversed'
/** The Team 5 event that was queued with a settlement. */
export const settlementEventOf = (settlement: TripSettlement, events: readonly IntegrationEvent[]): SettlementEvent | undefined =>
  events.filter((event): event is SettlementEvent => event.event_type === 'trip.settlement.posted').find((event) => event.id === settlement.outbox_event_id)
const paymentEventOf = (bookingId: string, records: DemoRecords): PaymentEvent | undefined =>
  records.integrationEvents.filter(isPaymentEvent).find((event) => event.payload.external_booking_id === externalBookingId(bookingId))

export type SettlementStatus = {
  state: SettlementState
  amounts: SettlementAmounts | null
  balance_centavos: number | null
  payment_event: PaymentEvent | null
  settled: TripSettlement | null
  outbox_event: SettlementEvent | null
}

/** Where a trip stands now. The first thing missing decides. The driver's current status plays no part. */
export function settlementStatus(trip: Trip, records: DemoRecords): SettlementStatus {
  const terms = termsOf(trip, records.bookings)
  const none = { amounts: null, balance_centavos: null, payment_event: null, settled: null, outbox_event: null }
  if (typeof terms === 'string') return { ...none, state: terms }
  const { booking, amounts } = terms
  const wallet = records.driverWallets.find((candidate) => candidate.driver_id === trip.driver_id)
  const balance = wallet ? balanceOf(wallet, amounts.wallet_kind) : 0
  const settled = records.tripSettlements.find((settlement) => settlement.trip_id === trip.id) ?? null
  const event = paymentEventOf(booking.id, records) ?? null
  return {
    state: settled ? 'settled' : !event ? 'awaiting_payment'
      : amounts.direction === 'debit' && balance < amounts.change_centavos ? 'insufficient_prepaid_load' : 'ready_to_settle',
    amounts, balance_centavos: balance, payment_event: event, settled,
    outbox_event: (settled && settlementEventOf(settled, records.integrationEvents)) ?? null,
  }
}

// ---- Payment events ----

const SENT_KEYS = [
  'direction', 'source_team', 'target_team', 'event_type', 'schema_version', 'correlation_id', 'idempotency_key', 'external_reference',
  'occurred_at', 'payload', 'simulated', 'provisional',
] as const
const PAYLOAD_KEYS = ['external_booking_id', 'amount_centavos', 'currency', 'payment_reference'] as const
/** Keeps incoming keys apart from the outbox keys. */
const INBOUND_KEY = /^t10-\S+$/

/** Checks an event of unknown origin and returns it with its fields in a fixed order, so that two can be compared. */
function readSentEvent(value: unknown): SentPaymentEvent {
  if (!isObject(value) || !hasExactly(value, SENT_KEYS)) throw invalid('a field is missing or unknown.')
  const { event_type, correlation_id, idempotency_key, external_reference, occurred_at, payload } = value
  if (value.schema_version !== '1.0') throw invalid('the schema version is not supported.')
  if (value.direction !== 'inbound' || value.source_team !== 'team10' || value.target_team !== 'team9') throw invalid('it is not from Team 10 to Team 9.')
  if (event_type !== 'payment.cash_collected' && event_type !== 'payment.confirmed') throw invalid('the event type is unknown.')
  const provisional = event_type === 'payment.cash_collected'
  if (value.simulated !== true || value.provisional !== provisional) throw invalid('its simulated or provisional marking is wrong.')
  if (!isText(correlation_id)) throw invalid('the correlation ID is missing.')
  if (!isText(idempotency_key) || !INBOUND_KEY.test(idempotency_key)) throw invalid('the idempotency key is missing or malformed.')
  if (!isTime(occurred_at)) throw invalid('the time is missing or malformed.')
  if (!isObject(payload) || !hasExactly(payload, PAYLOAD_KEYS)) throw invalid('a payload field is missing or unknown.')
  const { external_booking_id, amount_centavos, currency, payment_reference } = payload
  if (!isText(external_booking_id) || external_reference !== external_booking_id) throw invalid('the booking reference is missing or inconsistent.')
  if (!isText(payment_reference)) throw invalid('the payment reference is missing.')
  if (currency !== 'PHP') throw invalid('only PHP is accepted.')
  if (!isWhole(amount_centavos, 1)) throw invalid('the amount must be a whole number of centavos above zero.')
  return {
    direction: 'inbound', source_team: 'team10', target_team: 'team9', event_type, schema_version: '1.0', correlation_id, idempotency_key,
    external_reference, occurred_at, payload: { external_booking_id, amount_centavos, currency, payment_reference }, simulated: true, provisional,
  }
}
const sentPart = (event: PaymentEvent): SentPaymentEvent => {
  const { id: _id, status: _status, created_at: _createdAt, ...sent } = event
  return sent
}

/** Why the records do not accept the event, or null. The amount never sets the fare: it has to equal it. */
function eventProblem(sent: SentPaymentEvent, { trips, bookings }: DemoRecords): string | null {
  const booking = bookings.find((candidate) => externalBookingId(candidate.id) === sent.payload.external_booking_id)
  if (!booking) return 'The payment event is for an unknown booking.'
  const trip = trips.find((candidate) => candidate.booking_id === booking.id)
  if (!trip) return 'The booking has no trip. A payment event is accepted only for a completed trip.'
  const terms = termsOf(trip, bookings)
  if (typeof terms === 'string') return `A payment event is not accepted for this trip. ${SETTLEMENT_STATES[terms].detail}`
  if ((sent.event_type === 'payment.cash_collected') !== (booking.payment_method === 'cash')) return 'The payment event does not match the payment method of the booking.'
  if (booking.payment_method !== 'cash' && (booking.id !== MOCK_CONFIRMED_BOOKING_ID || paymentState(booking) !== 'demo_confirmed')) {
    return `A digital payment can be simulated for ${MOCK_CONFIRMED_BOOKING_ID} only.`
  }
  return sent.payload.amount_centavos === terms.amounts.gross_fare_centavos ? null : 'The amount of the payment event differs from the booking fare. Nothing was recorded.'
}

/**
 * The event the administrator simulates for a trip. Everything comes from saved values that can no longer change,
 * so two tabs build the same event and the second one counts as a repeat.
 */
export function simulatedPaymentEvent(tripId: string, records: DemoRecords): SentPaymentEvent {
  const trip = find(records.trips, tripId, 'trip')
  const terms = termsOf(trip, records.bookings)
  if (typeof terms === 'string') throw blocked(SETTLEMENT_STATES[terms].detail)
  const { booking, amounts } = terms
  const cash = booking.payment_method === 'cash'
  const external = externalBookingId(booking.id)
  // Starting data can carry a confirmation time later on its first day, so the assignment time is the latest used.
  const confirmed = [booking.payment_confirmed_at ?? trip.assigned_at, trip.assigned_at].sort()[0]
  return {
    direction: 'inbound', source_team: 'team10', target_team: 'team9',
    event_type: cash ? 'payment.cash_collected' : 'payment.confirmed', schema_version: '1.0',
    correlation_id: `demo-correlation-${booking.id}`, idempotency_key: `t10-${cash ? 'cash' : 'pay'}-${booking.id}`,
    external_reference: external, occurred_at: cash ? trip.completed_at ?? trip.assigned_at : confirmed,
    payload: {
      external_booking_id: external, amount_centavos: amounts.gross_fare_centavos, currency: 'PHP',
      payment_reference: `DEMO-${cash ? 'CASH' : 'PAY'}-${booking.id}`,
    },
    simulated: true, provisional: cash,
  }
}

/**
 * Records a payment event and changes nothing else. Returns false for a repeat, which writes nothing. A key used
 * before with any other content, and a second, different payment for a booking, are refused.
 */
export function receivePaymentEvent(records: DemoRecords, value: unknown, now: Date): boolean {
  const sent = readSentEvent(value)
  if (Date.parse(sent.occurred_at) > now.getTime()) throw invalid('its time is in the future.')
  const { external_booking_id, amount_centavos, payment_reference } = sent.payload

  const sameKey = records.integrationEvents.find((event) => event.idempotency_key === sent.idempotency_key)
  if (sameKey) {
    if (isPaymentEvent(sameKey) && same(sentPart(sameKey), sent)) return false
    throw blocked('This idempotency key was already used with different content. Nothing was recorded.')
  }
  const received = records.integrationEvents.filter(isPaymentEvent)
  const earlier = received.find((event) => event.payload.external_booking_id === external_booking_id)
  if (earlier) {
    if (earlier.event_type === sent.event_type && earlier.payload.amount_centavos === amount_centavos && earlier.payload.payment_reference === payment_reference) return false
    throw blocked('A different payment event is already recorded for this booking. Nothing was recorded.')
  }
  if (received.some((event) => event.payload.payment_reference === payment_reference)) {
    throw blocked('This payment reference is already used for another booking. Nothing was recorded.')
  }
  const problem = eventProblem(sent, records)
  if (problem) throw blocked(problem)

  records.integrationEvents.push({ id: `event-${sent.idempotency_key}`, ...sent, status: 'received', created_at: now.toISOString() })
  return true
}

// ---- Settlement ----

/** Nothing is settled before its payment event was recorded here, not even when the clock of the computer went back. */
const isTooEarly = (settledAt: string, event: PaymentEvent) => Date.parse(settledAt) < Date.parse(event.created_at)

/** The records one settlement consists of. Also used to check saved ones, so a change here needs a new schema version. */
function settlementRecords(trip: Trip, { booking, bps, amounts }: Terms, event: PaymentEvent, at: string) {
  const id = `settlement-${trip.id}`
  const type = amounts.direction === 'credit' ? 'trip_credit' : 'cash_commission_debit'
  // No entry of zero is written. The settlement and the outbox still carry the exact amounts.
  const entry: Omit<WalletTransaction, 'balance_after_centavos' | 'description'> | null = amounts.change_centavos === 0 ? null : {
    id: `ledger-${id}`, driver_id: trip.driver_id, wallet_kind: amounts.wallet_kind, transaction_type: type, direction: amounts.direction,
    amount_centavos: amounts.change_centavos, trip_id: trip.id, created_at: at,
  }
  const { gross_fare_centavos, driver_net_share_centavos, platform_fee_centavos } = amounts
  const key = `trip-settlement-${trip.id}`
  const outbox: SettlementEvent = {
    id: `event-${key}`, direction: 'outbound', source_team: 'team9', target_team: 'team5', event_type: 'trip.settlement.posted', schema_version: '1.0',
    correlation_id: event.correlation_id, idempotency_key: key, external_reference: event.external_reference, occurred_at: at,
    payload: {
      trip_id: trip.id, booking_id: booking.id, external_booking_id: event.external_reference, driver_id: trip.driver_id,
      gross_fare_centavos, driver_net_share_centavos, platform_fee_centavos, payment_method: booking.payment_method, currency: 'PHP',
      wallet_transaction_id: entry?.id ?? null, settled_at: at, simulated: true,
    },
    simulated: true, provisional: false, status: 'queued', attempts: 0, created_at: at,
  }
  const settlement: TripSettlement = {
    id, trip_id: trip.id, booking_id: booking.id, driver_id: trip.driver_id, service_type: booking.service_type, payment_method: booking.payment_method,
    currency: 'PHP', driver_share_bps: bps, gross_fare_centavos, driver_net_share_centavos, platform_fee_centavos,
    wallet_transaction_id: entry?.id ?? null, payment_event_id: event.id, outbox_event_id: outbox.id, settled_at: at, settled_by: 'administrator', simulated: true,
  }
  return { settlement, entry, outbox }
}

/** Posts the settlement, ledger entry, balance and outbox event together, or changes nothing and says where the trip stands. */
export function postSettlement(records: DemoRecords, tripId: string, now: Date): { posted: boolean; state: SettlementState } {
  const trip = find(records.trips, tripId, 'trip')
  const { state, payment_event } = settlementStatus(trip, records)
  const terms = termsOf(trip, records.bookings)
  const wallet = records.driverWallets.find((candidate) => candidate.driver_id === trip.driver_id)
  if (state !== 'ready_to_settle' || typeof terms === 'string' || !payment_event || !wallet) return { posted: false, state }

  const at = now.toISOString()
  if (isTooEarly(at, payment_event)) {
    throw blocked("The trip was not settled: this computer's clock shows a time before the payment event was recorded. Check the clock, then try again.")
  }
  const { settlement, entry, outbox } = settlementRecords(trip, terms, payment_event, at)
  if (entry) {
    const signed = entry.direction === 'credit' ? entry.amount_centavos : -entry.amount_centavos
    const balance = balanceOf(wallet, entry.wallet_kind) + signed
    if (entry.wallet_kind === 'earned_payout') wallet.earned_payout_centavos = balance
    else wallet.prepaid_load_centavos = balance
    wallet.updated_at = at
    records.walletTransactions.push({ ...entry, balance_after_centavos: balance, description: `${LEDGER_TYPES[entry.transaction_type].label}. No money moved.` })
  }
  records.tripSettlements.push(settlement)
  records.integrationEvents.push(outbox)
  return { posted: true, state: 'settled' }
}

// ---- Consistency of saved records ----

const unique = (values: readonly unknown[]) => new Set(values).size === values.length

/** Each rule on its own. Exported for the tests: in complete records the event IDs follow from the keys, so one rule hides the other. */
export const eventsAreUnique = (events: readonly Pick<IntegrationEvent, 'id' | 'idempotency_key'>[]): boolean =>
  unique(events.map((event) => event.id)) && unique(events.map((event) => event.idempotency_key))

function isSavedPaymentEvent(event: PaymentEvent, records: DemoRecords): boolean {
  if (event.status !== 'received' || !isTime(event.created_at) || event.id !== `event-${event.idempotency_key}`) return false
  // It was recorded when it happened or later, as `receivePaymentEvent` requires.
  if (Date.parse(event.occurred_at) > Date.parse(event.created_at)) return false
  try {
    const sent = readSentEvent(sentPart(event))
    return eventProblem(sent, records) === null
  } catch { return false }
}

/**
 * True if the settlement, its ledger entry and its outbox event are exactly what its trip, booking, saved rate and payment
 * event give, and the outbox event stands after that payment event in the stored queue. The payment event is the one of the
 * booking, of which `settlementsAgree` allows one, and `isSavedPaymentEvent` checks that its type fits the payment method. A
 * settlement without a ledger entry agrees only if there was nothing to credit or deduct.
 */
function settlementAgrees(settlement: TripSettlement, records: DemoRecords): boolean {
  const trip = records.trips.find((candidate) => candidate.id === settlement.trip_id)
  const terms = trip && termsOf(trip, records.bookings)
  if (!trip || !terms || typeof terms === 'string' || !isTime(settlement.settled_at)) return false
  const event = paymentEventOf(terms.booking.id, records)
  if (!event || isTooEarly(settlement.settled_at, event)) return false
  const expected = settlementRecords(trip, terms, event, settlement.settled_at)
  const saved = records.walletTransactions.find((entry) => entry.id === expected.entry?.id)
  const outbox = records.integrationEvents.find((candidate) => candidate.id === expected.outbox.id)
  return same(settlement, expected.settlement) && outbox !== undefined && same(outbox, expected.outbox)
    && follows(records.integrationEvents, outbox, settlement.payment_event_id)
    && (expected.entry === null ? saved === undefined : saved !== undefined
      && same(saved, { ...expected.entry, balance_after_centavos: saved.balance_after_centavos, description: saved.description }))
}

/**
 * The Team 5 event of a settlement that can be relied on, or null. A settlement record is not enough: its trip, booking,
 * driver, payment event, ledger entry and Team 5 event must all be there and agree. Saved records that fail this are refused
 * as damaged before anything is asked, so this is a second check, at the moment a reversal is written.
 */
export function verifiedSettlement(settlement: TripSettlement, records: DemoRecords): SettlementEvent | null {
  const event = paymentEventOf(settlement.booking_id, records)
  if (!event || !isSavedPaymentEvent(event, records) || !records.drivers.some((driver) => driver.id === settlement.driver_id) || !settlementAgrees(settlement, records)) return null
  return settlementEventOf(settlement, records.integrationEvents) ?? null
}

/**
 * Every payment event fits its booking, and every settlement agrees with the records it came from. No trip entry or event
 * is left over. Balances are checked by `ledgerAgrees`, the entries of top-ups by `topUpsAgree`, and the entries and events
 * of corrections and reversals by `correctionsAgree` and `reversalsAgree`.
 */
export function settlementsAgree(records: DemoRecords): boolean {
  const { integrationEvents: events, tripSettlements: settlements, walletTransactions } = records
  if (!events.every(isObject) || !settlements.every(isObject)) return false
  const received = events.filter(isPaymentEvent)
  const ledger = walletTransactions.filter((entry) => LEDGER_TYPES[entry.transaction_type].owner === 'settlement')
  return eventsAreUnique(events)
    && received.every((event) => isSavedPaymentEvent(event, records))
    && unique(received.map((event) => event.payload.external_booking_id)) && unique(received.map((event) => event.payload.payment_reference))
    && unique(settlements.map((settlement) => settlement.trip_id))
    && events.length - received.length - events.filter(isAdjustmentEvent).length - events.filter(isReversalEvent).length === settlements.length
    && ledger.length === settlements.filter((settlement) => settlement.wallet_transaction_id !== null).length
    && settlements.every((settlement) => settlementAgrees(settlement, records))
}
