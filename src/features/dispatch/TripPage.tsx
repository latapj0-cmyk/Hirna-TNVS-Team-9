import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useParams } from 'react-router'
import { useProfile } from '../../app/authContext.ts'
import { useBackend } from '../../app/backend/backendContext.ts'
import { Button } from '../../components/ui/Button.tsx'
import { Card } from '../../components/ui/Card.tsx'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.tsx'
import { TextAreaField, TextField } from '../../components/ui/Field.tsx'
import { PageHeader } from '../../components/ui/PageHeader.tsx'
import { StatusBadge } from '../../components/ui/StatusBadge.tsx'
import { useAsync } from '../../hooks/useAsync.ts'
import { can } from '../../lib/permissions/permissions.ts'
import { RecordsError } from '../../lib/records.ts'
import type { TripStatus } from '../../types/database.ts'
import { formatDateTime } from '../../utils/datetime.ts'
import { humanize } from '../../utils/format.ts'
import { Details, FormError, LoadState, NotFound } from '../records/shared.tsx'
import { ReviewWarning, Timeline } from './components.tsx'
import { ADVANCE_LABELS, driverName, odometer, paymentItems, route, tripStatusTone } from './labels.ts'
import { CANCELLABLE_STATUSES, isOpenStatus, NEXT_STATUS } from './rules.ts'
import type { AdvanceStatus, TripDetail } from './types.ts'

const SEQUENCE: readonly TripStatus[] = ['assigned', 'driver_en_route', 'arrived', 'passenger_onboard', 'in_progress', 'completed']

/** Where an open or completed trip stands. Cancelled and no-show trips are shown by their badge and history. */
function Progress({ status }: { status: TripStatus }) {
  const at = SEQUENCE.indexOf(status)
  if (at < 0) return null
  return (
    <ol aria-label="Trip progress" className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
      {SEQUENCE.map((step, index) => (
        <li
          key={step} aria-current={index === at ? 'step' : undefined}
          className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium ${index === at ? 'border-slate-900 bg-slate-900 text-white' : index < at ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-slate-200 bg-white text-slate-500'}`}
        >
          {index + 1}. {humanize(step)}{index < at && <span className="sr-only"> (done)</span>}
        </li>
      ))}
    </ol>
  )
}

/** Longer than a usual double-click interval. */
const SETTLE_MS = 700

const message = (cause: unknown) => (cause instanceof Error ? cause.message : 'The change was not saved.')

export function TripPage() {
  const { id = '' } = useParams()
  const repository = useBackend().records?.dispatch
  const manage = can(useProfile().role, 'dispatch.manage')
  const { data, error, loading, reload } = useAsync(`trip-${id}`, () => repository!.getTrip(id))
  const [failure, setFailure] = useState<string | null>(null)

  if (error || data === undefined) return <LoadState loading={loading} error={error} hasData={false} onRetry={reload} />
  if (data === null) return <NotFound what="Trip" to="/dispatch" />
  const { booking } = data

  return (
    <>
      <PageHeader
        title={route(data)}
        description="Trip details"
        breadcrumbs={[{ label: 'Dashboard', to: '/dashboard' }, { label: 'Dispatch & Trip Management', to: '/dispatch' }, ...(isOpenStatus(data.status) ? [] : [{ label: 'Trip history', to: '/dispatch/history' }]), { label: 'Trip' }]}
        action={<Button variant="secondary" onClick={reload} disabled={loading}>Refresh</Button>}
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <StatusBadge tone={tripStatusTone(data.status)} label={humanize(data.status)} />
        {data.review.length > 0 && <StatusBadge tone="bad" label="Needs administrative review" />}
      </div>
      <Progress status={data.status} />
      <ReviewWarning reasons={data.review} />
      {failure && <div className="mb-4"><FormError message={failure} /></div>}

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,65fr)_minmax(0,35fr)]">
        <div className="min-w-0 space-y-4">
          {manage && isOpenStatus(data.status) && <Actions key={data.status} trip={data} loading={loading} onFailure={setFailure} onChanged={reload} />}
          {!manage && <p className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">Read-only view. Notes, reasons and payment details are not shown to your role.</p>}

          <Card title="Trip details">
            <Details items={[
              ['Driver', `${data.driver.driver_code} · ${driverName(data.driver)}`],
              ['Vehicle', `${data.vehicle.vehicle_code} · ${data.vehicle.plate_number} · ${data.vehicle.make} ${data.vehicle.model}`],
              ['Assigned', formatDateTime(data.assigned_at)],
              ['Started', data.started_at && formatDateTime(data.started_at)],
              ['Completed', data.completed_at && formatDateTime(data.completed_at)],
              ['Start odometer', odometer(data.start_odometer_km)],
              ['End odometer', odometer(data.end_odometer_km)],
              ['Pickup', data.pickup_label],
              ['Drop-off', data.dropoff_label],
            ]} />
          </Card>

          <Card title="Booking">
            {booking ? (
              <Details items={[
                ['Booking status', humanize(booking.status)],
                ['Service', humanize(booking.service_type)],
                ...paymentItems(booking),
              ]} />
            ) : <p className="text-sm text-slate-500">No booking is linked to this trip. It was saved before bookings were recorded, and none has been reconstructed.</p>}
          </Card>
        </div>

        <Card title="Event history" description="In the order recorded">
          <Timeline events={data.events} />
        </Card>
      </div>
    </>
  )
}

/** The one next step, plus cancellation and no-show before boarding. Remounted whenever the status changes. */
function Actions({ trip, loading, onFailure, onChanged }: {
  trip: TripDetail; loading: boolean; onFailure: (message: string | null) => void; onChanged: () => void
}) {
  const repository = useBackend().records!.dispatch
  const [busy, setBusy] = useState(false)
  // Disabling waits for a re-render; this refuses a second submission immediately.
  const sending = useRef(false)
  const [closing, setClosing] = useState<'cancelled' | 'no_show' | null>(null)
  const [reason, setReason] = useState('')
  const [reasonError, setReasonError] = useState<string | undefined>()
  const [end, setEnd] = useState('')
  const [endError, setEndError] = useState<string | undefined>()
  const [confirming, setConfirming] = useState(false)
  // A new status puts the next step's button where the last one was, so a double click could take two
  // steps. The buttons stay disabled for a moment each time they appear.
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [])
  const next = NEXT_STATUS[trip.status]
  const waiting = busy || loading || !settled
  const endKm = end.trim() === '' ? null : Number(end)

  /** Runs one change, then reloads. Field errors stay beside their field. */
  function run(change: () => Promise<void>, onFieldError?: (field: Record<string, string>) => boolean) {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    onFailure(null)
    void change().then(
      () => { sending.current = false; setBusy(false); setClosing(null); setConfirming(false); onChanged() },
      (cause: unknown) => {
        sending.current = false
        setBusy(false)
        setConfirming(false)
        if (cause instanceof RecordsError && onFieldError?.(cause.fields)) return
        setClosing(null)
        onFailure(message(cause))
        onChanged()
      },
    )
  }

  function askToComplete(event: FormEvent) {
    event.preventDefault()
    setEndError(undefined)
    if (endKm === null) setEndError('Enter the end odometer reading.')
    else setConfirming(true)
  }

  const floor = trip.start_odometer_km ?? trip.vehicle.current_odometer_km

  return (
    <Card title="Next step">
      {next && next !== 'completed' && (
        <Button disabled={waiting} onClick={() => run(() => repository.advance(trip.id, next as AdvanceStatus))}>
          {ADVANCE_LABELS[next as AdvanceStatus]}
        </Button>
      )}

      {next === 'completed' && (
        <form noValidate onSubmit={askToComplete} className="space-y-3">
          <TextField
            label="End odometer reading (km)" type="number" inputMode="decimal" min={floor} step="any" value={end} error={endError}
            hint={trip.start_odometer_km !== null
              ? `Starting reading: ${odometer(trip.start_odometer_km)}. The end reading cannot be lower.`
              : `The starting reading is unavailable. The end reading cannot be below the vehicle's recorded ${odometer(trip.vehicle.current_odometer_km)}.`}
            onChange={(event) => { setEnd(event.target.value); setEndError(undefined) }}
          />
          <Button type="submit" disabled={waiting}>Complete trip</Button>
        </form>
      )}

      {CANCELLABLE_STATUSES.includes(trip.status) && (
        <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-200 pt-4">
          {(['cancelled', 'no_show'] as const).map((outcome) => (
            <Button key={outcome} variant="secondary" className="!text-rose-700" disabled={waiting} onClick={() => { setReason(''); setReasonError(undefined); onFailure(null); setClosing(outcome) }}>
              {outcome === 'cancelled' ? 'Cancel trip' : 'Record no-show'}
            </Button>
          ))}
        </div>
      )}

      {closing && (
        <ConfirmDialog
          title={closing === 'cancelled' ? 'Cancel this trip?' : 'Record a no-show?'}
          confirmLabel={closing === 'cancelled' ? 'Confirm cancellation' : 'Confirm no-show'}
          busy={busy}
          onCancel={() => setClosing(null)}
          onConfirm={() => run(() => repository.close(trip.id, closing, reason), (fields) => { setReasonError(fields.reason); return Boolean(fields.reason) })}
        >
          <p className="mb-3">The booking becomes cancelled and the trip cannot be reopened. The driver is freed and the vehicle is released.</p>
          <TextAreaField
            label="Reason (required)" value={reason} error={reasonError} hint="Do not enter passenger names or contact details."
            onChange={(event) => { setReason(event.target.value); setReasonError(undefined) }}
          />
        </ConfirmDialog>
      )}

      {confirming && (
        <ConfirmDialog
          title="Complete this trip?" confirmLabel="Confirm completion" tone="primary" busy={busy} onCancel={() => setConfirming(false)}
          onConfirm={() => run(() => repository.complete(trip.id, endKm), (fields) => { setEndError(fields.end_odometer_km); return Boolean(fields.end_odometer_km) })}
        >
          <Details items={[['Start odometer', odometer(trip.start_odometer_km)], ['End odometer', odometer(endKm)]]} />
          <p className="mt-3">The vehicle is released. If its documents are not all current and verified, it goes to maintenance instead. No fare is settled and no earnings change.</p>
        </ConfirmDialog>
      )}
    </Card>
  )
}
