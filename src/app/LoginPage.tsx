import { useEffect, useState, type FormEvent } from 'react'
import { Navigate, useLocation } from 'react-router'
import { Button } from '../components/ui/Button.tsx'
import { TextField } from '../components/ui/Field.tsx'
import { Icon } from '../components/ui/Icon.tsx'
import { ROLE_LABELS } from '../lib/permissions/permissions.ts'
import { useAuth } from './authContext.ts'
import { useBackend } from './backend/backendContext.ts'
import { DemoBadge } from './DemoBadge.tsx'
import { clearTimeoutNotice, hasTimeoutNotice } from './timeoutNotice.ts'

function returnPath(state: unknown): string {
  if (state && typeof state === 'object' && 'from' in state && typeof state.from === 'string') return state.from
  return '/dashboard'
}

export function LoginPage() {
  const { state, signIn } = useAuth()
  const { demoAccounts } = useBackend()
  const demo = demoAccounts.length > 0
  const location = useLocation()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Read during render, remove after mount, so the notice shows exactly once.
  const [timedOut] = useState(hasTimeoutNotice)
  useEffect(() => clearTimeoutNotice(), [])

  if (state.status !== 'anonymous' && state.status !== 'loading') {
    return <Navigate to={returnPath(location.state)} replace />
  }

  async function attempt(account: string, secret: string) {
    setBusy(true)
    setError(null)
    try {
      setError(await signIn(account, secret))
    } catch {
      setError('Sign-in failed. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    void attempt(email.trim(), password)
  }

  return (
    <main className="flex min-h-dvh flex-col lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <div className="flex flex-col justify-between gap-8 bg-hirna-crimson p-6 text-white lg:p-12">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="flex size-10 items-center justify-center rounded-lg bg-white text-lg font-bold text-hirna-crimson">H</span>
          <p className="leading-tight">
            <span className="block text-base font-bold">Hirna</span>
            <span className="block text-sm text-white/80">Fleet &amp; Dispatch</span>
          </p>
        </div>
        <div className="hidden lg:block">
          <p className="max-w-md text-3xl leading-tight font-semibold">TNVS operations and driver management</p>
          <span aria-hidden="true" className="mt-4 block h-1 w-16 rounded bg-hirna-yellow" />
          <ul className="mt-6 space-y-3 text-sm text-white/90">
            <li className="flex items-center gap-3"><Icon name="driver" />Drivers, licensing and compliance</li>
            <li className="flex items-center gap-3"><Icon name="vehicle" />Fleet availability and maintenance</li>
            <li className="flex items-center gap-3"><Icon name="route" />Bookings, dispatch and trips</li>
          </ul>
        </div>
        <p className="hidden text-xs text-white/75 lg:block">Authorized Hirna personnel only.</p>
      </div>

      <div className="flex justify-center p-6 lg:items-center">
        <div className="h-fit w-full max-w-sm rounded-xl border border-slate-200 bg-white p-6 shadow-card">
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-xl font-semibold tracking-tight">Sign in</h1>
            <DemoBadge />
          </div>
          <p className="mt-1 mb-4 text-sm text-slate-500">
            {demo ? 'Choose a demo role. Accounts and records are fictional and nothing connects to Supabase.' : 'Use your Team 9 account.'}
          </p>
          {timedOut && (
            <p role="status" className="mb-4 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              <Icon name="clock" />
              Session expired due to inactivity
            </p>
          )}
          {demo ? (
            <ul className="space-y-2">
              {demoAccounts.map((account) => (
                <li key={account.role}>
                  <Button variant="secondary" disabled={busy} className="w-full flex-col !items-start !gap-0 py-2" onClick={() => void attempt(account.email, '')}>
                    <span className="font-semibold">{ROLE_LABELS[account.role]}</span>
                    <span className="text-xs font-normal text-slate-500">{account.fullName} (fictional)</span>
                  </Button>
                </li>
              ))}
              {error && <li role="alert" className="text-sm text-rose-800">{error}</li>}
            </ul>
          ) : (
            <form onSubmit={submit} className="space-y-4">
              <TextField label="Email" type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
              <TextField label="Password" type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
              <Button type="submit" disabled={busy} className="w-full">{busy ? 'Signing in…' : 'Sign in'}</Button>
            </form>
          )}
        </div>
      </div>
    </main>
  )
}
