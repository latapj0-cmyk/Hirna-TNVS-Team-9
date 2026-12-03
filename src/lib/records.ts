/** A refused operation. `fields` carries per-field validation messages for forms. */
export class RecordsError extends Error {
  readonly code: 'invalid' | 'forbidden' | 'blocked' | 'not_found' | 'corrupt' | 'newer_version' | 'storage'
  readonly fields: Record<string, string>

  constructor(code: RecordsError['code'], message: string, fields: Record<string, string> = {}) {
    super(message)
    this.name = 'RecordsError'
    this.code = code
    this.fields = fields
  }
}

/** Trims text; blank becomes null. */
export const blankToNull = (value: string | null): string | null => value?.trim() || null
