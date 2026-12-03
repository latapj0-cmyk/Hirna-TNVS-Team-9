import type { InputHTMLAttributes } from 'react'
import { Icon } from './Icon.tsx'

export const CONTROL = 'min-h-9 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 shadow-card placeholder:text-slate-400 hover:border-slate-400'

export function TextField({ label, className = '', ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return (
    <label className={`block text-xs font-medium text-slate-700 ${className}`}>
      {label}
      <input className={`mt-1 block w-full ${CONTROL}`} {...props} />
    </label>
  )
}

export function SearchField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="relative block min-w-0 flex-1 sm:max-w-xs">
      <span className="sr-only">{label}</span>
      <Icon name="search" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" />
      <input type="search" value={value} placeholder={label} onChange={(event) => onChange(event.target.value)} className={`w-full pl-9 ${CONTROL}`} />
    </label>
  )
}

export function FilterSelect({ label, value, options, onChange }: { label: string; value: string; options: string[]; onChange: (value: string) => void }) {
  return (
    <label className="flex items-center gap-2 text-xs font-medium text-slate-600">
      {label}
      <select value={value} onChange={(event) => onChange(event.target.value)} className={CONTROL}>
        <option value="">All</option>
        {options.map((option) => <option key={option} value={option}>{option}</option>)}
      </select>
    </label>
  )
}
