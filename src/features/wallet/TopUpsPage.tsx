import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useBackend } from '../../app/backend/backendContext.ts'
import { Button } from '../../components/ui/Button.tsx'
import { Card } from '../../components/ui/Card.tsx'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.tsx'
import { DataTable } from '../../components/ui/DataTable.tsx'
import { SelectField, TextAreaField, TextField } from '../../components/ui/Field.tsx'
import { EmptyState } from '../../components/ui/StateViews.tsx'
import { useAsync } from '../../hooks/useAsync.ts'
import { newRequestId, RecordsError } from '../../lib/records.ts'
import { formatDateTime } from '../../utils/datetime.ts'
import { humanize } from '../../utils/format.ts'
import { MasterDetail, TableSection } from '../dispatch/components.tsx'
import { useSelection } from '../dispatch/useSelection.ts'
import { Details, FormError, LoadState } from '../records/shared.tsx'
import { CorrectionCard, type CorrectionDraft } from './CorrectionCard.tsx'
import { WalletHeader } from './parts.tsx'
import { cleanReference, formatCentavos, parsePesos, TOP_UP_MAX_CENTAVOS, TOP_UP_MIN_CENTAVOS, topUpProblems, WALLET_KIND_LABELS } from './rules.ts'
import type { TopUpDriver, TopUpOverview, TopUpView } from './types.ts'

const COLUMNS = ['Recorded', 'Driver', 'Amount', 'After corrections', 'Reference', 'Reason']

type Draft = { request_id: string; driver_id: string; amount: string; external_reference: string; reason: string }
/** The request ID belongs to what is typed. It stays the same until the top-up is recorded, so a retry cannot add a second one. */
const emptyDraft = (): Draft => ({ request_id: newRequestId(), driver_id: '', amount: '', external_reference: '', reason: '' })

export function TopUpsPage() {
  const repository = useBackend().records?.wallet
  const { data, error, loading, reload } = useAsync('wallet-top-ups', () => repository!.getTopUps())
  const { selectedId, select, clear, inspector } = useSelection()
  // Kept here, so that it survives a failed reload of the list.
  const [draft, setDraft] = useState(emptyDraft)
  /** By top-up, so that one is never sent for another. */
  const [corrections, setCorrections] = useState<Record<string, CorrectionDraft | undefined>>({})
  const selected = data?.top_ups.find((topUp) => topUp.id === selectedId)
  const owner = data?.drivers.find((driver) => driver.driver_id === selected?.driver_id)

  return (
    <>
      <WalletHeader view="/wallet/top-ups" title="Top-ups" description="Simulated additions to a driver's prepaid load, and their corrections." />
      <LoadState loading={loading} error={error} hasData={!!data} onRetry={reload} />
      {data && !error && (
        <MasterDetail
          inspector={inspector}
          detail={(
            <div className="space-y-4">
              {selected && <TopUpDetail topUp={selected} onClear={clear} />}
              {selected && owner && (
                <CorrectionCard
                  key={selected.id} topUp={selected} loadCentavos={owner.prepaid_load_centavos} history={owner.history} typed={corrections[selected.id]}
                  onDraft={(next) => setCorrections((all) => ({ ...all, [selected.id]: next }))} onChanged={reload}
                />
              )}
              <TopUpForm drivers={data.drivers} draft={draft} onDraft={setDraft} onChanged={reload} />
            </div>
          )}
        >
          <TableSection title="Recorded top-ups" description="Simulated: no payment was received. Top-ups are only ever added, never changed or removed. Select one to correct it.">
            {data.top_ups.length === 0 ? <EmptyState message="No top-up has been recorded." /> : <TopUpTable topUps={data.top_ups} selectedId={selectedId} onSelect={select} />}
          </TableSection>
        </MasterDetail>
      )}
    </>
  )
}

function TopUpTable({ topUps, selectedId, onSelect }: { topUps: TopUpOverview['top_ups']; selectedId: string | null; onSelect: (id: string) => void }) {
  return (
    <DataTable
      caption="Top-ups" columns={COLUMNS} total={topUps.length}
      rows={topUps.map((topUp) => ({
        id: topUp.id,
        cells: [
          formatDateTime(topUp.created_at), `${topUp.driver_code} · ${topUp.driver_name}`, formatCentavos(topUp.amount_centavos),
          formatCentavos(topUp.amount_centavos + topUp.net_correction_centavos), topUp.external_reference ?? '—', topUp.reason,
        ],
      }))}
      filters={['Driver']} selectedId={selectedId} onSelect={(row) => onSelect(row.id)}
      renderCell={(column, value) => (column === 'Reason'
        // The whole reason is in the details.
        ? <span className="line-clamp-2 min-w-40 break-words">{value}</span>
        : <span className={column === 'Driver' ? 'block min-w-28' : column === 'Reference' ? 'break-words' : 'whitespace-nowrap'}>{value}</span>)}
    />
  )
}

const code = (value: string): ReactNode => <code className="text-xs break-all">{value}</code>

function TopUpDetail({ topUp, onClear }: { topUp: TopUpView; onClear: () => void }) {
  return (
    <Card
      title="Selected top-up" description={`${topUp.driver_code} · ${topUp.driver_name}`}
      action={<button type="button" onClick={onClear} className="rounded text-xs font-medium text-blue-700 hover:underline">Clear selection</button>}
    >
      <Details items={[
        ['Amount', formatCentavos(topUp.amount_centavos)],
        ['Prepaid load after it', formatCentavos(topUp.balance_after_centavos)],
        ['Reason', topUp.reason],
        ['External reference', topUp.external_reference ?? 'None'],
        ['Recorded', formatDateTime(topUp.created_at)],
        ['Recorded by', humanize(topUp.recorded_by)],
        ['Transaction ID', code(topUp.id)],
        ['Ledger entry', code(topUp.wallet_transaction_id)],
      ]} />
    </Card>
  )
}

function TopUpForm({ drivers, draft, onDraft, onChanged }: { drivers: readonly TopUpDriver[]; draft: Draft; onDraft: (draft: Draft) => void; onChanged: () => void }) {
  const repository = useBackend().records?.wallet
  const [errors, setErrors] = useState<Record<string, string>>({})
  /** The amount to confirm, in centavos. */
  const [asking, setAsking] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const sending = useRef(false)
  const driver = drivers.find((candidate) => candidate.driver_id === draft.driver_id)
  const change = (part: Partial<Draft>) => { onDraft({ ...draft, ...part }); setErrors({}); setNotice(null) }

  function ask(event: FormEvent) {
    event.preventDefault()
    const amount = parsePesos(draft.amount)
    const problems = topUpProblems({ driver_id: driver?.driver_id ?? null, amount_centavos: amount, external_reference: draft.external_reference, reason: draft.reason })
    setErrors(problems)
    setNotice(null)
    setFailure(null)
    setAsking(Object.keys(problems).length === 0 ? amount : null)
  }

  /** One attempt per confirmation. The dialog closes on success; on failure it stays with the reason, and the same request can be tried again. */
  function save(target: TopUpDriver, amount: number) {
    if (sending.current || !repository) return
    sending.current = true
    setBusy(true)
    setFailure(null)
    void repository.recordTopUp({
      request_id: draft.request_id, driver_id: target.driver_id, amount_centavos: amount, external_reference: draft.external_reference, reason: draft.reason,
      seen_top_ups: target.top_up_count,
    }).then(
      ({ posted }) => {
        setNotice(posted ? `${formatCentavos(amount)} was added to the prepaid load of ${target.driver_name}. Simulated: no payment was received.` : 'This top-up was already recorded. Nothing was added again.')
        setAsking(null)
        onDraft(emptyDraft())
      },
      (cause: unknown) => {
        setFailure(cause instanceof Error ? cause.message : 'The top-up was not saved.')
        if (cause instanceof RecordsError) setErrors(cause.fields)
      },
    ).finally(() => { sending.current = false; setBusy(false); onChanged() })
  }

  return (
    <Card title="Record a top-up" description="Adds to the prepaid load only. Simulated: no payment is received.">
      <form onSubmit={ask} noValidate className="space-y-3">
        <SelectField
          label="Driver" value={draft.driver_id} error={errors.driver_id} onChange={(event) => change({ driver_id: event.target.value })}
          options={[{ value: '', label: 'Choose a driver' }, ...drivers.map((option) => ({ value: option.driver_id, label: `${option.driver_code} · ${option.driver_name} (${humanize(option.driver_status)})` }))]}
          hint={driver && `${WALLET_KIND_LABELS.prepaid_load}: ${formatCentavos(driver.prepaid_load_centavos)}`}
        />
        <TextField
          label="Amount (₱)" inputMode="decimal" autoComplete="off" value={draft.amount} error={errors.amount} onChange={(event) => change({ amount: event.target.value })}
          hint={`From ${formatCentavos(TOP_UP_MIN_CENTAVOS)} to ${formatCentavos(TOP_UP_MAX_CENTAVOS)} per top-up.`}
        />
        <TextField
          label="External reference (optional)" autoComplete="off" value={draft.external_reference} error={errors.external_reference}
          onChange={(event) => change({ external_reference: event.target.value })} hint="Can be used once per driver. Spacing and letter case make no difference."
        />
        <TextAreaField
          label="Reason" value={draft.reason} error={errors.reason} onChange={(event) => change({ reason: event.target.value })}
          hint="Saved permanently. Do not enter personal or account details."
        />
        {notice && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">{notice}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>Review top-up</Button>
          <Button variant="secondary" disabled={busy} onClick={() => { onDraft(emptyDraft()); setErrors({}); setNotice(null) }}>Clear form</Button>
        </div>
      </form>
      <ul className="mt-4 list-disc space-y-1 border-t border-slate-200 pt-3 pl-5 text-xs text-slate-500">
        <li>A driver of any status can be topped up. A top-up changes no driver or vehicle status and makes nobody eligible for dispatch.</li>
        <li>Trips that wait for prepaid load are not settled by it. Retry them in the settlement monitor.</li>
        <li>A recorded top-up cannot be edited or deleted. To put a mistake right, select it in the list and record a correction.</li>
      </ul>

      {asking !== null && driver && (
        <ConfirmDialog title="Record this top-up?" confirmLabel="Record top-up" tone="primary" busy={busy} onCancel={() => setAsking(null)} onConfirm={() => save(driver, asking)}>
          <Details items={[
            ['Driver', `${driver.driver_code} · ${driver.driver_name}`],
            ['Driver status, not changed', humanize(driver.driver_status)],
            ['Amount', formatCentavos(asking)],
            ['External reference', cleanReference(draft.external_reference) ?? 'None'],
            ['Prepaid load now', formatCentavos(driver.prepaid_load_centavos)],
            ['Prepaid load after', formatCentavos(driver.prepaid_load_centavos + asking)],
            ['Reason', draft.reason.trim()],
            ['Last top-up of this driver', driver.last_top_up
              ? `${formatCentavos(driver.last_top_up.amount_centavos)}, ${formatDateTime(driver.last_top_up.created_at)}${driver.last_top_up.external_reference ? `, ${driver.last_top_up.external_reference}` : ''}` : 'None'],
          ]} />
          <p className="mt-3">Simulated: no payment is received, no money moves and Team 5 is not told. The entry is permanent.</p>
          {failure && <div className="mt-3"><FormError message={failure} /></div>}
        </ConfirmDialog>
      )}
    </Card>
  )
}
