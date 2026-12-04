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

/**
 * Names one request, so that repeating it can be recognised. Made by the screen and kept until the request has succeeded.
 * `randomUUID` is missing on pages that are not served securely; the other source is as random.
 */
export const newRequestId = (): string => globalThis.crypto.randomUUID?.()
  ?? Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
export const isRequestId = (value: unknown): value is string =>
  typeof value === 'string' && /^([0-9a-f]{32}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.test(value)

/** Trims text; blank becomes null. */
export const blankToNull = (value: string | null): string | null => value?.trim() || null
