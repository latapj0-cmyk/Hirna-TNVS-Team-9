import { useBackend } from '../../app/backend/backendContext.ts'
import { useProfile } from '../../app/authContext.ts'
import { Can } from '../../app/guards.tsx'
import { moduleByKey } from '../../app/modules.ts'
import { Button } from '../../components/ui/Button.tsx'
import { Card } from '../../components/ui/Card.tsx'
import { DataTable } from '../../components/ui/DataTable.tsx'
import { Icon } from '../../components/ui/Icon.tsx'
import { PageHeader } from '../../components/ui/PageHeader.tsx'
import { EmptyState } from '../../components/ui/StateViews.tsx'
import { StatusBadge } from '../../components/ui/StatusBadge.tsx'
import { Tabs } from '../../components/ui/Tabs.tsx'
import { useAsync } from '../../hooks/useAsync.ts'
import { can } from '../../lib/permissions/permissions.ts'
import type { BookingStatus, TripStatus } from '../../types/database.ts'
import { formatDateTime } from '../../utils/datetime.ts'
import { formatPhp, humanize } from '../../utils/format.ts'
import { LoadState, ResetDemoData } from '../records/shared.tsx'
import { BookingSummary, MasterDetail, NothingSelected, TableSection, TripSummary } from './components.tsx'
import { bookingStatusTone, driverName, PAYMENT_SHORT, PAYMENT_TONES, route, statusFromLabel, tripStatusTone } from './labels.ts'
import { isOpenStatus, isUnassigned, type PaymentState } from './rules.ts'
import { summarizeDispatch } from './summary.ts'
import { useSelection } from './useSelection.ts'

const BOOKING_COLUMNS = ['Requested', 'Status', 'Payment', 'Service', 'Route', 'Quoted fare']
/** For roles that do not receive payment details. */
const READ_ONLY_BOOKING_COLUMNS = ['Requested', 'Status', 'Service', 'Route']
const TRIP_COLUMNS = ['Assigned', 'Status', 'Driver', 'Plate', 'Pickup', 'Drop-off', 'Review']
const PAYMENT_TONE_BY_LABEL = Object.fromEntries(
  (Object.keys(PAYMENT_SHORT) as PaymentState[]).map((key) => [PAYMENT_SHORT[key], PAYMENT_TONES[key]]),
)

export function DispatchPage() {
  const repository = useBackend().records?.dispatch
  const { role } = useProfile()
  const { data, error, loading, reload } = useAsync('dispatch-board', async () => {
    const [bookings, trips] = await Promise.all([repository!.listBookings(), repository!.listTrips()])
    return { bookings, trips }
  })
  const { selectedId, select, clear, inspector } = useSelection()
  const manage = can(role, 'dispatch.manage')
  const bookingColumns = manage ? BOOKING_COLUMNS : READ_ONLY_BOOKING_COLUMNS

  const waiting = data?.bookings.filter(isUnassigned) ?? []
  const closed = data?.bookings.filter((booking) => booking.status === 'cancelled' || booking.status === 'expired') ?? []
  const active = data?.trips.filter((trip) => isOpenStatus(trip.status)) ?? []
  const summary = summarizeDispatch(data?.bookings ?? [], data?.trips ?? [], manage)
  const counts = ([
    ['Unassigned bookings', summary.unassigned, 'New or queued, any date'],
    ['Ready to assign', summary.ready, 'No hold on the booking'],
    ['On payment hold', summary.held, 'Digital payment not confirmed'],
    ['Active trips', summary.active, 'Assigned through in progress'],
    ['Needs review', summary.needsReview, 'Active trips with a warning'],
  ] as const).filter(([, count]) => count !== null)

  const bookingRow = (booking: (typeof waiting)[number]) => {
    const cells: Record<string, string> = {
      Requested: formatDateTime(booking.requested_at), Status: humanize(booking.status), Service: humanize(booking.service_type), Route: route(booking),
      Payment: booking.payment ? PAYMENT_SHORT[booking.payment] : '',
      'Quoted fare': booking.quoted_fare === null ? '' : formatPhp(booking.quoted_fare),
    }
    return { id: booking.id, cells: bookingColumns.map((column) => cells[column]) }
  }
  const renderBooking = (column: string, value: string) =>
    column === 'Status' ? <StatusBadge tone={bookingStatusTone(statusFromLabel(value) as BookingStatus)} label={value} />
      : column === 'Payment' ? <StatusBadge tone={PAYMENT_TONE_BY_LABEL[value]} label={value} />
        : value

  const selectedBooking = data?.bookings.find((booking) => booking.id === selectedId)
  const selectedTrip = data?.trips.find((trip) => trip.id === selectedId)

  return (
    <>
      <PageHeader
        title="Dispatch & Trip Management"
        description="Assign waiting bookings and follow active trips. Statuses are updated by hand; there is no map or live tracking."
        breadcrumbs={[{ label: 'Dashboard', to: '/dashboard' }, { label: 'Dispatch & Trip Management' }]}
        action={(
          <div className="flex flex-wrap gap-2">
            <Can permission="drivers.manage"><ResetDemoData onDone={() => { clear(); reload() }} /></Can>
            <Button variant="secondary" onClick={reload} disabled={loading}><Icon name="refresh" />Refresh</Button>
          </div>
        )}
      />
      <Tabs label="Dispatch views" tabs={[
        { to: '/dispatch', label: 'Dispatch board', active: true },
        { to: '/dispatch/history', label: 'Trip history', active: false },
        { to: '/queues/trips', label: 'Active trips', active: false },
        { to: '/queues/bookings', label: "Today's bookings", active: false },
      ]} />
      {!manage && <p className="mb-4 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">Read-only view. Notes, reasons and payment details are not shown to your role.</p>}
      <LoadState loading={loading} error={error} hasData={!!data} onRetry={reload} />

      {data && !error && (
        <>
          <dl className={`mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 ${manage ? 'xl:grid-cols-5' : ''}`}>
            {counts.map(([label, count, hint]) => (
              <div key={label} className="rounded-xl border border-slate-200 bg-white p-3 shadow-card">
                <dt className="text-xs font-medium text-slate-500">{label}</dt>
                <dd className="text-2xl font-semibold text-slate-900">{count}</dd>
                <dd className="text-xs text-slate-500">{hint}</dd>
              </div>
            ))}
          </dl>

          <MasterDetail
            inspector={inspector}
            detail={selectedBooking ? <BookingSummary booking={selectedBooking} onClear={clear} />
              : selectedTrip ? <TripSummary trip={selectedTrip} onClear={clear} />
                : <NothingSelected what="a booking or a trip" />}
          >
            <TableSection title="Unassigned bookings" description="Every new or queued booking, oldest first">
              {waiting.length === 0 ? <EmptyState message="No bookings are waiting for assignment." /> : (
                <DataTable
                  caption="Unassigned bookings" columns={bookingColumns} rows={waiting.map(bookingRow)} total={waiting.length}
                  filters={manage ? ['Status', 'Payment'] : ['Status']} selectedId={selectedId} onSelect={(row) => select(row.id)} renderCell={renderBooking}
                />
              )}
            </TableSection>

            <TableSection title="Active trips" description="Assigned through in progress">
              {active.length === 0 ? <EmptyState message="No active trips." /> : (
                <DataTable
                  caption="Active trips" columns={TRIP_COLUMNS} total={active.length}
                  rows={active.map((trip) => ({
                    id: trip.id,
                    cells: [formatDateTime(trip.assigned_at), humanize(trip.status), driverName(trip.driver), trip.vehicle.plate_number, trip.pickup_label, trip.dropoff_label, trip.review.length > 0 ? 'Needs review' : '—'],
                  }))}
                  filters={['Status', 'Review']} selectedId={selectedId} onSelect={(row) => select(row.id)}
                  renderCell={(column, value) => column === 'Status' ? <StatusBadge tone={tripStatusTone(statusFromLabel(value) as TripStatus)} label={value} />
                    : column === 'Review' && value !== '—' ? <StatusBadge tone="bad" label={value} />
                      : value}
                />
              )}
            </TableSection>

            <TableSection title="Cancelled and expired bookings" description="Shown for reference; they cannot be assigned">
              {closed.length === 0 ? <EmptyState message="No cancelled or expired bookings." /> : (
                <DataTable
                  caption="Cancelled and expired bookings" columns={bookingColumns} rows={closed.map(bookingRow)} total={closed.length}
                  filters={['Status']} selectedId={selectedId} onSelect={(row) => select(row.id)} renderCell={renderBooking}
                />
              )}
            </TableSection>
          </MasterDetail>

          <Card title="Not available yet" description="Dispatch work this demo does not do" className="mt-4">
            <ul className="grid list-disc gap-1 pl-5 text-sm text-slate-600 sm:grid-cols-2">
              {moduleByKey('dispatch')?.notBuilt?.map((item) => <li key={item}>{item}</li>)}
            </ul>
          </Card>
        </>
      )}
    </>
  )
}
