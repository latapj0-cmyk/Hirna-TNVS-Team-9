import { useEffect, useState, type FormEvent } from 'react'
import { Navigate, useLocation } from 'react-router'
import { Button } from '../components/ui/Button.tsx'
import { TextField } from '../components/ui/Field.tsx'
import { Icon } from '../components/ui/Icon.tsx'
import { useAuth } from './authContext.ts'
import { clearTimeoutNotice, hasTimeoutNotice } from './timeoutNotice.ts'

function returnPath(state: unknown): string {
  if (state && typeof state === 'object' && 'from' in state && typeof state.from === 'string') return state.from
  return '/dashboard'
}

export function LoginPage() {
  const { state, signIn } = useAuth()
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

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      setError(await signIn(email.trim(), password))
    } catch {
      setError('Sign-in failed. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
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
          <h1 className="text-xl font-semibold tracking-tight">Sign in</h1>
          <p className="mt-1 mb-4 text-sm text-slate-500">Use your Team 9 account.</p>
          {timedOut && (
            <p role="status" className="mb-4 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              <Icon name="clock" />
              Session expired due to inactivity
            </p>
          )}
          <form onSubmit={(event) => void submit(event)} className="space-y-4">
            <TextField label="Email" type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
            <TextField label="Password" type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
            <Button type="submit" disabled={busy} className="w-full">{busy ? 'Signing in…' : 'Sign in'}</Button>
          </form>
        </div>
      </div>
    </main>
  )
}
