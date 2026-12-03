import { Link } from 'react-router'
import { Icon } from './Icon.tsx'

export type Crumb = { label: string; to?: string }

export function Breadcrumbs({ items }: { items: Crumb[] }) {
  return (
    <nav aria-label="Breadcrumb" className="mb-2">
      <ol className="flex flex-wrap items-center gap-1 text-xs text-slate-500">
        {items.map((item, index) => (
          <li key={item.label} className="flex items-center gap-1">
            {index > 0 && <Icon name="chevron" className="size-3 text-slate-400" />}
            {item.to
              ? <Link to={item.to} className="rounded hover:text-slate-900 hover:underline">{item.label}</Link>
              : <span aria-current="page" className="font-medium text-slate-700">{item.label}</span>}
          </li>
        ))}
      </ol>
    </nav>
  )
}
