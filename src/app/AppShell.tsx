import { useEffect, useRef, useState } from 'react'
import { Outlet, useNavigate } from 'react-router'
import { useAuth, useProfile } from './authContext.ts'
import { Sidebar } from './Sidebar.tsx'
import { flagTimeoutNotice } from './timeoutNotice.ts'
import { Topbar } from './Topbar.tsx'
import { useIdleTimeout } from './useIdleTimeout.ts'

export function AppShell() {
  const profile = useProfile()
  const { signOut } = useAuth()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const menuRef = useRef<HTMLButtonElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(false)

  useIdleTimeout(() => {
    flagTimeoutNotice()
    void signOut()
    void navigate('/login', { replace: true })
  })

  // Move focus into the mobile drawer, and back to the menu button when it closes.
  useEffect(() => {
    if (open) closeRef.current?.focus()
    else if (wasOpen.current) menuRef.current?.focus()
    wasOpen.current = open
  }, [open])

  // The drawer makes the page inert, so it must not survive a resize to the fixed-sidebar layout.
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 64rem)')
    const close = () => { if (desktop.matches) setOpen(false) }
    desktop.addEventListener('change', close)
    return () => desktop.removeEventListener('change', close)
  }, [])

  return (
    <div className="min-h-dvh">
      <a href="#main" className="sr-only z-50 rounded-lg bg-white px-3 py-2 text-sm font-medium focus:not-sr-only focus:fixed focus:top-2 focus:left-2">Skip to main content</a>

      {open && <button type="button" aria-label="Dismiss menu" tabIndex={-1} className="fixed inset-0 z-20 bg-slate-900/50 lg:hidden" onClick={() => setOpen(false)} />}

      <Sidebar profile={profile} open={open} closeRef={closeRef} onClose={() => setOpen(false)} onSignOut={() => void signOut()} />

      <div className="lg:ml-[240px]" inert={open}>
        <Topbar role={profile.role} open={open} menuRef={menuRef} onMenu={() => setOpen(true)} />
        <main id="main" tabIndex={-1} className="mx-auto max-w-[90rem] p-4 focus:outline-none lg:p-6">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
