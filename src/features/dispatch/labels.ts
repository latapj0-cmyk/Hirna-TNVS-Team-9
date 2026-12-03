// Wording and badge colours for bookings and trips.
import type { Tone } from '../../components/ui/StatusBadge.tsx'
import type { BookingStatus, TripStatus } from '../../types/database.ts'
import { formatNumber, formatPhp } from '../../utils/format.ts'
import { PAYMENT_STATE_LABELS, type PaymentState } from './rules.ts'
import type { AdvanceStatus, BookingView } from './types.ts'

export const tripStatusTone = (status: TripStatus): Tone =>
  status === 'cancelled' || status === 'no_show' ? 'bad' : status === 'completed' ? 'neutral' : 'good'

export const bookingStatusTone = (status: BookingStatus): Tone =>
  status === 'new' || status === 'queued' ? 'warn' : status === 'assigned' ? 'good' : 'bad'

/** The booking or trip status behind a table cell that shows its label. */
export const statusFromLabel = (label: string): string => label.toLowerCase().replaceAll(' ', '_')

export const PAYMENT_SHORT: Record<PaymentState, string> = { cash: 'Cash', held: 'On hold', demo_confirmed: 'Mock confirmed' }
export const PAYMENT_TONES: Record<PaymentState, Tone> = { cash: 'neutral', held: 'bad', demo_confirmed: 'warn' }

export const ADVANCE_LABELS: Record<AdvanceStatus, string> = {
  driver_en_route: 'Mark driver en route', arrived: 'Mark driver arrived',
  passenger_onboard: 'Mark passenger on board', in_progress: 'Start trip',
}

export const odometer = (km: number | null): string | null => (km === null ? null : `${formatNumber(km)} km`)

export const driverName = (driver: { first_name: string; last_name: string }): string => `${driver.first_name} ${driver.last_name}`

export const route = (record: { pickup_label: string; dropoff_label: string }): string => `${record.pickup_label} → ${record.dropoff_label}`

/** Detail rows for payment; none for a role that does not receive payment details. */
export function paymentItems({ quoted_fare, payment }: Pick<BookingView, 'quoted_fare' | 'payment'>): [string, string][] {
  return quoted_fare === null || payment === null ? [] : [
    ['Quoted fare (read-only)', formatPhp(quoted_fare)],
    ['Payment state', PAYMENT_STATE_LABELS[payment]],
  ]
}
