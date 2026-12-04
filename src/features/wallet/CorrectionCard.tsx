import { useRef, useState, type FormEvent } from 'react'
import { useBackend } from '../../app/backend/backendContext.ts'
import { Button } from '../../components/ui/Button.tsx'
import { Card } from '../../components/ui/Card.tsx'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.tsx'
import { SelectField, TextAreaField, TextField } from '../../components/ui/Field.tsx'
import { newRequestId, RecordsError } from '../../lib/records.ts'
import { formatDateTime } from '../../utils/datetime.ts'
import { humanize } from '../../utils/format.ts'
import { Details, FormError } from '../records/shared.tsx'
import { CompensationHistory } from './parts.tsx'
import {
  cleanReference, correctionLimits, correctionProblems, correctionRefusal, formatCentavos, formatEntry, formatNet, isIssueUsed, ISSUE_USED, netCorrection, parsePesos,
} from './rules.ts'
import type { CompensationView, CorrectionRequest, TopUpView } from './types.ts'

export type CorrectionDraft = { request_id: string; direction: '' | 'credit' | 'debit'; amount: string; issue_reference: string; reason: string }
const EMPTY: CorrectionDraft = { request_id: '', direction: '', amount: '', issue_reference: '', reason: '' }

type Props = {
  topUp: TopUpView; loadCentavos: number
  /** Every correction and reversal of the driver. */
  history: readonly CompensationView[]
  typed: CorrectionDraft | undefined; onDraft: (draft: CorrectionDraft | undefined) => void; onChanged: () => void
}

/** The corrections of one top-up, and the form for another one. */
export function CorrectionCard({ topUp, loadCentavos, history, typed, onDraft, onChanged }: Props) {
  const draft = typed ?? EMPTY
  const repository = useBackend().records?.wallet
  const [errors, setErrors] = useState<Record<string, string>>({})
  /** The correction to confirm. */
  const [asking, setAsking] = useState<Omit<CorrectionRequest, 'seen_corrections' | 'seen_reversals'> | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const sending = useRef(false)
  const { amount_centavos: original, net_correction_centavos: net, corrections } = topUp
  const limits = correctionLimits(original, net)
  // The request ID belongs to what is typed. It stays the same until the correction is recorded, so a retry cannot add a second one.
  const change = (part: Partial<CorrectionDraft>) => {
    onDraft({ ...draft, ...part, request_id: draft.request_id || newRequestId() })
    setErrors({})
    setNotice(null)
  }

  function ask(event: FormEvent) {
    event.preventDefault()
    const direction = draft.direction || null
    const amount = parsePesos(draft.amount)
    const problems: Record<string, string> = correctionProblems({ direction, amount_centavos: amount, issue_reference: draft.issue_reference, reason: draft.reason })
    const terms = direction && amount ? { direction, amount_centavos: amount } : null
    const refusal = terms && correctionRefusal(original, net, loadCentavos, terms)
    if (refusal) problems.amount = refusal
    if (isIssueUsed(draft.issue_reference, history)) problems.issue_reference = ISSUE_USED
    setErrors(problems)
    setNotice(null)
    setFailure(null)
    setAsking(terms && Object.keys(problems).length === 0
      ? { request_id: draft.request_id, top_up_id: topUp.id, ...terms, issue_reference: draft.issue_reference, reason: draft.reason } : null)
  }

  /** One attempt per confirmation. The dialog closes on success; on failure it stays with the reason, and the same request can be tried again. */
  function save(request: NonNullable<typeof asking>) {
    if (sending.current || !repository) return
    sending.current = true
    setBusy(true)
    setFailure(null)
    // What the dialog shows now, which after a failure is newer than when it was opened.
    const seen_reversals = history.filter((item) => item.kind === 'reversal').length
    void repository.recordCorrection({ ...request, seen_corrections: corrections.length, seen_reversals }).then(
      ({ posted }) => {
        setNotice(posted ? `The correction of ${formatEntry(request)} is recorded. Its Team 5 event is queued in this demo only.` : 'This correction was already recorded. Nothing was added again.')
        setAsking(null)
        onDraft(undefined)
      },
      (cause: unknown) => {
        setFailure(cause instanceof Error ? cause.message : 'The correction was not saved.')
        if (cause instanceof RecordsError) setErrors(cause.fields)
      },
    ).finally(() => { sending.current = false; setBusy(false); onChanged() })
  }

  return (
    <Card title="Corrections of this top-up" description="The top-up stays as recorded. Each correction adds its own ledger entry.">
      <Details items={[
        ['Original amount', formatCentavos(original)],
        ['All corrections', formatNet(net)],
        ['Amount after corrections', formatCentavos(original + net)],
        ['Prepaid load of the driver now', formatCentavos(loadCentavos)],
      ]} />

      {corrections.length === 0 ? <p className="mt-3 text-sm text-slate-500">No correction has been recorded.</p> : (
        <ol aria-label="Recorded corrections" className="mt-3 space-y-3 border-t border-slate-200 pt-3 text-sm text-slate-700">
          {corrections.map((correction) => (
            <li key={correction.id} className="break-words">
              <span className="font-medium">{correction.sequence}. {formatEntry(correction)}</span> · {correction.issue_reference}
              <span className="block">{correction.reason}</span>
              <span className="block text-xs text-slate-500">
                {formatDateTime(correction.created_at)} · {humanize(correction.recorded_by)} · load after it {formatCentavos(correction.balance_after_centavos)}
              </span>
              {correction.outbox_event && (
                <span className="block text-xs text-slate-500">
                  Team 5 event <code>{correction.outbox_event.event_type}</code>: provisional and simulated, queued, {correction.outbox_event.attempts} delivery attempts
                </span>
              )}
              <code className="block text-xs break-all text-slate-500">{correction.id}</code>
            </li>
          ))}
        </ol>
      )}

      <CompensationHistory
        title="Other corrections and reversals of this driver" items={history.filter((item) => item.original_id !== topUp.id)}
        note="Check that none of them already put the same mistake right."
      />

      <form onSubmit={ask} noValidate aria-label="Record a correction" className="mt-4 space-y-3 border-t border-slate-200 pt-3">
        <SelectField
          label="Correction" value={draft.direction} error={errors.direction} onChange={(event) => change({ direction: event.target.value as CorrectionDraft['direction'] })}
          options={[{ value: '', label: 'Choose what to do' }, { value: 'debit', label: 'Take load away' }, { value: 'credit', label: 'Add load' }]}
        />
        <TextField
          label="Correction amount (₱)" inputMode="decimal" autoComplete="off" value={draft.amount} error={errors.amount} onChange={(event) => change({ amount: event.target.value })}
          hint={`This top-up: up to ${formatCentavos(limits.debit)} can be taken away and up to ${formatCentavos(limits.credit)} added. Never more than the prepaid load can be taken away.`}
        />
        <TextField
          label="Issue reference" autoComplete="off" value={draft.issue_reference} error={errors.issue_reference} onChange={(event) => change({ issue_reference: event.target.value })}
          hint="Names the mistake. Can be used once per driver, in corrections and reversals together. Spacing and letter case make no difference."
        />
        <TextAreaField
          label="Correction reason" value={draft.reason} error={errors.reason} onChange={(event) => change({ reason: event.target.value })}
          hint="Saved permanently. Do not enter personal or account details."
        />
        {notice && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">{notice}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>Review correction</Button>
          <Button variant="secondary" disabled={busy} onClick={() => { onDraft(undefined); setErrors({}); setNotice(null) }}>Clear correction</Button>
        </div>
      </form>

      {asking && (
        <ConfirmDialog title="Record this correction?" confirmLabel="Record correction" tone="primary" busy={busy} onCancel={() => setAsking(null)} onConfirm={() => save(asking)}>
          <Details items={[
            ['Driver', `${topUp.driver_code} · ${topUp.driver_name}`],
            ['Original top-up, not changed', `${formatCentavos(original)}, ${formatDateTime(topUp.created_at)}`],
            ['Corrections so far', corrections.length === 0 ? 'None' : `${corrections.length}, together ${formatNet(net)}`],
            ['This correction', formatEntry(asking)],
            ['Amount after corrections', formatCentavos(original + net + netCorrection([asking]))],
            ['Prepaid load now', formatCentavos(loadCentavos)],
            ['Prepaid load after', formatCentavos(loadCentavos + netCorrection([asking]))],
            ['Issue reference', cleanReference(asking.issue_reference)],
            ['Reason', asking.reason.trim()],
          ]} />
          <p className="mt-3">Simulated: no money moves. A provisional Team 5 event is queued in this demo and not sent. The entry is permanent.</p>
          {failure && <div className="mt-3"><FormError message={failure} /></div>}
        </ConfirmDialog>
      )}
    </Card>
  )
}
