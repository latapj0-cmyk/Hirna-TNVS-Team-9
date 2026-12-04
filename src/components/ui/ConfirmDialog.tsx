import { useEffect, useId, useRef, type ReactNode } from 'react'
import { Button } from './Button.tsx'

type Props = {
  title: string
  confirmLabel: string
  /** The confirmed operation is running. It cannot be stopped, so the dialog cannot be closed either. */
  busy?: boolean
  /** Rose for destructive actions (the default); slate for ordinary ones. */
  tone?: 'danger' | 'primary'
  children: ReactNode
  onConfirm: () => void
  onCancel: () => void
}

/**
 * Modal confirmation. The native dialog traps focus and closes on Escape, except while `busy`. It never closes by
 * itself: the caller removes it when the operation has ended, or keeps it to show why that failed.
 */
export function ConfirmDialog({ title, confirmLabel, busy, tone = 'danger', children, onConfirm, onCancel }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const headingId = useId()
  useEffect(() => { dialog.current?.showModal() }, [])

  return (
    <dialog
      ref={dialog} aria-labelledby={headingId} aria-busy={busy || undefined}
      // `none` turns off Escape and the back gesture. Browsers without it send `cancel`, and some of those close the
      // dialog on a repeated Escape without asking, so it is then opened again.
      closedby={busy ? 'none' : 'closerequest'}
      onCancel={(event) => { event.preventDefault(); if (!busy) onCancel() }}
      onClose={() => { if (busy) dialog.current?.showModal(); else onCancel() }}
      className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-xl border border-slate-200 bg-white p-5 text-slate-900 shadow-card backdrop:bg-slate-900/50"
    >
      <h2 id={headingId} className="text-base font-semibold">{title}</h2>
      <div className="mt-2 text-sm text-slate-600">{children}</div>
      <div className="mt-4 flex items-center justify-end gap-2">
        <span role="status" className="mr-auto text-sm text-slate-600">{busy && 'Saving…'}</span>
        {/* Cancel comes first so it receives initial focus. */}
        <Button variant="secondary" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button className={tone === 'danger' ? '!bg-rose-700 hover:!bg-rose-800' : ''} disabled={busy} onClick={onConfirm}>{confirmLabel}</Button>
      </div>
    </dialog>
  )
}
