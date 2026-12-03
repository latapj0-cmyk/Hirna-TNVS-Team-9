import type { ReactNode } from 'react'
import { Link, Navigate, Outlet, useLocation } from 'react-router'
import { Button } from '../components/ui/Button.tsx'
import { Card } from '../components/ui/Card.tsx'
import { ErrorState, Loading } from '../components/ui/StateViews.tsx'
import { can, type Permission } from '../lib/permissions/permissions.ts'
import { useAuth, useProfile } from './authContext.ts'
import { useBackend } from './backend/backendContext.ts'
import { DemoBadge } from './DemoBadge.tsx'
import { canOpen, type AppModule } from './modules.ts'

export function RequireAuth() {
  const { state, signOut, retryProfile } = useAuth()
  const location = useLocation()

  if (state.status === 'anonymous') return <Navigate to="/login" replace state={{ from: location.pathname }} />
  if (state.status === 'ready') return <Outlet />

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center p-6">
      <p className="mb-3 flex items-center justify-between gap-2 text-sm font-bold text-hirna-crimson">Hirna Fleet &amp; Dispatch<DemoBadge /></p>
      <Card>
        {state.status === 'loading' && <Loading label="Checking your session…" />}
        {state.status === 'error' && <ErrorState message={state.message} onRetry={retryProfile} />}
        {state.status === 'blocked' && (
          <p role="alert" className="text-sm">Your account has no active Team 9 profile. Ask an administrator for access.</p>
        )}
        {state.status !== 'loading' && (
          <Button variant="secondary" className="mt-3" onClick={() => void signOut()}>Sign out</Button>
        )}
      </Card>
    </main>
  )
}

export function Forbidden() {
  return (
    <Card title="Access restricted">
      <p className="text-sm text-slate-600">Your role does not include this screen.</p>
      <Link to="/dashboard" className="mt-2 inline-block rounded text-sm font-medium text-blue-700 hover:underline">Back to dashboard</Link>
    </Card>
  )
}

/** Route guard (usability only; RLS enforces data access). */
export function RequirePermission({ permission, children }: { permission: Permission; children: ReactNode }) {
  const { role } = useProfile()
  return can(role, permission) ? children : <Forbidden />
}

/** Route guard for a module screen, matching its sidebar visibility. */
export function RequireModule({ module, children }: { module: AppModule; children: ReactNode }) {
  const { role } = useProfile()
  const records = useBackend().records !== null
  return canOpen(role, module, records) ? children : <Forbidden />
}

/** Action/section guard. */
export function Can({ permission, children }: { permission: Permission; children: ReactNode }) {
  const { role } = useProfile()
  return can(role, permission) ? children : null
}
