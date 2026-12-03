import { useBackend } from '../../app/backend/backendContext.ts'
import { Card } from '../../components/ui/Card.tsx'
import { DataTable } from '../../components/ui/DataTable.tsx'
import { PageHeader } from '../../components/ui/PageHeader.tsx'
import { EmptyState, Loading } from '../../components/ui/StateViews.tsx'
import { StatusBadge } from '../../components/ui/StatusBadge.tsx'
import { Tabs } from '../../components/ui/Tabs.tsx'
import { useAsync } from '../../hooks/useAsync.ts'
import type { TripStatus } from '../../types/database.ts'
import { formatDateTime } from '../../utils/datetime.ts'
import { humanize } from '../../utils/format.ts'
import { LoadState } from '../records/shared.tsx'
import { MasterDetail, NothingSelected, TableSection, Timeline, TripSummary } from './components.tsx'
import { driverName, statusFromLabel, tripStatusTone } from './labels.ts'
import { isOpenStatus } from './rules.ts'
import { useSelection } from './useSelection.ts'

const COLUMNS = ['Assigned', 'Outcome', 'Driver', 'Plate', 'Pickup', 'Drop-off']

export function TripHistoryPage() {
  const repository = useBackend().records?.dispatch
  const { data, error, loading, reload } = useAsync('trip-history', async () =>
    (await repository!.listTrips()).filter((trip) => !isOpenStatus(trip.status)))
  const { selectedId, select, clear, inspector } = useSelection()
  const selected = data?.find((trip) => trip.id === selectedId)
  const history = useAsync(`history-${selectedId ?? ''}`, async () => (selectedId ? await repository!.getTrip(selectedId) : null))

  return (
    <>
      <PageHeader
        title="Trip history"
        description="Completed, cancelled and no-show trips."
        breadcrumbs={[{ label: 'Dashboard', to: '/dashboard' }, { label: 'Dispatch & Trip Management', to: '/dispatch' }, { label: 'Trip history' }]}
      />
      <Tabs label="Dispatch views" tabs={[
        { to: '/dispatch', label: 'Dispatch board', active: false },
        { to: '/dispatch/history', label: 'Trip history', active: true },
      ]} />
      <LoadState loading={loading} error={error} hasData={!!data} onRetry={reload} />

      {data && !error && (
        <MasterDetail
          inspector={inspector}
          detail={selected ? (
            <div className="space-y-4">
              <TripSummary trip={selected} onClear={clear} />
              <Card title="Event history">
                {history.data ? <Timeline events={history.data.events} />
                  : history.error ? <p role="alert" className="text-sm text-rose-800">{history.error}</p>
                    : <Loading />}
              </Card>
            </div>
          ) : <NothingSelected what="a trip" />}
        >
          <TableSection title="Closed trips" description="Newest assignment first">
            {data.length === 0 ? <EmptyState message="No trips have been completed or closed yet." /> : (
              <DataTable
                caption="Closed trips" columns={COLUMNS} total={data.length}
                rows={data.map((trip) => ({
                  id: trip.id,
                  cells: [formatDateTime(trip.assigned_at), humanize(trip.status), driverName(trip.driver), trip.vehicle.plate_number, trip.pickup_label, trip.dropoff_label],
                }))}
                filters={['Outcome', 'Driver', 'Plate']} selectedId={selectedId} onSelect={(row) => select(row.id)}
                renderCell={(column, value) => column === 'Outcome'
                  ? <StatusBadge tone={tripStatusTone(statusFromLabel(value) as TripStatus)} label={value} />
                  : value}
              />
            )}
          </TableSection>
        </MasterDetail>
      )}
    </>
  )
}
