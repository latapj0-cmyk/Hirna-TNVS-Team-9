import { useRef, useState, type ReactNode } from 'react'
import { useBackend } from '../../app/backend/backendContext.ts'
import { Button } from '../../components/ui/Button.tsx'
import { Card } from '../../components/ui/Card.tsx'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.tsx'
import { DataTable } from '../../components/ui/DataTable.tsx'
import { EmptyState } from '../../components/ui/StateViews.tsx'
import { StatusBadge } from '../../components/ui/StatusBadge.tsx'
import { useAsync } from '../../hooks/useAsync.ts'
import { formatDateTime } from '../../utils/datetime.ts'
import { formatPhp, humanize } from '../../utils/format.ts'
import { MasterDetail, NothingSelected, TableSection } from '../dispatch/components.tsx'
import { route } from '../dispatch/labels.ts'
import { useSelection } from '../dispatch/useSelection.ts'
import { Details, FormError, LinkButton, LoadState } from '../records/shared.tsx'
import { WalletHeader } from './parts.tsx'
import { ReversalCard, type ReversalDraft } from './ReversalCard.tsx'
import { formatCentavos, formatEntry, formatShare, reversalState, reversedSoFar, SETTLEMENT_STATES, WALLET_KIND_LABELS } from './rules.ts'
import type { CompletedTripSettlement, SettlementAmounts } from './types.ts'

const COLUMNS = ['Completed', 'Driver', 'Method', 'Quoted fare', 'Settlement', 'Information']

const method = (value: CompletedTripSettlement['payment_method']): string | null =>
  value === null ? null : value === 'gcash' ? 'GCash' : humanize(value)

function paymentRecord({ payment_record, payment_method }: CompletedTripSettlement): string {
  if (payment_record === 'unknown') return 'Unknown: no booking is linked to this trip.'
  if (payment_record === 'mock_confirmation') return 'No actual payment was received. The booking carries a mock confirmation written into the demo data.'
  return payment_method === 'cash' ? 'No actual cash collection is recorded.' : 'No payment confirmation is recorded.'
}

const reversalOf = ({ settled, reversals }: CompletedTripSettlement) => settled && reversalState(settled.gross_fare_centavos, reversedSoFar(reversals).gross)

/** A reversed trip always has its booking link. */
const information = (trip: CompletedTripSettlement): string =>
  trip.missing.includes('Booking link') ? 'No booking link' : reversalOf(trip)?.label ?? 'Booking linked'
const INFORMATION_TONES: Record<string, 'warn' | 'bad' | undefined> = { 'No booking link': 'bad', 'Partly reversed': 'warn', 'Fully reversed': 'bad' }

export function SettlementMonitorPage() {
  const repository = useBackend().records?.wallet
  const { data, error, loading, reload } = useAsync('settlement-monitor', () => repository!.listCompletedTrips())
  const { selectedId, select, clear, inspector } = useSelection()
  /** By trip, so that one is never sent for another. Kept here, so that it survives a failed reload of the list. */
  const [reversals, setReversals] = useState<Record<string, ReversalDraft | undefined>>({})
  const selected = data?.find((trip) => trip.trip_id === selectedId)
  const settled = data?.filter((trip) => trip.settlement === 'settled').length ?? 0
  const counts = [
    ['Completed trips', data?.length, 'The ride has ended'],
    ['Settled (simulated)', settled, 'Posted in this demo only'],
    ['Not settled', (data?.length ?? 0) - settled, 'Nothing is posted for these trips'],
    ['Missing booking link', data?.filter((trip) => trip.missing.includes('Booking link')).length, 'Can never be settled'],
  ] as const

  return (
    <>
      <WalletHeader view="/wallet/settlements" title="Settlement monitor" description="Completed trips, their simulated payment events and their settlement." />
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
            detail={selected ? (
              <div className="space-y-4">
                <SettlementCard key={selected.trip_id} trip={selected} loading={loading} onChanged={reload} onClear={clear} />
                {selected.settled && selected.balance_centavos !== null && (
                  <ReversalCard
                    key={`reversals of ${selected.trip_id}`} trip={selected} settlement={selected.settled} balanceCentavos={selected.balance_centavos} typed={reversals[selected.trip_id]}
                    onDraft={(next) => setReversals((all) => ({ ...all, [selected.trip_id]: next }))} onChanged={reload}
                  />
                )}
                <PaymentEventCard trip={selected} />
                <OutboxCard trip={selected} />
              </div>
            ) : <NothingSelected what="a trip" />}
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
                      SETTLEMENT_STATES[trip.settlement].label,
                      information(trip),
                    ],
                  }))}
                  filters={['Method', 'Settlement', 'Information']} selectedId={selectedId} onSelect={(row) => select(row.id)}
                  renderCell={(column, value) => column === 'Settlement'
                    ? <StatusBadge tone={Object.values(SETTLEMENT_STATES).find((state) => state.label === value)?.tone ?? 'warn'} label={value} />
                    : column === 'Information' && INFORMATION_TONES[value] ? <StatusBadge tone={INFORMATION_TONES[value]} label={value} />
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

/** The figures a settlement posts. All of them come from saved records; none is typed. */
function Breakdown({ trip, amounts }: { trip: CompletedTripSettlement; amounts: SettlementAmounts }) {
  const entry = { direction: amounts.direction, amount_centavos: amounts.change_centavos }
  return (
    <Details items={[
      ['Fare from the booking', formatCentavos(amounts.gross_fare_centavos)],
      ['Driver share rate saved at assignment', trip.driver_share_bps === null ? null : formatShare(trip.driver_share_bps)],
      ['Driver share', formatCentavos(amounts.driver_net_share_centavos)],
      ['Platform fee', formatCentavos(amounts.platform_fee_centavos)],
      [WALLET_KIND_LABELS[amounts.wallet_kind], amounts.change_centavos === 0 ? 'No change, and no ledger entry' : formatEntry(entry)],
      ['Balance now', trip.balance_centavos === null ? null : formatCentavos(trip.balance_centavos)],
    ]} />
  )
}

const ACTIONS = {
  awaiting_payment: {
    button: 'Simulate Payment Event', title: 'Simulate a payment event?', confirm: 'Simulate event',
    note: 'This browser creates the event that Team 10 would send. Team 10 sends and verifies nothing, and no payment is made. No balance changes: settling is a separate step.',
  },
  ready_to_settle: {
    button: 'Settle trip (simulated)', title: 'Settle this trip?', confirm: 'Settle (simulated)',
    note: 'The settlement, ledger entry, balance and queued Team 5 event are saved together. It is never changed afterwards: a mistake is put right by a separate reversal. No money moves.',
  },
  insufficient_prepaid_load: {
    button: 'Retry settlement (simulated)', title: 'Retry the settlement?', confirm: 'Retry',
    note: 'The trip settles only if the prepaid load now covers the platform fee. A top-up adds load. Nothing is retried automatically.',
  },
} as const

function SettlementCard({ trip, loading, onChanged, onClear }: { trip: CompletedTripSettlement; loading: boolean; onChanged: () => void; onClear: () => void }) {
  const repository = useBackend().records?.wallet
  const [asking, setAsking] = useState<keyof typeof ACTIONS | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const sending = useRef(false)
  const state = SETTLEMENT_STATES[trip.settlement]
  const reversal = reversalOf(trip)
  const action = trip.settlement in ACTIONS ? trip.settlement as keyof typeof ACTIONS : null

  /**
   * One attempt per confirmation. The dialog closes on success and stays open with the reason on failure. Trying again
   * is safe: the keys of events and settlements come from the booking and trip, so nothing can be posted twice.
   * Afterwards the saved state is read again, also after a failure.
   */
  function run(kind: keyof typeof ACTIONS) {
    if (sending.current || !repository) return
    sending.current = true
    setBusy(true)
    setFailure(null)
    const change = kind === 'awaiting_payment'
      ? repository.simulatePayment(trip.trip_id).then(({ recorded }) => (recorded ? 'The simulated payment event is recorded. The trip is not settled yet.' : 'The payment event was already recorded. Nothing changed.'))
      : repository.settle(trip.trip_id).then((result) => (result.posted ? 'The simulated settlement is posted.'
        : result.state === 'settled' ? 'The trip was already settled. Nothing changed.' : `Not settled. ${SETTLEMENT_STATES[result.state].detail}`))
    void change.then(
      (message) => { setNotice(message); setAsking(null) },
      (cause: unknown) => setFailure(cause instanceof Error ? cause.message : 'The change was not saved.'),
    ).finally(() => { sending.current = false; setBusy(false); onChanged() })
  }

  return (
    <Card
      title="Selected trip" description={route(trip)}
      action={<button type="button" onClick={onClear} className="rounded text-xs font-medium text-blue-700 hover:underline">Clear selection</button>}
    >
      <div className="mb-2 flex flex-wrap gap-2">
        <StatusBadge tone="neutral" label="Trip completed" />
        <StatusBadge tone={state.tone} label={state.label} />
        {reversal && <StatusBadge tone={reversal.tone} label={reversal.label} />}
      </div>
      <p className="mb-3 text-sm text-slate-600">{state.detail}</p>
      {notice && <p role="status" className="mb-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800">{notice}</p>}
      {action && (
        <div className="mb-4">
          <Button disabled={busy || loading} onClick={() => { setFailure(null); setNotice(null); setAsking(action) }}>{ACTIONS[action].button}</Button>
        </div>
      )}

      <Details items={[
        ['Driver', `${trip.driver_code} · ${trip.driver_name}`],
        ['Plate', trip.plate_number],
        ['Completed', trip.completed_at ? formatDateTime(trip.completed_at) : null],
        ['Service', trip.service_type && humanize(trip.service_type)],
        ['Payment method', method(trip.payment_method)],
        ['Payment record', paymentRecord(trip)],
        ['Missing for this trip', trip.missing.length > 0 ? trip.missing.join(', ') : 'No booking details are missing'],
        ['Settled', trip.settled ? formatDateTime(trip.settled.settled_at) : 'Not settled'],
      ]} />
      <h3 className="mt-4 mb-2 border-t border-slate-200 pt-3 text-xs font-semibold text-slate-500">{trip.settled ? 'Posted amounts (simulated)' : 'Amounts if settled (simulated)'}</h3>
      {trip.amounts ? <Breakdown trip={trip} amounts={trip.amounts} /> : (
        <Details items={[
          ['Quoted fare (not collected or settled)', trip.quoted_fare === null ? null : formatPhp(trip.quoted_fare)],
          ['Driver share rate saved at assignment', trip.driver_share_bps === null ? 'Not recorded. It is not filled in for older trips.' : formatShare(trip.driver_share_bps)],
        ]} />
      )}
      <div className="mt-4"><LinkButton to={`/dispatch/trips/${trip.trip_id}`} variant="secondary">Open trip</LinkButton></div>

      {asking && trip.amounts && (
        <ConfirmDialog title={ACTIONS[asking].title} confirmLabel={ACTIONS[asking].confirm} tone="primary" busy={busy} onCancel={() => setAsking(null)} onConfirm={() => run(asking)}>
          <Breakdown trip={trip} amounts={trip.amounts} />
          <p className="mt-3">{ACTIONS[asking].note}</p>
          {failure && <div className="mt-3"><FormError message={failure} /></div>}
        </ConfirmDialog>
      )}
    </Card>
  )
}

const code = (value: string): ReactNode => <code className="text-xs break-all">{value}</code>

function PaymentEventCard({ trip: { payment_event: event } }: { trip: CompletedTripSettlement }) {
  if (!event) return null
  return (
    <Card title="Simulated payment event" description="Created in this browser. Team 10 did not send or verify it.">
      <div className="mb-3 flex flex-wrap gap-2">
        <StatusBadge tone="warn" label="simulated: true" />
        {event.provisional && <StatusBadge tone="warn" label="Provisional: awaiting Team 10 contract approval" />}
      </div>
      <Details items={[
        ['Event type', code(event.event_type)],
        ['Amount', formatCentavos(event.payload.amount_centavos)],
        ['Booking reference (fictional)', code(event.external_reference)],
        ['Payment reference (fictional)', code(event.payload.payment_reference)],
        ['Idempotency key', code(event.idempotency_key)],
        ['Event time', formatDateTime(event.occurred_at)],
        ['Recorded here', formatDateTime(event.created_at)],
      ]} />
    </Card>
  )
}

function OutboxCard({ trip: { outbox_event: event } }: { trip: CompletedTripSettlement }) {
  if (!event) return null
  return (
    <Card title="Team 5 outbox (simulated)" description="Queued in this demo only. Nothing is sent to Team 5.">
      <div className="mb-3 flex flex-wrap gap-2">
        <StatusBadge tone="neutral" label={`Queued, ${event.attempts} delivery attempts`} />
        <StatusBadge tone="warn" label="simulated: true" />
      </div>
      <Details items={[
        ['Event type', code(event.event_type)],
        ['Idempotency key', code(event.idempotency_key)],
        ['Ledger entry', event.payload.wallet_transaction_id === null ? 'None: there was nothing to credit or deduct' : code(event.payload.wallet_transaction_id)],
        ['Queued', formatDateTime(event.created_at)],
      ]} />
    </Card>
  )
}
