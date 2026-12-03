import { useRef, useState, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router'
import { useProfile } from '../../app/authContext.ts'
import { useBackend } from '../../app/backend/backendContext.ts'
import { Button } from '../../components/ui/Button.tsx'
import { Card } from '../../components/ui/Card.tsx'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.tsx'
import { SearchField } from '../../components/ui/Field.tsx'
import { PageHeader } from '../../components/ui/PageHeader.tsx'
import { EmptyState } from '../../components/ui/StateViews.tsx'
import { StatusBadge } from '../../components/ui/StatusBadge.tsx'
import { useAsync } from '../../hooks/useAsync.ts'
import { can } from '../../lib/permissions/permissions.ts'
import { RecordsError } from '../../lib/records.ts'
import { humanize } from '../../utils/format.ts'
import { ELIGIBILITY_LABELS } from '../drivers/rules.ts'
import { COMPLIANCE_LABELS } from '../fleet/rules.ts'
import { Details, FormError, LinkButton, LoadState, NotFound } from '../records/shared.tsx'
import { OUTCOME_TONES } from '../records/tones.ts'
import { BookingDetails, PaymentBadge } from './components.tsx'
import { bookingStatusTone, driverName, paymentItems, route } from './labels.ts'
import { PAYMENT_STATE_LABELS } from './rules.ts'

type Option = { id: string; title: string; subtitle: string; badges: ReactNode; blockers: string[] }

/** Radio list with search. Options that cannot be assigned stay visible, with every reason. */
function OptionList({ title, name, options, selected, onSelect }: {
  title: string; name: string; options: Option[]; selected: string | null; onSelect: (id: string) => void
}) {
  const [search, setSearch] = useState('')
  const [showAll, setShowAll] = useState(false)
  const available = options.filter((option) => option.blockers.length === 0)
  const shown = (showAll ? options : available)
    .filter((option) => `${option.title} ${option.subtitle}`.toLowerCase().includes(search.trim().toLowerCase()))

  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-sm font-semibold">{title}</legend>
      <p className="mb-2 text-xs text-slate-500">{available.length} of {options.length} can be assigned.</p>
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <SearchField label={`Search ${title.toLowerCase()}`} value={search} onChange={setSearch} />
        <label className="flex items-center gap-2 text-xs text-slate-600">
          <input type="checkbox" checked={showAll} onChange={(event) => setShowAll(event.target.checked)} />
          Show unavailable, with reasons
        </label>
      </div>
      {shown.length === 0 ? <EmptyState message={available.length === 0 && !showAll ? 'None can be assigned right now. Show unavailable entries to see why.' : 'No entries match your search.'} /> : (
        <ul className="max-h-80 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
          {shown.map((option) => {
            const blocked = option.blockers.length > 0
            return (
              <li key={option.id} className={selected === option.id ? 'bg-blue-50' : blocked ? 'bg-slate-50' : ''}>
                <label className={`flex gap-2.5 p-2.5 ${blocked ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
                  <input type="radio" name={name} className="mt-1" disabled={blocked} checked={selected === option.id} onChange={() => onSelect(option.id)} />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-medium text-slate-900">{option.title}</span>
                      <span className="flex flex-wrap gap-1.5">{option.badges}</span>
                    </span>
                    <span className="block text-xs text-slate-500">{option.subtitle}</span>
                    {blocked && <span className="mt-1 block text-xs text-rose-800">{option.blockers.join(' · ')}</span>}
                  </span>
                </label>
              </li>
            )
          })}
        </ul>
      )}
    </fieldset>
  )
}

export function BookingPage() {
  const { id = '' } = useParams()
  const repository = useBackend().records?.dispatch
  const manage = can(useProfile().role, 'dispatch.manage')
  const navigate = useNavigate()
  const { data, error, loading, reload } = useAsync(`booking-${id}`, async () => {
    const booking = await repository!.getBooking(id)
    const options = booking && manage && booking.blockers.length === 0 ? await repository!.assignmentOptions(id) : null
    return { booking, options }
  })
  const [chosenDriver, setDriver] = useState<string | null>(null)
  const [chosenVehicle, setVehicle] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const [failure, setFailure] = useState<string | null>(null)

  if (error || data === undefined) return <LoadState loading={loading} error={error} hasData={false} onRetry={reload} />
  const { booking, options } = data
  if (booking === null) return <NotFound what="Booking" to="/dispatch" />

  // A reload can make an earlier choice unavailable; it then no longer counts as chosen.
  const driver = options?.drivers.find((option) => option.id === chosenDriver && option.blockers.length === 0)
  const vehicle = options?.vehicles.find((option) => option.id === chosenVehicle && option.blockers.length === 0)

  function assign() {
    if (!driver || !vehicle || sending.current) return
    sending.current = true
    setBusy(true)
    void repository!.assign(id, driver.id, vehicle.id).then(
      (tripId) => void navigate(`/dispatch/trips/${tripId}`),
      (cause: unknown) => {
        sending.current = false
        setBusy(false)
        setAsking(false)
        const reasons = cause instanceof RecordsError ? Object.entries(cause.fields).map(([field, reason]) => `${humanize(field)}: ${reason}`) : []
        setFailure([cause instanceof Error ? cause.message : 'The assignment was not saved.', ...reasons].join(' '))
        reload()
      },
    )
  }

  return (
    <>
      <PageHeader
        title={route(booking)}
        description="Booking details"
        breadcrumbs={[{ label: 'Dashboard', to: '/dashboard' }, { label: 'Dispatch & Trip Management', to: '/dispatch' }, { label: 'Booking' }]}
        action={booking.trip_id && <LinkButton to={`/dispatch/trips/${booking.trip_id}`}>Open trip</LinkButton>}
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <StatusBadge tone={bookingStatusTone(booking.status)} label={humanize(booking.status)} />
        <PaymentBadge booking={booking} />
      </div>
      <FormError message={failure} />

      <Card title="Booking information" className="mb-4">
        <BookingDetails booking={booking} />
        {booking.payment === 'demo_confirmed' && (
          <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{PAYMENT_STATE_LABELS.demo_confirmed}. No payment was made or verified, and nothing is connected to Team 10.</p>
        )}
      </Card>

      {booking.blockers.length > 0 ? (
        <Card title="Assignment">
          <p className="text-sm font-medium text-slate-800">This booking cannot be assigned.</p>
          <ul className="mt-1 list-disc pl-5 text-sm text-slate-600">{booking.blockers.map((reason) => <li key={reason}>{reason}</li>)}</ul>
        </Card>
      ) : !manage ? (
        <Card title="Assignment"><p className="text-sm text-slate-600">Waiting for assignment. Your role can view bookings but not assign them.</p></Card>
      ) : options && (
        <Card title="Assign driver and vehicle" description="Eligibility, compliance and conflicts are checked again when you confirm">
          <div className="grid gap-6 xl:grid-cols-2">
            <OptionList
              title="Drivers" name="driver" selected={driver?.id ?? null} onSelect={(next) => { setFailure(null); setDriver(next) }}
              options={options.drivers.map((option) => ({
                id: option.id, title: driverName(option), subtitle: option.driver_code, blockers: option.blockers,
                badges: <StatusBadge tone={OUTCOME_TONES[option.eligibility]} label={ELIGIBILITY_LABELS[option.eligibility]} />,
              }))}
            />
            <OptionList
              title="Vehicles" name="vehicle" selected={vehicle?.id ?? null} onSelect={(next) => { setFailure(null); setVehicle(next) }}
              options={options.vehicles.map((option) => ({
                id: option.id, title: `${option.vehicle_code} · ${option.plate_number}`, subtitle: `${option.make} ${option.model} · ${option.vehicle_class}`, blockers: option.blockers,
                badges: (
                  <>
                    <StatusBadge tone={option.status === 'available' ? 'good' : option.status === 'grounded' ? 'bad' : 'warn'} label={humanize(option.status)} />
                    <StatusBadge tone={OUTCOME_TONES[option.compliance]} label={`Documents: ${COMPLIANCE_LABELS[option.compliance]}`} />
                  </>
                ),
              }))}
            />
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-slate-200 pt-4">
            <Button disabled={!driver || !vehicle || busy || loading} onClick={() => { setFailure(null); setAsking(true) }}>Review assignment</Button>
            {(!driver || !vehicle) && <span className="text-xs text-slate-500">Choose one driver and one vehicle.</span>}
          </div>
        </Card>
      )}

      {asking && driver && vehicle && (
        <ConfirmDialog title="Confirm assignment" confirmLabel="Assign trip" tone="primary" busy={busy} onCancel={() => setAsking(false)} onConfirm={assign}>
          <Details items={[
            ['Driver', `${driver.driver_code} · ${driverName(driver)}`],
            ['Vehicle', `${vehicle.vehicle_code} · ${vehicle.plate_number}`],
            ['Pickup', booking.pickup_label],
            ['Drop-off', booking.dropoff_label],
            ...paymentItems(booking),
          ]} />
        </ConfirmDialog>
      )}
    </>
  )
}
