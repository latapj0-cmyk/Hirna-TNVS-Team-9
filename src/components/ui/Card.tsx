import { useId, type ReactNode } from 'react'

type Props = {
  title?: string
  description?: string
  action?: ReactNode
  children: ReactNode
  className?: string
}

export function Card({ title, description, action, children, className = '' }: Props) {
  const headingId = useId()
  return (
    <section aria-labelledby={title ? headingId : undefined} className={`min-w-0 rounded-xl border border-slate-200 bg-white shadow-card ${className}`}>
      {title && (
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
          <div className="min-w-0">
            <h2 id={headingId} className="text-sm font-semibold text-slate-900">{title}</h2>
            {description && <p className="text-xs text-slate-500">{description}</p>}
          </div>
          {action}
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  )
}
