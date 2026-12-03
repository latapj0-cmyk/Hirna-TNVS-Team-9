// Compliance document display and editing, shared by drivers and vehicles.
import { useState } from 'react'
import { TextField } from '../../components/ui/Field.tsx'
import { StatusBadge } from '../../components/ui/StatusBadge.tsx'
import { isExpiringSoon, type DocumentRecord } from '../../lib/compliance.ts'
import type { DocumentType } from '../../types/database.ts'
import { formatDate, manilaDate } from '../../utils/datetime.ts'
import { DOCUMENT_LABELS } from '../dashboard/documentLabels.ts'
import { blankDocument } from './documentForm.ts'

type Shown = Pick<DocumentRecord, 'document_type' | 'valid_until' | 'is_verified'> & Partial<DocumentRecord>

/** `statusOnly` leaves out document numbers and issue dates. */
export function DocumentTable({ documents, statusOnly = false }: { documents: Shown[]; statusOnly?: boolean }) {
  const [today] = useState(() => manilaDate(new Date()))
  const columns = ['Document', ...(statusOnly ? [] : ['Number', 'Issued']), 'Valid until', 'Verification']
  if (documents.length === 0) return <p className="text-sm text-slate-500">No documents recorded.</p>
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Recorded documents</caption>
        <thead className="text-xs text-slate-500">
          <tr>{columns.map((name) => <th key={name} scope="col" className="py-1.5 pr-4 font-semibold whitespace-nowrap">{name}</th>)}</tr>
        </thead>
        <tbody>
          {documents.map((d) => (
            <tr key={d.document_type} className="border-t border-slate-100 align-top">
              <th scope="row" className="py-2 pr-4 font-medium">{DOCUMENT_LABELS[d.document_type]}</th>
              {!statusOnly && (
                <>
                  <td className="py-2 pr-4">{d.document_number ?? '—'}</td>
                  <td className="py-2 pr-4 whitespace-nowrap">{d.issued_at ? formatDate(d.issued_at) : '—'}</td>
                </>
              )}
              <td className="py-2 pr-4 whitespace-nowrap">
                {d.valid_until ? formatDate(d.valid_until) : '—'}
                {d.valid_until && d.valid_until < today && <span className="ml-2"><StatusBadge tone="bad" label="Expired" /></span>}
                {isExpiringSoon(d.valid_until, today) && <span className="ml-2"><StatusBadge tone="warn" label="Expiring" /></span>}
              </td>
              <td className="py-2"><StatusBadge tone={d.is_verified ? 'good' : 'warn'} label={d.is_verified ? 'Verified' : 'Unverified'} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

type FieldsProps = {
  types: readonly DocumentType[]
  value: DocumentRecord[]
  errors: Record<string, string>
  onChange: (next: DocumentRecord[]) => void
}

export function DocumentFields({ types, value, errors, onChange }: FieldsProps) {
  return (
    <div className="space-y-4">
      {types.map((type) => {
        const document = value.find((item) => item.document_type === type) ?? blankDocument(type)
        const set = (change: Partial<DocumentRecord>) => onChange(
          [...value.filter((item) => item.document_type !== type), { ...document, ...change }]
            .sort((a, b) => types.indexOf(a.document_type) - types.indexOf(b.document_type)),
        )
        const error = errors[`documents.${type}`]
        return (
          <fieldset key={type} className="rounded-lg border border-slate-200 p-3">
            <legend className="px-1 text-sm font-medium text-slate-800">{DOCUMENT_LABELS[type]}</legend>
            <div className="grid items-start gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <TextField label="Number" value={document.document_number ?? ''} onChange={(e) => set({ document_number: e.target.value })} />
              <TextField label="Issued" type="date" value={document.issued_at ?? ''} onChange={(e) => set({ issued_at: e.target.value || null })} />
              <TextField label="Valid until" type="date" error={error} value={document.valid_until ?? ''} onChange={(e) => set({ valid_until: e.target.value || null })} />
              <label className="flex min-h-9 items-center gap-2 text-sm text-slate-700 sm:mt-5">
                <input type="checkbox" className="size-4" checked={document.is_verified} onChange={(e) => set({ is_verified: e.target.checked })} />
                Verified
              </label>
            </div>
          </fieldset>
        )
      })}
    </div>
  )
}
