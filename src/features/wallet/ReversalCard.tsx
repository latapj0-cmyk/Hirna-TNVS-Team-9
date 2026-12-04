import { useRef, useState, type FormEvent } from 'react'
import { useBackend } from '../../app/backend/backendContext.ts'
import { Button } from '../../components/ui/Button.tsx'
import { Card } from '../../components/ui/Card.tsx'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.tsx'
import { TextAreaField, TextField } from '../../components/ui/Field.tsx'
import { StatusBadge } from '../../components/ui/StatusBadge.tsx'
import { newRequestId, RecordsError } from '../../lib/records.ts'
import { formatDateTime } from '../../utils/datetime.ts'
import { humanize } from '../../utils/format.ts'
import { Details, FormError } from '../records/shared.tsx'
import { CompensationHistory } from './parts.tsx'
import {
  cleanReference, formatCentavos, formatEntry, isIssueUsed, isPayoutBlocked, ISSUE_USED, LEDGER_TYPES, parsePesos, reversalProblems, reversalRefusal, reversalState,
  reversedSoFar, splitReversal, typedPesos, WALLET_KIND_LABELS,
} from './rules.ts'
import type { CompletedTripSettlement, ReversalRequest, ReversalView, TripSettlement } from './types.ts'

export type ReversalDraft = { request_id: string; amount: string; issue_reference: string; reason: string }
const EMPTY: ReversalDraft = { request_id: '', amount: '', issue_reference: '', reason: '' }

type Props = {
  trip: CompletedTripSettlement; settlement: TripSettlement; balanceCentavos: number
  typed: ReversalDraft | undefined; onDraft: (draft: ReversalDraft | undefined) => void; onChanged: () => void
}

/** The reversals of one settlement, and the form for another one. */
export function ReversalCard({ trip, settlement, balanceCentavos, typed, onDraft, onChanged }: Props) {
  const draft = typed ?? EMPTY
  const repository = useBackend().records?.wallet
  const [errors, setErrors] = useState<Record<string, string>>({})
  /** The reversal to confirm. */
  const [asking, setAsking] = useState<Omit<ReversalRequest, 'seen_reversals' | 'seen_corrections'> | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const sending = useRef(false)
  const { reversals, driver_history: history } = trip
  const { gross_fare_centavos: gross, payment_method } = settlement
  const reversed = reversedSoFar(reversals)
  const left = gross - reversed.gross
  const state = reversalState(gross, reversed.gross)
  // The request ID belongs to what is typed. It stays the same until the reversal is recorded, so a retry cannot add a second one.
  const change = (part: Partial<ReversalDraft>) => {
    onDraft({ ...draft, ...part, request_id: draft.request_id || newRequestId() })
    setErrors({})
    setNotice(null)
  }

  function ask(event: FormEvent) {
    event.preventDefault()
    const amount = parsePesos(draft.amount)
    const problems: Record<string, string> = reversalProblems({ gross_reversed_centavos: amount, issue_reference: draft.issue_reference, reason: draft.reason })
    const refusal = amount && reversalRefusal(gross, reversed.gross, amount)
    if (refusal) problems.amount = refusal
    if (isIssueUsed(draft.issue_reference, history)) problems.issue_reference = ISSUE_USED
    setErrors(problems)
    setNotice(null)
    setFailure(null)
    setAsking(amount && Object.keys(problems).length === 0
      ? { request_id: draft.request_id, settlement_id: settlement.id, gross_reversed_centavos: amount, issue_reference: draft.issue_reference, reason: draft.reason } : null)
  }

  /** One attempt per confirmation. The dialog closes on success; on failure it stays with the reason, and the same request can be tried again. */
  function save(request: NonNullable<typeof asking>) {
    if (sending.current || !repository) return
    sending.current = true
    setBusy(true)
    setFailure(null)
    // What the dialog shows now, which after a failure is newer than when it was opened.
    const seen = (kind: 'reversal' | 'correction') => history.filter((item) => item.kind === kind).length
    void repository.reverseSettlement({ ...request, seen_reversals: seen('reversal'), seen_corrections: seen('correction') }).then(
      ({ posted }) => {
        setNotice(posted ? `${formatCentavos(request.gross_reversed_centavos)} of the fare is reversed. Its Team 5 event is queued in this demo only.` : 'This reversal was already recorded. Nothing was added again.')
        setAsking(null)
        onDraft(undefined)
      },
      (cause: unknown) => {
        setFailure(cause instanceof Error ? cause.message : 'The reversal was not saved.')
        if (cause instanceof RecordsError) setErrors(cause.fields)
      },
    ).finally(() => { sending.current = false; setBusy(false); onChanged() })
  }

  return (
    <Card title="Reversals of this settlement" description="The settlement stays as posted. Each reversal adds its own records beside it.">
      {state && <div className="mb-3"><StatusBadge tone={state.tone} label={state.label} /></div>}
      <Details items={[
        ['Original fare', formatCentavos(gross)],
        ['Reversed so far', formatCentavos(reversed.gross)],
        ['Can still be reversed', formatCentavos(left)],
        ['Reversed driver share', `${formatCentavos(reversed.share)} of ${formatCentavos(settlement.driver_net_share_centavos)}`],
        ['Reversed platform fee', `${formatCentavos(reversed.fee)} of ${formatCentavos(settlement.platform_fee_centavos)}`],
        [`${WALLET_KIND_LABELS[payment_method === 'cash' ? 'prepaid_load' : 'earned_payout']} now`, formatCentavos(balanceCentavos)],
      ]} />

      {reversals.length === 0 ? <p className="mt-3 text-sm text-slate-500">No reversal has been recorded.</p> : (
        <ol aria-label="Recorded reversals" className="mt-3 space-y-3 border-t border-slate-200 pt-3 text-sm text-slate-700">
          {reversals.map((reversal) => <Reversal key={reversal.id} reversal={reversal} />)}
        </ol>
      )}
      <CompensationHistory
        title="Other corrections and reversals of this driver" items={history.filter((item) => item.original_id !== trip.trip_id)}
        note="Check that none of them already put the same mistake right."
      />

      {notice && <p role="status" className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">{notice}</p>}
      {left === 0 ? <p className="mt-4 border-t border-slate-200 pt-3 text-sm text-slate-600">The whole settlement is reversed. It cannot be reversed or settled again.</p> : (
        <form onSubmit={ask} noValidate aria-label="Reverse this settlement" className="mt-4 space-y-3 border-t border-slate-200 pt-3">
          <TextField
            label="Fare amount to reverse (₱)" inputMode="decimal" autoComplete="off" value={draft.amount} error={errors.amount} onChange={(event) => change({ amount: event.target.value })}
            hint={`Up to ${formatCentavos(left)}. The driver share and platform fee are worked out from it.`}
          />
          <Button variant="secondary" disabled={busy} onClick={() => change({ amount: typedPesos(left) })}>Use full remaining amount</Button>
          <TextField
            label="Issue reference" autoComplete="off" value={draft.issue_reference} error={errors.issue_reference} onChange={(event) => change({ issue_reference: event.target.value })}
            hint="Names what went wrong. Can be used once per driver, in corrections and reversals together. Spacing and letter case make no difference."
          />
          <TextAreaField
            label="Reversal reason" value={draft.reason} error={errors.reason} onChange={(event) => change({ reason: event.target.value })}
            hint="Saved permanently. Do not enter personal or account details."
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>Review reversal</Button>
            <Button variant="secondary" disabled={busy} onClick={() => { onDraft(undefined); setErrors({}); setNotice(null) }}>Clear reversal</Button>
          </div>
        </form>
      )}

      {asking && (
        <ConfirmDialog title="Reverse this settlement?" confirmLabel="Record reversal" busy={busy} onCancel={() => setAsking(null)} onConfirm={() => save(asking)}>
          <Review trip={trip} settlement={settlement} balanceCentavos={balanceCentavos} request={asking} />
          {failure && <div className="mt-3"><FormError message={failure} /></div>}
        </ConfirmDialog>
      )}
    </Card>
  )
}

function Reversal({ reversal }: { reversal: ReversalView }) {
  const cash = reversal.payment_method === 'cash'
  const { outbox_event: event } = reversal
  return (
    <li className="break-words">
      <span className="font-medium">{reversal.sequence}. {formatCentavos(reversal.gross_reversed_centavos)} reversed</span> · {reversal.issue_reference}
      <span className="block">{reversal.reason}</span>
      <span className="block text-xs text-slate-500">
        Driver share {formatCentavos(reversal.driver_share_centavos)}{cash && ' (for information)'}, platform fee {formatCentavos(reversal.platform_fee_centavos)}
      </span>
      <span className="block text-xs text-slate-500">
        {reversal.balance_after_centavos === null ? 'No balance changed, and there is no ledger entry'
          : `${LEDGER_TYPES[cash ? 'commission_restoration_credit' : 'settlement_reversal_debit'].label}. ${cash ? 'Load' : 'Earned payout'} after it ${formatCentavos(reversal.balance_after_centavos)}`}
      </span>
      <span className="block text-xs text-slate-500">{formatDateTime(reversal.created_at)} · {humanize(reversal.recorded_by)}</span>
      {event && (
        <span className="block text-xs text-slate-500">
          Team 5 event <code>{event.event_type}</code>: provisional and simulated, queued, {event.attempts} delivery attempts
        </span>
      )}
      <code className="block text-xs break-all text-slate-500">{reversal.id}</code>
    </li>
  )
}

/** What the administrator confirms. Worked out from the records shown now, so it changes with them while the dialog is open. */
function Review({ trip, settlement, balanceCentavos, request }: Pick<Props, 'trip' | 'settlement' | 'balanceCentavos'> & { request: Pick<ReversalRequest, 'gross_reversed_centavos' | 'issue_reference' | 'reason'> }) {
  const { gross_fare_centavos: gross, payment_method } = settlement
  const { gross: before } = reversedSoFar(trip.reversals)
  const amount = request.gross_reversed_centavos
  const others = trip.driver_history.length
  // Somebody else can have reversed more since the dialog was opened. Then there is nothing to work out.
  const refusal = reversalRefusal(gross, before, amount)
  const split = refusal ? null : splitReversal(settlement, before, amount)
  const after = split && balanceCentavos + (split.direction === 'credit' ? split.change_centavos : -split.change_centavos)
  const wallet = WALLET_KIND_LABELS[payment_method === 'cash' ? 'prepaid_load' : 'earned_payout']
  return (
    <>
      <Details items={[
        ['Driver', `${trip.driver_code} · ${trip.driver_name}`],
        ['Original fare, not changed', formatCentavos(gross)],
        ['Reversed before', formatCentavos(before)],
        ['Amount to reverse', formatCentavos(amount)],
        ...(split && after !== null ? [
          [payment_method === 'cash' ? 'Driver share, for information' : 'Driver share', formatCentavos(split.share)],
          ['Platform fee', formatCentavos(split.fee)],
          [`${wallet} now`, formatCentavos(balanceCentavos)],
          [`${wallet} after`, `${formatCentavos(after)} (${split.change_centavos === 0 ? 'no change, and no ledger entry' : formatEntry({ direction: split.direction, amount_centavos: split.change_centavos })})`],
          ['Can still be reversed after it', formatCentavos(gross - before - amount)],
        ] satisfies [string, string][] : []),
        ['Corrections and reversals of this driver so far', others === 0 ? 'None' : String(others)],
        ['Issue reference', cleanReference(request.issue_reference)],
        ['Reason', request.reason.trim()],
      ]} />
      {refusal && <p className="mt-3 font-medium text-rose-800">{refusal}</p>}
      <p className="mt-3">
        {payment_method === 'cash'
          ? 'Cash trip: the platform commission goes back to the prepaid load. The driver keeps the cash, and the earned payout does not change.'
          : 'Digital trip: the driver share is taken back from the earned payout. The platform fee is recorded in the event only, and the prepaid load does not change.'}
      </p>
      {split?.wallet_kind === 'earned_payout' && after !== null && isPayoutBlocked(after) && (
        <p className="mt-2 font-medium text-rose-800">The earned payout ends below zero. Payouts are then blocked until later earned credits make up for it.</p>
      )}
      <p className="mt-2">
        The passenger is not refunded and no money moves. A provisional Team 5 event is queued in this demo and not sent. <strong>This cannot be undone.</strong>
      </p>
    </>
  )
}
