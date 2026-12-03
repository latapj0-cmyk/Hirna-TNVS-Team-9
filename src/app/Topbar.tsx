import { useState, type Ref } from 'react'
import { useLocation } from 'react-router'
import { Icon } from '../components/ui/Icon.tsx'
import { formatDate, manilaDate } from '../utils/datetime.ts'
import { DemoBadge } from './DemoBadge.tsx'
import { moduleForPath, moduleLabel } from './modules.ts'
import type { Team9Role } from '../types/database.ts'

type Props = { role: Team9Role; open: boolean; menuRef: Ref<HTMLButtonElement>; onMenu: () => void }

export function Topbar({ role, open, menuRef, onMenu }: Props) {
  const module = moduleForPath(useLocation().pathname)

  const [today] = useState(() => formatDate(manilaDate(new Date())))

  return (
    <header className="sticky top-0 z-10 flex h-14 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 lg:px-6">
      <div className="flex min-w-0 items-center gap-3">
        <button ref={menuRef} type="button" aria-label="Open menu" aria-expanded={open} aria-controls="sidebar" className="-ml-1 rounded-lg p-1.5 text-slate-700 hover:bg-slate-100 lg:hidden" onClick={onMenu}>
          <Icon name="menu" className="size-5" />
        </button>
        <p className="min-w-0 truncate text-sm">
          {module && <span className="hidden text-slate-500 sm:inline">{module.group} / </span>}
          <span className="font-semibold text-slate-900">{module ? moduleLabel(module, role) : 'Hirna Fleet & Dispatch'}</span>
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-3">
        <DemoBadge />
        <p className="hidden items-center gap-1.5 text-xs text-slate-600 md:flex">
          <Icon name="calendar" className="size-3.5 text-slate-400" />
          {today} · Asia/Manila
        </p>
      </div>
    </header>
  )
}
