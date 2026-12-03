import { useState, type FormEvent } from 'react'
import { RecordsError } from '../../lib/records.ts'

/** Submit state for a record form: busy flag, a summary message and per-field errors. */
export function useRecordForm(save: () => Promise<void>) {
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setErrors({})
    setMessage(null)
    try {
      await save()
    } catch (cause) {
      setErrors(cause instanceof RecordsError ? cause.fields : {})
      setMessage(cause instanceof Error ? cause.message : 'The change was not saved.')
    } finally {
      setBusy(false)
    }
  }

  return { errors, message, busy, submit }
}

/** A blank numeric input is NaN, which validation rejects, rather than silently zero. */
export const toNumber = (text: string): number => (text.trim() === '' ? Number.NaN : Number(text))
export const toOptionalNumber = (text: string): number | null => (text.trim() === '' ? null : Number(text))
