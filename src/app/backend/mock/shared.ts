// Small helpers shared by the mock repositories.
import { RecordsError } from '../../../lib/records.ts'

let counter = 0
export const newId = (prefix: string): string =>
  globalThis.crypto.randomUUID?.() ?? `${prefix}-${Date.now().toString(36)}-${(counter += 1).toString(36)}`

export function find<Row extends { id: string }>(rows: Row[], id: string, kind: string): Row {
  const row = rows.find((candidate) => candidate.id === id)
  if (!row) throw new RecordsError('not_found', `This ${kind} no longer exists.`)
  return row
}
