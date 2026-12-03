// Pieces shared by the dispatch screens.
import type { ReactNode, RefObject } from 'react'
import { Card } from '../../components/ui/Card.tsx'
import { StatusBadge } from '../../components/ui/StatusBadge.tsx'
import { ROLE_LABELS } from '../../lib/permissions/permissions.ts'
import { formatDateTime } from '../../utils/datetime.ts'
import { humanize } from '../../utils/format.ts'
import { Details, LinkButton } from '../records/shared.tsx'
import { bookingStatusTone, driverName, odometer, PAYMENT_SHORT, PAYMENT_TONES, paymentItems, route, tripStatusTone } from './labels.ts'
import type { BookingView, TripDetail, TripView } from './types.ts'

export function MasterDetail({ children, inspector, detail }: { children: ReactNode; inspector: RefObject<HTMLDivElement | null>; detail: ReactNode }) {
  return (
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,65fr)_minmax(0,35fr)]">
      <div className="min-w-0 space-y-4">{children}</div>
      <div ref={inspector} className="min-w-0 xl:sticky xl:top-4">{detail}</div>
    </div>
  )
}

export function TableSection({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card">
      <header className="border-b border-slate-200 px-4 py-3">
        <h2 className="text-sm font-semibold">{title}</h2>
        <p className="text-xs text-slate-500">{description}</p>
      </header>
      {children}
    </section>
  )
}

export function ReviewWarning({ reasons }: { reasons: string[] }) {
  if (reasons.length === 0) return null
  return (
    <div role="alert" className="mb-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
      <p className="font-semibold">Needs administrative review</p>
      <ul className="list-disc pl-5">{reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
      <p className="mt-1">The trip has not been changed or ended. What to do about it has not been decided.</p>
    </div>
  )
}

export function PaymentBadge({ booking }: { booking: Pick<BookingView, 'payment'> }) {
  if (booking.payment === null) return null
  return <StatusBadge tone={PAYMENT_TONES[booking.payment]} label={PAYMENT_SHORT[booking.payment]} />
}

export function BookingDetails({ booking }: { booking: BookingView }) {
  return (
    <Details items={[
      ['Service', humanize(booking.service_type)],
      ['Requested', formatDateTime(booking.requested_at)],
      ['Pickup', booking.pickup_label],
      ['Drop-off', booking.dropoff_label],
      ...(booking.payment_method === null ? [] : [['Payment method', booking.payment_method === 'gcash' ? 'GCash' : humanize(booking.payment_method)] as [string, ReactNode]]),
      ...paymentItems(booking),
    ]} />
  )
}

export function BookingSummary({ booking, onClear }: { booking: BookingView; onClear: () => void }) {
  return (
    <Card title="Selected booking" description={route(booking)} action={<CloseButton onClick={onClear} />}>
      <div className="mb-3 flex flex-wrap gap-2">
        <StatusBadge tone={bookingStatusTone(booking.status)} label={humanize(booking.status)} />
        <PaymentBadge booking={booking} />
      </div>
      <BookingDetails booking={booking} />
      <div className="mt-4"><LinkButton to={`/dispatch/bookings/${booking.id}`}>Open booking</LinkButton></div>
    </Card>
  )
}

export function TripSummary({ trip, onClear }: { trip: TripView; onClear: () => void }) {
  return (
    <Card title="Selected trip" description={route(trip)} action={<CloseButton onClick={onClear} />}>
      <div className="mb-3 flex flex-wrap gap-2">
        <StatusBadge tone={tripStatusTone(trip.status)} label={humanize(trip.status)} />
        {trip.review.length > 0 && <StatusBadge tone="bad" label="Needs administrative review" />}
      </div>
      <Details items={[
        ['Driver', `${trip.driver.driver_code} · ${driverName(trip.driver)}`],
        ['Vehicle', `${trip.vehicle.vehicle_code} · ${trip.vehicle.plate_number}`],
        ['Assigned', formatDateTime(trip.assigned_at)],
        ['Start odometer', odometer(trip.start_odometer_km)],
      ]} />
      <div className="mt-4"><LinkButton to={`/dispatch/trips/${trip.id}`}>Open trip</LinkButton></div>
    </Card>
  )
}

export function NothingSelected({ what }: { what: string }) {
  return (
    <Card title="Summary">
      <p className="text-sm text-slate-500">Select {what} to see its summary here.</p>
    </Card>
  )
}

function CloseButton({ onClick }: { onClick: () => void }) {
  return <button type="button" onClick={onClick} className="rounded text-xs font-medium text-blue-700 hover:underline">Clear selection</button>
}

/** Events in the order they were recorded. Nothing is reconstructed for trips saved without them. */
export function Timeline({ events }: { events: TripDetail['events'] }) {
  if (events.length === 0) {
    return <p className="text-sm text-slate-500">No events were recorded for this trip. It was saved before event history existed, and nothing has been reconstructed.</p>
  }
  return (
    <>
      {events[0].from_status !== null && <p className="mb-3 text-xs text-slate-500">Events before the first one below were not recorded.</p>}
      <ol className="space-y-4 border-l-2 border-slate-200 pl-4">
        {events.map((event) => (
          <li key={event.id} className="relative">
            <span aria-hidden="true" className="absolute top-1 -left-[1.4rem] size-2.5 rounded-full bg-slate-400 ring-4 ring-white" />
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone={tripStatusTone(event.to_status)} label={humanize(event.to_status)} />
              <time dateTime={event.created_at} className="text-xs text-slate-500">{formatDateTime(event.created_at)}</time>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {event.from_status ? `From ${humanize(event.from_status).toLowerCase()}` : 'Assignment'} · {ROLE_LABELS[event.changed_by]}
            </p>
            {event.note && <p className="mt-1 text-sm break-words text-slate-800">{event.note}</p>}
            {event.note_withheld && <p className="mt-1 text-sm text-slate-500">A reason was recorded. It is not shown to your role.</p>}
          </li>
        ))}
      </ol>
    </>
  )
}
