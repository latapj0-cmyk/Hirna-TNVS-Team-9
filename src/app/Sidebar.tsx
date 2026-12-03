import type { Ref } from 'react'
import { Link, useLocation } from 'react-router'
import { Icon } from '../components/ui/Icon.tsx'
import { useBackend } from './backend/backendContext.ts'
import { ROLE_LABELS } from '../lib/permissions/permissions.ts'
import type { Profile } from '../types/domain.ts'
import { moduleForPath, moduleLabel, modulesFor, type ModuleGroup } from './modules.ts'

const GROUPS: readonly ModuleGroup[] = ['Overview', 'Operations', 'Finance & Supply', 'Administration']

type Props = {
  profile: Profile
  open: boolean
  closeRef: Ref<HTMLButtonElement>
  onClose: () => void
  onSignOut: () => void
}

export function Sidebar({ profile, open, closeRef, onClose, onSignOut }: Props) {
  const active = moduleForPath(useLocation().pathname)
  const modules = modulesFor(profile.role, useBackend().records !== null)

  return (
    <aside
      id="sidebar"
      onKeyDown={(event) => { if (event.key === 'Escape') onClose() }}
      // Visibility is only transitioned when closing: while opening it must apply at once, or focus() is ignored.
      className={`on-crimson fixed inset-y-0 left-0 z-30 flex w-[240px] flex-col bg-hirna-crimson text-white motion-reduce:transition-none lg:visible lg:translate-x-0 ${open ? 'visible translate-x-0 transition-[translate]' : 'invisible -translate-x-full transition-[translate,visibility]'}`}
    >
      <div className="flex h-14 items-center justify-between gap-2 border-b border-white/15 px-4">
        <div className="flex items-center gap-2.5">
          <span aria-hidden="true" className="flex size-8 items-center justify-center rounded-lg bg-white text-base font-bold text-hirna-crimson">H</span>
          <p className="leading-tight">
            <span className="block text-sm font-bold">Hirna</span>
            <span className="block text-xs text-white/80">Fleet &amp; Dispatch</span>
          </p>
        </div>
        <button ref={closeRef} type="button" aria-label="Close menu" className="rounded-lg p-1.5 hover:bg-white/10 lg:hidden" onClick={onClose}>
          <Icon name="close" className="size-5" />
        </button>
      </div>

      <nav aria-label="Main" className="flex-1 overflow-y-auto px-3 py-3">
        {GROUPS.map((group) => {
          const items = modules.filter((module) => module.group === group)
          if (items.length === 0) return null
          return (
            <div key={group} className="mb-3 last:mb-0">
              <p className="px-3 pb-1 text-[0.6875rem] font-semibold tracking-wider text-white/70 uppercase">{group}</p>
              <ul className="space-y-0.5">
                {items.map((module) => {
                  const current = module.key === active?.key
                  return (
                    <li key={module.key}>
                      <Link
                        to={module.path}
                        onClick={onClose}
                        aria-current={current ? 'page' : undefined}
                        className={`flex items-center gap-2.5 rounded-full px-3 py-1.5 text-[0.8125rem] leading-5 font-medium ${current ? 'bg-hirna-yellow text-slate-900' : 'text-white/95 hover:bg-white/10'}`}
                      >
                        <Icon name={module.icon} />
                        {moduleLabel(module, profile.role)}
                      </Link>
                    </li>
                  )
                })}
              </ul>
            </div>
          )
        })}
      </nav>

      <div className="border-t border-white/15 bg-hirna-crimson-dark p-3">
        <p className="truncate text-sm font-semibold">{profile.full_name}</p>
        <p className="text-xs tracking-wide text-white/80 uppercase">{ROLE_LABELS[profile.role]}</p>
        <button type="button" onClick={onSignOut} className="mt-2 flex w-full items-center justify-center gap-2 rounded-lg border border-white/30 px-3 py-1.5 text-sm font-medium hover:bg-white/10">
          <Icon name="logout" />
          Sign out
        </button>
      </div>
    </aside>
  )
}
