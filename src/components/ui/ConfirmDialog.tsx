import { useEffect, useId, useRef, type ReactNode } from 'react'
import { Button } from './Button.tsx'

type Props = {
  title: string
  confirmLabel: string
  busy?: boolean
  children: ReactNode
  onConfirm: () => void
  onCancel: () => void
}

/** Modal confirmation for destructive actions. The native dialog traps focus and closes on Escape. */
export function ConfirmDialog({ title, confirmLabel, busy, children, onConfirm, onCancel }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const headingId = useId()
  useEffect(() => { dialog.current?.showModal() }, [])

  return (
    <dialog ref={dialog} aria-labelledby={headingId} onCancel={(event) => { event.preventDefault(); onCancel() }} className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-xl border border-slate-200 bg-white p-5 text-slate-900 shadow-card backdrop:bg-slate-900/50">
      <h2 id={headingId} className="text-base font-semibold">{title}</h2>
      <div className="mt-2 text-sm text-slate-600">{children}</div>
      <div className="mt-4 flex justify-end gap-2">
        {/* Cancel comes first so it receives initial focus. */}
        <Button variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button className="!bg-rose-700 hover:!bg-rose-800" disabled={busy} onClick={onConfirm}>{confirmLabel}</Button>
      </div>
    </dialog>
  )
}
