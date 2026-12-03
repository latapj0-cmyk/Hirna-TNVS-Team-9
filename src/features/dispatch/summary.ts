// The one definition of the dispatch counts, used by the dispatch board and the dashboard.
import { isOpenStatus, isUnassigned } from './rules.ts'
import type { BookingView, TripView } from './types.ts'

export type DispatchSummary = {
  /** New or queued bookings, any date. */
  unassigned: number
  /** Both depend on payment details, so they are null for a role that does not receive them. */
  ready: number | null
  held: number | null
  /** Assigned through in progress. */
  active: number
  needsReview: number
  completed: number
  cancelled: number
  noShow: number
  /** Completed trips with no usable completion date: counted as completed, never placed on a day. */
  undated: number
}

export const hasDate = (value: string | null): value is string => value !== null && !Number.isNaN(Date.parse(value))

export function summarizeDispatch(
  bookings: readonly Pick<BookingView, 'status' | 'blockers' | 'payment'>[],
  trips: readonly Pick<TripView, 'status' | 'review' | 'completed_at'>[],
  manage: boolean,
): DispatchSummary {
  const waiting = bookings.filter(isUnassigned)
  const active = trips.filter((trip) => isOpenStatus(trip.status))
  const completed = trips.filter((trip) => trip.status === 'completed')
  return {
    unassigned: waiting.length,
    ready: manage ? waiting.filter((booking) => booking.blockers.length === 0).length : null,
    held: manage ? waiting.filter((booking) => booking.payment === 'held').length : null,
    active: active.length,
    needsReview: active.filter((trip) => trip.review.length > 0).length,
    completed: completed.length,
    cancelled: trips.filter((trip) => trip.status === 'cancelled').length,
    noShow: trips.filter((trip) => trip.status === 'no_show').length,
    undated: completed.filter((trip) => !hasDate(trip.completed_at)).length,
  }
}
