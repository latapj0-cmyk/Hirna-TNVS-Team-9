import { useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { useBackend } from '../../app/backend/backendContext.ts'
import { Button } from '../../components/ui/Button.tsx'
import { Card } from '../../components/ui/Card.tsx'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.tsx'
import { PageHeader } from '../../components/ui/PageHeader.tsx'
import { StatusBadge } from '../../components/ui/StatusBadge.tsx'
import { useAsync } from '../../hooks/useAsync.ts'
import { formatDate, formatDateTime } from '../../utils/datetime.ts'
import { humanize } from '../../utils/format.ts'
import { DocumentTable } from '../records/documents.tsx'
import { CheckList, Details, FormError, LinkButton, LoadState, NotFound, ReadOnlyNote } from '../records/shared.tsx'
import { OUTCOME_TONES } from '../records/tones.ts'
import { ELIGIBILITY_LABELS, fullName, inSentence } from './rules.ts'
import { driverStatusTone } from './tones.ts'

export function DriverProfilePage() {
  const { id = '' } = useParams()
  const repository = useBackend().records?.drivers
  const navigate = useNavigate()
  const { data, error, loading, reload } = useAsync(`driver-${id}`, () => repository!.get(id))
  const [asking, setAsking] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  if (error || data === undefined) return <LoadState loading={loading} error={error} hasData={false} onRetry={reload} />
  if (data === null) return <NotFound what="Driver" to="/drivers" />
  const full = data.full

  function remove() {
    setAsking(false)
    void repository!.remove(id).then(
      () => void navigate('/drivers'),
      (cause: unknown) => setFailure(cause instanceof Error ? cause.message : 'The driver was not deleted.'),
    )
  }

  return (
    <>
      <PageHeader
        title={fullName(data)}
        description={data.driver_code}
        breadcrumbs={[{ label: 'Dashboard', to: '/dashboard' }, { label: 'Driver Information', to: '/drivers' }, { label: data.driver_code }]}
        action={full && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" className="!text-rose-700" disabled={data.hasTripHistory || data.hasFinancialRecords} onClick={() => { setFailure(null); setAsking(true) }}>Delete</Button>
            <LinkButton to={`/drivers/${id}/edit`}>Edit driver</LinkButton>
          </div>
        )}
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <StatusBadge tone={driverStatusTone(data.status)} label={humanize(data.status)} />
        <StatusBadge tone={OUTCOME_TONES[data.eligibility]} label={ELIGIBILITY_LABELS[data.eligibility]} />
        {data.onActiveTrip && <StatusBadge tone="warn" label="On an open trip" />}
        {data.needsReview && <StatusBadge tone="bad" label="Needs administrative review" />}
        {full && (data.hasTripHistory || data.hasFinancialRecords) && <span className="text-xs text-slate-500">A driver with trip records, wallet history or a wallet balance cannot be deleted. Set the status to Inactive instead.</span>}
      </div>
      {data.needsReview && (
        <div role="alert" className="mb-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
          <p className="font-semibold">Needs administrative review</p>
          <p>This driver is on an open trip and does not meet every requirement: {data.checks.filter((check) => check.outcome !== 'met').map((check) => `${check.label} (${inSentence(check.detail)})`).join(', ')}.</p>
          <p>The trip has not been changed, and the driver is not eligible for new dispatch while this applies. What to do about the current trip has not been decided.</p>
        </div>
      )}
      <FormError message={failure} />
      <ReadOnlyNote />

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Eligibility" description="Derived from the recorded status and documents">
          <CheckList checks={data.checks} />
          <h3 className="mt-4 mb-2 border-t border-slate-200 pt-3 text-xs font-semibold text-slate-500">Not yet decided (does not change the result)</h3>
          <CheckList checks={data.unresolved} />
        </Card>
        <Card title="Driver details">
          <Details items={[
            ['Driver code', data.driver_code],
            ['Full name', fullName(data)],
            ...('mobile_number' in data ? [['Mobile number', data.mobile_number ?? null] satisfies [string, string | null]] : []),
            ['LTO license valid until', data.license_valid_until && formatDate(data.license_valid_until)],
            ...(full ? [
              ['Email', full.email],
              ['LTO license number', full.lto_license_number],
              ['LTO DL codes', full.lto_dl_codes.join(', ')],
              ['LTFRB accreditation number', full.ltfrb_accreditation_number],
              ['Registered', formatDateTime(full.created_at)],
              ['Last updated', formatDateTime(full.updated_at)],
              ['Administrative notes', full.notes],
            ] satisfies [string, string | null][] : []),
          ]} />
        </Card>
      </div>
      {full && <Card title="Documents" className="mt-4"><DocumentTable documents={full.documents} /></Card>}

      {asking && (
        <ConfirmDialog title={`Delete ${data.driver_code}?`} confirmLabel="Delete driver" onCancel={() => setAsking(false)} onConfirm={remove}>
          <p>This removes the demo record for {fullName(data)}, its documents and its empty wallet. Only a demo data reset brings it back.</p>
        </ConfirmDialog>
      )}
    </>
  )
}
