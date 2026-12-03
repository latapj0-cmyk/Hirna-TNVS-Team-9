import type { ButtonHTMLAttributes } from 'react'

type Variant = 'primary' | 'secondary'

const STYLES: Record<Variant, string> = {
  primary: 'bg-slate-900 text-white shadow-card hover:bg-slate-700',
  secondary: 'border border-slate-300 bg-white text-slate-700 shadow-card hover:bg-slate-50 hover:border-slate-400',
}

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }

export function Button({ variant = 'primary', className = '', type = 'button', ...props }: Props) {
  return (
    <button
      type={type}
      className={`inline-flex min-h-9 items-center justify-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${STYLES[variant]} ${className}`}
      {...props}
    />
  )
}
