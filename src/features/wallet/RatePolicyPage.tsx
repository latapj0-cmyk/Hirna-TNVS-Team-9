import { useRef, useState, type FormEvent } from 'react'
import { useBackend } from '../../app/backend/backendContext.ts'
import { Button } from '../../components/ui/Button.tsx'
import { Card } from '../../components/ui/Card.tsx'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.tsx'
import { DataTable } from '../../components/ui/DataTable.tsx'
import { SelectField, TextField } from '../../components/ui/Field.tsx'
import { StatusBadge } from '../../components/ui/StatusBadge.tsx'
import { useAsync } from '../../hooks/useAsync.ts'
import type { ServiceType } from '../../types/database.ts'
import { formatDateTime } from '../../utils/datetime.ts'
import { humanize } from '../../utils/format.ts'
import { MasterDetail, TableSection } from '../dispatch/components.tsx'
import { FormError, LoadState } from '../records/shared.tsx'
import { WalletHeader } from './parts.tsx'
import { formatShare, parseShare, SERVICE_TYPES } from './rules.ts'
import type { FareSplitRule } from './types.ts'

const COLUMNS = ['Service', 'Driver share', 'State', 'From', 'Until', 'Set by']

export function RatePolicyPage() {
  const repository = useBackend().records?.wallet
  const { data, error, loading, reload } = useAsync('wallet-rates', () => repository!.listRates())
  const panel = useRef<HTMLDivElement>(null)

  return (
    <>
      <WalletHeader view="/wallet/rates" title="Share rates" description="The driver's share of the fare, per service type." />
      <LoadState loading={loading} error={error} hasData={!!data} onRetry={reload} />
      {data && !error && (
        <MasterDetail inspector={panel} detail={<RateForm rules={data} onSaved={reload} />}>
          <TableSection title="Rates and history" description="A change closes the current rate and adds a new one. Past rates are kept.">
            <DataTable
              caption="Share rates" columns={COLUMNS} total={data.length}
              rows={data.map((rule) => ({
                id: rule.id,
                cells: [
                  humanize(rule.service_type), formatShare(rule.driver_share_bps), rule.is_active ? 'Current' : 'Past', formatDateTime(rule.effective_from),
                  rule.effective_until ? formatDateTime(rule.effective_until) : '—', rule.changed_by === 'demo_default' ? 'Starting policy' : 'Administrator',
                ],
              }))}
              filters={['Service', 'State']}
              renderCell={(column, value) => {
                if (column === 'State') return <StatusBadge tone={value === 'Current' ? 'good' : 'neutral'} label={value} />
                return column === 'From' || column === 'Until' ? value : <span className="whitespace-nowrap">{value}</span>
              }}
            />
          </TableSection>
        </MasterDetail>
      )}
    </>
  )
}

function RateForm({ rules, onSaved }: { rules: readonly FareSplitRule[]; onSaved: () => void }) {
  const repository = useBackend().records?.wallet
  const [service, setService] = useState<ServiceType>('city_ride')
  const [share, setShare] = useState('')
  const [asking, setAsking] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  /** Why the confirmed save failed. Shown in the dialog, which stays open for another try. */
  const [failure, setFailure] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const current = rules.find((rule) => rule.service_type === service && rule.is_active)

  function ask(event: FormEvent) {
    event.preventDefault()
    setSaved(null)
    setFailure(null)
    const bps = parseShare(share)
    setError(bps === null ? 'Enter a driver share above 0% and up to 100%, with at most two decimals.' : null)
    setAsking(bps)
  }

  function save(bps: number) {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    setFailure(null)
    void repository!.setRate(service, bps).then(
      () => { setSaved(`${humanize(service)} is now ${formatShare(bps)} for new assignments.`); setShare(''); setAsking(null); onSaved() },
      (cause: unknown) => setFailure(cause instanceof Error ? cause.message : 'The rate was not saved.'),
    ).finally(() => { sending.current = false; setBusy(false) })
  }

  return (
    <Card title="Change a rate" description="Applies to trips assigned after the change">
      <form onSubmit={ask} className="space-y-3">
        <SelectField
          label="Service type" value={service} onChange={(event) => { setService(event.target.value as ServiceType); setError(null); setSaved(null) }}
          options={SERVICE_TYPES.map((value) => ({ value, label: humanize(value) }))}
        />
        <TextField
          label="Driver share (%)" inputMode="decimal" autoComplete="off" value={share} onChange={(event) => setShare(event.target.value)}
          hint={current && `Current: ${formatShare(current.driver_share_bps)}. The rest is the platform fee.`}
        />
        <FormError message={error} />
        {saved && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">{saved}</p>}
        <Button type="submit" disabled={busy}>Change rate</Button>
      </form>
      <ul className="mt-4 list-disc space-y-1 border-t border-slate-200 pt-3 pl-5 text-xs text-slate-500">
        <li>Trips already assigned keep the rate saved with them.</li>
        <li>Older trips without a saved rate do not get one.</li>
        <li>A Metered Taxi rate cannot be used until a second person has verified the meter reading, which is not built.</li>
      </ul>

      {asking !== null && (
        <ConfirmDialog title="Change the share rate?" confirmLabel="Change rate" tone="primary" busy={busy} onCancel={() => setAsking(null)} onConfirm={() => save(asking)}>
          <p>{humanize(service)}: {current && formatShare(current.driver_share_bps)} → {formatShare(asking)} for the driver. Trips already assigned are not affected.</p>
          {failure && <div className="mt-3"><FormError message={failure} /></div>}
        </ConfirmDialog>
      )}
    </Card>
  )
}
