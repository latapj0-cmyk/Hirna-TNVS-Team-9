import { useBackend } from '../../app/backend/backendContext.ts'
import { Card } from '../../components/ui/Card.tsx'
import { DataTable } from '../../components/ui/DataTable.tsx'
import { EmptyState } from '../../components/ui/StateViews.tsx'
import { StatusBadge } from '../../components/ui/StatusBadge.tsx'
import { useAsync } from '../../hooks/useAsync.ts'
import { formatDateTime } from '../../utils/datetime.ts'
import { formatPhp, humanize } from '../../utils/format.ts'
import { MasterDetail, NothingSelected, TableSection } from '../dispatch/components.tsx'
import { route } from '../dispatch/labels.ts'
import { useSelection } from '../dispatch/useSelection.ts'
import { Details, LinkButton, LoadState } from '../records/shared.tsx'
import { WalletHeader } from './parts.tsx'
import { formatShare } from './rules.ts'
import type { CompletedTripSettlement } from './types.ts'

const COLUMNS = ['Completed', 'Driver', 'Method', 'Quoted fare', 'Settlement', 'Information']

const method = (value: CompletedTripSettlement['payment_method']): string | null =>
  value === null ? null : value === 'gcash' ? 'GCash' : humanize(value)

const SETTLEMENT: Record<CompletedTripSettlement['settlement'], string> = { not_settled: 'Not settled', awaiting_fare: 'Awaiting verified fare' }

function paymentRecord({ payment_record, payment_method }: CompletedTripSettlement): string {
  if (payment_record === 'unknown') return 'Unknown: no booking is linked to this trip.'
  if (payment_record === 'mock_confirmation') return 'No actual payment was received. This is a mock confirmation written into the demo data.'
  return payment_method === 'cash' ? 'No cash collection is recorded.' : 'No payment confirmation is recorded.'
}

export function SettlementMonitorPage() {
  const repository = useBackend().records?.wallet
  const { data, error, loading, reload } = useAsync('settlement-monitor', () => repository!.listCompletedTrips())
  const { selectedId, select, clear, inspector } = useSelection()
  const selected = data?.find((trip) => trip.trip_id === selectedId)
  const counts = [
    ['Completed trips', data?.length, 'The ride has ended'],
    ['Financially settled', 'None', 'Settlement is not implemented'],
    ['Not settled', data?.length, 'No settlement exists for any trip'],
    ['Missing booking link', data?.filter((trip) => trip.missing.includes('Booking link')).length, 'Method and fare unknown'],
  ] as const

  return (
    <>
      <WalletHeader view="/wallet/settlements" title="Settlement monitor" description="Completed trips and what is missing before any of them could be settled." />
      <LoadState loading={loading} error={error} hasData={!!data} onRetry={reload} />

      {data && !error && (
        <>
          <dl className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
            {counts.map(([label, value, hint]) => (
              <div key={label} className="rounded-xl border border-slate-200 bg-white p-3 shadow-card">
                <dt className="text-xs font-medium text-slate-500">{label}</dt>
                <dd className="text-2xl font-semibold text-slate-900">{value}</dd>
                <dd className="text-xs text-slate-500">{hint}</dd>
              </div>
            ))}
          </dl>

          <MasterDetail
            inspector={inspector}
            detail={selected ? <SettlementSummary trip={selected} onClear={clear} /> : <NothingSelected what="a trip" />}
          >
            <TableSection title="Completed trips" description="Cancelled, no-show and active trips are not listed. A quoted fare is not money received.">
              {data.length === 0 ? <EmptyState message="No trips have been completed yet." /> : (
                <DataTable
                  caption="Completed trips" columns={COLUMNS} total={data.length}
                  rows={data.map((trip) => ({
                    id: trip.trip_id,
                    cells: [
                      trip.completed_at ? formatDateTime(trip.completed_at) : 'Not recorded',
                      trip.driver_name,
                      method(trip.payment_method) ?? 'Not recorded',
                      trip.quoted_fare === null ? 'Not recorded' : formatPhp(trip.quoted_fare),
                      SETTLEMENT[trip.settlement],
                      trip.missing.includes('Booking link') ? 'No booking link' : 'Booking linked',
                    ],
                  }))}
                  filters={['Method', 'Information']} selectedId={selectedId} onSelect={(row) => select(row.id)}
                  renderCell={(column, value) => column === 'Settlement' ? <StatusBadge tone="warn" label={value} />
                    : column === 'Information' && value === 'No booking link' ? <StatusBadge tone="bad" label={value} />
                      : value}
                />
              )}
            </TableSection>
          </MasterDetail>
        </>
      )}
    </>
  )
}

function SettlementSummary({ trip, onClear }: { trip: CompletedTripSettlement; onClear: () => void }) {
  return (
    <Card
      title="Selected trip" description={route(trip)}
      action={<button type="button" onClick={onClear} className="rounded text-xs font-medium text-blue-700 hover:underline">Clear selection</button>}
    >
      <div className="mb-3 flex flex-wrap gap-2">
        <StatusBadge tone="neutral" label="Trip completed" />
        <StatusBadge tone="warn" label={SETTLEMENT[trip.settlement]} />
      </div>
      <Details items={[
        ['Driver', `${trip.driver_code} · ${trip.driver_name}`],
        ['Plate', trip.plate_number],
        ['Completed', trip.completed_at ? formatDateTime(trip.completed_at) : null],
        ['Service', trip.service_type && humanize(trip.service_type)],
        ['Payment method', method(trip.payment_method)],
        ['Quoted fare (not collected or settled)', trip.quoted_fare === null ? null : formatPhp(trip.quoted_fare)],
        ['Final fare', trip.settlement === 'awaiting_fare' ? 'Awaiting a meter reading verified by a second person' : 'Not determined'],
        ['Driver share rate saved at assignment', trip.driver_share_bps === null ? 'Not recorded. It is not filled in for older trips.' : formatShare(trip.driver_share_bps)],
        ['Payment record', paymentRecord(trip)],
        ['Settlement', 'Not settled. Settlement is not implemented.'],
        ['Missing for this trip', trip.missing.length > 0 ? trip.missing.join(', ') : 'No booking details are missing'],
      ]} />
      <div className="mt-4"><LinkButton to={`/dispatch/trips/${trip.trip_id}`}>Open trip</LinkButton></div>
    </Card>
  )
}
