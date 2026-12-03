import { useBackend } from './backend/backendContext.ts'

/** Shown on every screen in mock mode, so demo figures are never mistaken for operational data. */
export function DemoBadge({ className = '' }: { className?: string }) {
  if (useBackend().mode !== 'mock') return null
  return (
    <span title="Fictional sample data. Not connected to Supabase." className={`inline-block shrink-0 rounded-md bg-hirna-yellow px-2 py-1 text-xs font-bold tracking-wide text-slate-900 ${className}`}>
      DEMO MODE
    </span>
  )
}
