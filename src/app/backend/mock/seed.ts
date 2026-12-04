// FICTIONAL starting records for drivers, vehicles, bookings, trips and wallets. No record describes a real
// person or vehicle; fares, service figures and opening balances are samples, not tariffs or policy. Dates
// are relative to the day of seeding.
import type { Booking, Trip, TripEvent } from '../../../features/dispatch/types.ts'
import type { Driver } from '../../../features/drivers/types.ts'
import type { Vehicle } from '../../../features/fleet/types.ts'
import { VEHICLE_DOCUMENT_TYPES } from '../../../features/fleet/rules.ts'
import type { DocumentRecord } from '../../../lib/compliance.ts'
import type { BookingStatus, DocumentType, DriverStatus, PaymentMethod, ServiceType, TripStatus, VehicleStatus } from '../../../types/database.ts'
import { addDays, manilaDate, manilaDayStartIso } from '../../../utils/datetime.ts'
import { driverEligibility } from '../../../features/drivers/rules.ts'
import { currentShareRule, DEFAULT_SHARE_BPS, SERVICE_TYPES, WALLET_KINDS } from '../../../features/wallet/rules.ts'
import type { DriverWallet, FareSplitRule, IntegrationEvent, SettlementReversal, TripSettlement, WalletCorrection, WalletSetup, WalletTopUp, WalletTransaction } from '../../../features/wallet/types.ts'

/** The one digital booking with a MOCK payment confirmation: seed data only, no payment exists. */
export const MOCK_CONFIRMED_BOOKING_ID = 'demo-booking-10'

/** Everything version 2 held. Its trips had no `driver_share_bps`. */
export type Operations = { drivers: Driver[]; vehicles: Vehicle[]; bookings: Booking[]; trips: Trip[]; tripEvents: TripEvent[] }
export type WalletRecords = { walletSetup: WalletSetup; fareSplitRules: FareSplitRule[]; driverWallets: DriverWallet[]; walletTransactions: WalletTransaction[] }
/** Added in version 4. Both lists start empty: no settlement or event is ever made up for an existing trip. */
export type SettlementRecords = { tripSettlements: TripSettlement[]; integrationEvents: IntegrationEvent[] }
/** Added in version 5, empty: no top-up is ever made up for an existing driver. */
export type TopUpRecords = { walletTopUps: WalletTopUp[] }
/** Added in version 6, empty. */
export type CorrectionRecords = { walletCorrections: WalletCorrection[] }
/** Added in version 7, empty. */
export type ReversalRecords = { settlementReversals: SettlementReversal[] }
export type DemoRecords = Operations & WalletRecords & SettlementRecords & TopUpRecords & CorrectionRecords & ReversalRecords

const OPENING_EARNED = 250_000
const OPENING_LOAD = 80_000
/** This driver starts with ₱20 of load, too little for the commission on most cash trips, for testing. */
const LOW_LOAD_DRIVER_ID = 'demo-driver-6'
const LOW_LOAD = 2_000
const SEEDED_DRIVER = /^demo-driver-([1-9]|[12]\d|30)$/
const range = (count: number): number[] => Array.from({ length: count }, (_, index) => index + 1)
const pad = (n: number) => String(n).padStart(3, '0')

export const emptyWallet = (driverId: string, at: string): DriverWallet =>
  ({ driver_id: driverId, earned_payout_centavos: 0, prepaid_load_centavos: 0, currency: 'PHP', updated_at: at })

/**
 * The starting rates, and a wallet for every driver. Seeded demo drivers who are eligible for dispatch on
 * the Manila date of `now` get FICTIONAL opening balances, recorded as ledger entries; every other driver
 * starts at zero. Runs once, when records are first created or upgraded, and is never repeated.
 */
export function startWallets(drivers: readonly Driver[], now: Date, origin: Pick<WalletSetup, 'source' | 'from_version' | 'backup_key'>): WalletRecords {
  const at = now.toISOString()
  const reference = manilaDate(now)
  const granted = drivers.filter((driver) => SEEDED_DRIVER.test(driver.id) && driverEligibility(driver, reference).result === 'met').map((driver) => driver.id)
  const opening = (driverId: string, kind: WalletTransaction['wallet_kind']) =>
    !granted.includes(driverId) ? 0 : kind === 'earned_payout' ? OPENING_EARNED : driverId === LOW_LOAD_DRIVER_ID ? LOW_LOAD : OPENING_LOAD
  return {
    walletSetup: { ...origin, created_at: at, eligibility_reference_date: reference, opening_balance_driver_ids: granted },
    fareSplitRules: SERVICE_TYPES.map((service_type) => ({
      id: `demo-rate-${service_type}`, service_type, driver_share_bps: DEFAULT_SHARE_BPS[service_type],
      // New demo data has trips assigned earlier on its first day.
      effective_from: origin.source === 'seed' ? manilaDayStartIso(reference) : at, effective_until: null, is_active: true, changed_by: 'demo_default',
    })),
    driverWallets: drivers.map(({ id }) => ({
      ...emptyWallet(id, at), earned_payout_centavos: opening(id, 'earned_payout'), prepaid_load_centavos: opening(id, 'prepaid_load'),
    })),
    walletTransactions: granted.flatMap((driver_id) => WALLET_KINDS.map((wallet_kind) => ({
      id: `opening-${driver_id}-${wallet_kind}`, driver_id, wallet_kind, transaction_type: 'opening_balance', direction: 'credit',
      amount_centavos: opening(driver_id, wallet_kind), balance_after_centavos: opening(driver_id, wallet_kind),
      trip_id: null, description: 'Fictional demo starting balance. Not trip earnings.', created_at: at,
    }))),
  }
}

/** New demo data. Open trips get the rate an assignment would save; closed ones have no booking and get none. */
export function seedRecords(now: Date): DemoRecords {
  const operations = seedOperations(now)
  const wallets = startWallets(operations.drivers, now, { source: 'seed', from_version: null, backup_key: null })
  const trips = operations.trips.map((trip) => {
    const booking = operations.bookings.find((candidate) => candidate.id === trip.booking_id)
    return booking ? { ...trip, driver_share_bps: currentShareRule(wallets.fareSplitRules, booking.service_type)?.driver_share_bps ?? null } : trip
  })
  return { ...operations, trips, ...wallets, tripSettlements: [], integrationEvents: [], walletTopUps: [], walletCorrections: [], settlementReversals: [] }
}

export function seedOperations(now: Date): Operations {
  const today = manilaDate(now)
  const date = (offset: number) => addDays(today, offset)
  const at = (offset: number, hour: number) => new Date(Date.parse(manilaDayStartIso(date(offset))) + hour * 3_600_000).toISOString()
  const doc = (type: DocumentType, number: string, expiresIn: number, is_verified = true): DocumentRecord => ({
    document_type: type, document_number: number, issued_at: date(-200), valid_until: date(expiresIn), is_verified,
  })

  // Variations that exercise each eligibility result. Drivers 3-5 are on the open trips.
  const statuses: Partial<Record<number, DriverStatus>> = { 7: 'pending', 10: 'suspended', 11: 'inactive', 12: 'disqualified' }
  const drivers: Driver[] = range(30).map((n) => ({
    id: `demo-driver-${n}`, driver_code: `DEMO-D${pad(n)}`, first_name: 'Demo', middle_name: null, last_name: `Driver ${n}`,
    mobile_number: null, email: null, lto_license_number: `DEMO-LIC-${pad(n)}`, lto_dl_codes: [],
    license_valid_until: date(n === 1 ? -6 : n === 2 ? 12 : 200 + n * 10),
    ltfrb_accreditation_number: `DEMO-ACC-${pad(n)}`, status: statuses[n] ?? 'qualified', notes: null,
    created_at: at(-120 + n, 9), updated_at: at(-120 + n, 9),
    documents: [
      doc('ltfrb_driver_accreditation', `DEMO-ACC-${pad(n)}`, 400),
      doc('nbi_clearance', `DEMO-NBI-${pad(n)}`, 300, n !== 9),
      ...(n === 8 ? [] : [doc('drug_test', `DEMO-DT-${pad(n)}`, 150)]),
    ],
  }))

  const statusOf: Partial<Record<number, VehicleStatus>> = { 4: 'assigned', 5: 'on_trip', 6: 'on_trip', 7: 'grounded', 8: 'maintenance', 9: 'inactive' }
  const odometers = [24_600, 25_400, 21_800, 18_200, 30_150, 12_900, 41_300, 27_050, 52_700]
  const vehicles: Vehicle[] = odometers.map((km, index) => {
    const n = index + 1
    return {
      id: `demo-vehicle-${n}`, vehicle_code: `DEMO-V${pad(n)}`, plate_number: `DEMO ${pad(n)}`, make: 'Sample',
      model: n % 2 ? 'Sedan' : 'MPV', model_year: 2020 + (n % 4), vehicle_class: n % 2 ? 'Sedan' : 'MPV',
      service_tier: n % 2 ? 'standard' : 'premium', seating_capacity: n % 2 ? 4 : 7, ownership_type: 'operator_owned',
      status: statusOf[n] ?? 'available', current_odometer_km: km, notes: null,
      service_interval_km: 5000, last_service_odometer_km: 20_000, last_service_at: at(-90, 9),
      service_config_verified_at: n <= 3 ? at(-80, 9) : null,
      // Vehicle 2 has a document expiring soon; vehicle 3 has no MVIR record.
      documents: VEHICLE_DOCUMENT_TYPES.filter((type) => !(n === 3 && type === 'mvir'))
        .map((type) => doc(type, `DEMO-${type.toUpperCase()}-${pad(n)}`, n === 2 && type === 'pami_ctpl' ? 21 : 300)),
      maintenance: n === 5 ? [{
        id: 'demo-service-1', service_type: 'Sample preventive service', service_category: 'preventive', performed_at: at(-40, 10),
        odometer_km: 29_000, next_service_due_km: 34_000, notes: null, is_verified: true, verification_evidence: 'DEMO-EVIDENCE-001',
      }] : [],
      odometer_logs: [],
      created_at: at(-150 + n, 9), updated_at: at(-150 + n, 9),
    }
  })

  // Bookings 1-3 belong to the open trips. 4-5 (cash) and 10 wait for dispatch, 6-7 are held for payment
  // and 8-9 are display-only. The payment confirmation on booking 10 is MOCK DATA: no payment was made,
  // received or verified, and nothing talks to Team 10.
  const bookingSeeds: [BookingStatus, ServiceType, PaymentMethod][] = [
    ['assigned', 'city_ride', 'cash'], ['assigned', 'airport_transfer', 'cash'], ['assigned', 'city_ride', 'cash'],
    ['new', 'city_ride', 'cash'], ['queued', 'airport_transfer', 'cash'], ['new', 'city_ride', 'gcash'], ['queued', 'airport_transfer', 'card'],
    ['cancelled', 'city_ride', 'cash'], ['expired', 'airport_transfer', 'cash'], ['new', 'city_ride', 'gcash'],
  ]
  const bookings: Booking[] = bookingSeeds.map(([status, service_type, payment_method], index) => ({
    id: `demo-booking-${index + 1}`, status, service_type, payment_method,
    payment_confirmed_at: `demo-booking-${index + 1}` === MOCK_CONFIRMED_BOOKING_ID ? at(0, index) : null,
    pickup_label: `Demo pickup ${index + 1}`, dropoff_label: `Demo drop-off ${index + 1}`,
    quoted_fare: 100 + index * 20, currency: 'PHP', requested_at: at(0, index),
  }))

  const path: TripStatus[] = ['assigned', 'driver_en_route', 'arrived', 'passenger_onboard', 'in_progress']
  const tripEvents: TripEvent[] = []
  const open: Trip[] = (['driver_en_route', 'passenger_onboard', 'in_progress'] as const).map((status, index) => {
    const id = `demo-trip-${index + 1}`
    path.slice(0, path.indexOf(status) + 1).forEach((to, step) => tripEvents.push({
      id: `${id}-event-${step + 1}`, trip_id: id, from_status: step ? path[step - 1] : null, to_status: to,
      note: 'Sample event', changed_by: 'operational_dispatcher', created_at: at(0, index + step / 10),
    }))
    return {
      id, status, booking_id: bookings[index].id, assigned_at: at(0, index),
      driver_id: `demo-driver-${index + 3}`, vehicle_id: `demo-vehicle-${index + 4}`,
      pickup_label: bookings[index].pickup_label, dropoff_label: bookings[index].dropoff_label,
      started_at: status === 'driver_en_route' ? null : at(0, index + 0.3), completed_at: null,
      start_odometer_km: odometers[index + 3], end_odometer_km: null, driver_share_bps: null,
    }
  })

  // Closed trips: these drivers and vehicles have history and so cannot be deleted. They stand for records
  // without a booking, readings or events, as migrated ones are.
  const past = ([[1, 2, 'completed'], [6, 1, 'completed'], [13, 1, 'cancelled']] as const).map(([driver, vehicle, status], index): Trip => ({
    id: `demo-past-trip-${index + 1}`, status, assigned_at: at(-10 - index, 8),
    driver_id: `demo-driver-${driver}`, vehicle_id: `demo-vehicle-${vehicle}`,
    pickup_label: `Demo past pickup ${index + 1}`, dropoff_label: `Demo past drop-off ${index + 1}`,
    booking_id: null, started_at: null, completed_at: null, start_odometer_km: null, end_odometer_km: null, driver_share_bps: null,
  }))

  return { drivers, vehicles, bookings, trips: [...open, ...past], tripEvents }
}
