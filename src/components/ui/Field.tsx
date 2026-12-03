import { useId, type InputHTMLAttributes, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react'
import { Icon } from './Icon.tsx'

export const CONTROL = 'min-h-9 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 shadow-card placeholder:text-slate-400 hover:border-slate-400'

type Labelled = { label: string; error?: string; hint?: string }

function FieldMessage({ id, error, hint }: { id: string; error?: string; hint?: string }) {
  if (!error && !hint) return null
  return <span id={id} className={`mt-1 block font-normal ${error ? 'text-rose-700' : 'text-slate-500'}`}>{error ?? hint}</span>
}

const described = (id: string, { error, hint }: { error?: string; hint?: string }) => ({
  'aria-invalid': error ? true : undefined,
  'aria-describedby': error || hint ? id : undefined,
})

export function TextField({ label, error, hint, className = '', ...props }: InputHTMLAttributes<HTMLInputElement> & Labelled) {
  const id = useId()
  return (
    <div className={`text-xs font-medium text-slate-700 ${className}`}>
      <label className="block">
        {label}
        <input className={`mt-1 block w-full ${CONTROL} disabled:bg-slate-100`} {...described(id, { error, hint })} {...props} />
      </label>
      <FieldMessage id={id} error={error} hint={hint} />
    </div>
  )
}

export function SelectField({ label, error, hint, options, className = '', ...props }: SelectHTMLAttributes<HTMLSelectElement> & Labelled & { options: readonly { value: string; label: string }[] }) {
  const id = useId()
  return (
    <div className={`text-xs font-medium text-slate-700 ${className}`}>
      <label className="block">
        {label}
        <select className={`mt-1 block w-full ${CONTROL} disabled:bg-slate-100`} {...described(id, { error, hint })} {...props}>
          {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>
      <FieldMessage id={id} error={error} hint={hint} />
    </div>
  )
}

export function TextAreaField({ label, error, hint, className = '', ...props }: TextareaHTMLAttributes<HTMLTextAreaElement> & Labelled) {
  const id = useId()
  return (
    <div className={`text-xs font-medium text-slate-700 ${className}`}>
      <label className="block">
        {label}
        <textarea rows={3} className={`mt-1 block w-full ${CONTROL}`} {...described(id, { error, hint })} {...props} />
      </label>
      <FieldMessage id={id} error={error} hint={hint} />
    </div>
  )
}

export function SearchField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="relative block min-w-48 flex-1 sm:max-w-xs">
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
