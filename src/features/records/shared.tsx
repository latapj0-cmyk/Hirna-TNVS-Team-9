// Pieces used by both the driver and the vehicle screens.
import { useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useProfile } from '../../app/authContext.ts'
import { useBackend } from '../../app/backend/backendContext.ts'
import { Can } from '../../app/guards.tsx'
import { Button } from '../../components/ui/Button.tsx'
import { Card } from '../../components/ui/Card.tsx'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.tsx'
import { ErrorState, Loading } from '../../components/ui/StateViews.tsx'
import { StatusBadge } from '../../components/ui/StatusBadge.tsx'
import type { Check } from '../../lib/compliance.ts'
import { can } from '../../lib/permissions/permissions.ts'
import { CHECK_LABELS, OUTCOME_TONES } from './tones.ts'

const LINK_STYLES = {
  primary: 'bg-slate-900 text-white shadow-card hover:bg-slate-700',
  secondary: 'border border-slate-300 bg-white text-slate-700 shadow-card hover:bg-slate-50',
}

export function LinkButton({ to, variant = 'primary', children }: { to: string; variant?: keyof typeof LINK_STYLES; children: ReactNode }) {
  return <Link to={to} className={`inline-flex min-h-9 items-center justify-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium ${LINK_STYLES[variant]}`}>{children}</Link>
}

/** Restores the demo records after a confirmation. */
export function ResetDemoData({ onDone }: { onDone: () => void }) {
  const { records } = useBackend()
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  if (!records) return null

  return (
    <>
      <Button variant="secondary" onClick={() => { setError(null); setAsking(true) }}>Reset demo data</Button>
      {asking && (
        <ConfirmDialog
          title="Reset demo data?" confirmLabel="Reset" busy={busy} onCancel={() => setAsking(false)}
          onConfirm={() => {
            if (sending.current) return
            sending.current = true
            setBusy(true)
            void records.reset().then(
              () => { sending.current = false; setBusy(false); setAsking(false); onDone() },
              (cause: unknown) => { sending.current = false; setBusy(false); setError(cause instanceof Error ? cause.message : 'The reset failed.') },
            )
          }}
        >
          <p>All changes saved in this browser to drivers, vehicles, bookings, trips, wallets and share rates are replaced by the starting demo records. This includes trip history, the demo wallet ledger, simulated payment events, settlements, reversals, top-ups and corrections.</p>
          <p className="mt-2">A copy of the current records is saved first. If it cannot be saved, nothing is reset. The app has no screen to restore it.</p>
          {error && <p role="alert" className="mt-2 text-rose-800">{error}</p>}
        </ConfirmDialog>
      )}
    </>
  )
}

/** Loading and failure states for a record screen. Only the administrator can reset damaged data; nobody can reset newer data. */
export function LoadState({ loading, error, hasData, onRetry }: { loading: boolean; error: string | null; hasData: boolean; onRetry: () => void }) {
  const canReset = can(useProfile().role, 'drivers.manage')
  if (error) {
    return (
      <Card>
        <ErrorState message={error} onRetry={onRetry} />
        {/damaged/.test(error) && (
          <>
            <Can permission="drivers.manage"><ResetDemoData onDone={onRetry} /></Can>
            {!canReset && <p className="text-sm text-slate-600">Ask the administrator to reset the demo data.</p>}
          </>
        )}
      </Card>
    )
  }
  return loading && !hasData ? <Card><Loading /></Card> : null
}

export function NotFound({ what, to }: { what: string; to: string }) {
  return (
    <Card title={`${what} not found`}>
      <p className="text-sm text-slate-600">It may have been deleted.</p>
      <Link to={to} className="mt-2 inline-block rounded text-sm font-medium text-blue-700 hover:underline">{to === '/dispatch' ? 'Back to the dispatch board' : 'Back to the directory'}</Link>
    </Card>
  )
}

/** Screen-level note for roles that receive the reduced record. */
export function ReadOnlyNote() {
  const { role } = useProfile()
  return role === 'administrator' ? null : (
    <p className="mb-4 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">Read-only operational view. Some fields are only available to the administrator.</p>
  )
}

export function Details({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
      {items.map(([term, value]) => (
        <div key={term} className="min-w-0">
          <dt className="text-xs font-medium text-slate-500">{term}</dt>
          <dd className="text-sm break-words whitespace-pre-line text-slate-900">{value === null || value === '' ? <span className="text-slate-400">Not recorded</span> : value}</dd>
        </div>
      ))}
    </dl>
  )
}

export function CheckList({ checks }: { checks: Check[] }) {
  return (
    <ul className="divide-y divide-slate-100">
      {checks.map((check) => (
        <li key={check.label} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
          <div className="min-w-0">
            <p className="text-sm font-medium text-slate-800">{check.label}</p>
            <p className="text-xs text-slate-500">{check.detail}</p>
          </div>
          <StatusBadge tone={OUTCOME_TONES[check.outcome]} label={check.badge ?? CHECK_LABELS[check.outcome]} />
        </li>
      ))}
    </ul>
  )
}

export function FormError({ message }: { message: string | null }) {
  return message ? <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{message}</p> : null
}
