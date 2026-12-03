import type { ReactNode } from 'react'
import { Breadcrumbs, type Crumb } from './Breadcrumbs.tsx'

type Props = {
  title: string
  description?: string
  /** Operational state of the screen, for example the last refresh time. */
  status?: string
  breadcrumbs?: Crumb[]
  action?: ReactNode
}

export function PageHeader({ title, description, status, breadcrumbs, action }: Props) {
  return (
    <header className="mb-5">
      {breadcrumbs && <Breadcrumbs items={breadcrumbs} />}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          {description && <p className="mt-0.5 max-w-2xl text-sm text-slate-600">{description}</p>}
          {status && <p className="mt-1 text-xs text-slate-500">{status}</p>}
        </div>
        {action}
      </div>
    </header>
  )
}
