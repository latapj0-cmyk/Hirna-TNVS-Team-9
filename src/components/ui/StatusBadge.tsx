export type Tone = 'good' | 'warn' | 'bad' | 'neutral'

const TONES: Record<Tone, { box: string; dot: string }> = {
  good: { box: 'bg-emerald-50 text-emerald-800 ring-emerald-600/25', dot: 'bg-emerald-600' },
  warn: { box: 'bg-amber-50 text-amber-900 ring-amber-600/30', dot: 'bg-amber-500' },
  bad: { box: 'bg-rose-50 text-rose-800 ring-rose-600/25', dot: 'bg-rose-600' },
  neutral: { box: 'bg-slate-50 text-slate-700 ring-slate-500/25', dot: 'bg-slate-400' },
}

export function StatusBadge({ tone, label }: { tone: Tone; label: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset ${TONES[tone].box}`}>
      <span aria-hidden="true" className={`size-1.5 rounded-full ${TONES[tone].dot}`} />
      {label}
    </span>
  )
}
