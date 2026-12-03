import { Button } from './Button.tsx'
import { Icon } from './Icon.tsx'

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div role="status" className="py-3">
      <p className="mb-2 text-sm text-slate-500">{label}</p>
      <div aria-hidden="true" className="space-y-2 motion-safe:animate-pulse">
        <div className="h-2.5 w-full rounded bg-slate-100" />
        <div className="h-2.5 w-4/5 rounded bg-slate-100" />
        <div className="h-2.5 w-3/5 rounded bg-slate-100" />
      </div>
    </div>
  )
}

export function EmptyState({ message }: { message: string }) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-6 text-center">
      <Icon name="inbox" className="size-6 text-slate-400" />
      <p className="max-w-sm text-sm text-slate-500">{message}</p>
    </div>
  )
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="my-2 flex flex-wrap items-center gap-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
      <Icon name="alert" />
      <span className="min-w-0 flex-1 break-words">Could not load: {message}</span>
      {onRetry && <Button variant="secondary" onClick={onRetry}>Retry</Button>}
    </div>
  )
}
