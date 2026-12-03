import type { DocumentRecord } from '../../lib/compliance.ts'
import type { DocumentType } from '../../types/database.ts'

export const blankDocument = (type: DocumentType): DocumentRecord =>
  ({ document_type: type, document_number: null, issued_at: null, valid_until: null, is_verified: false })

/** Drops rows the user left completely empty, so they stay "no record" rather than an empty record. */
export const filledDocuments = (documents: readonly DocumentRecord[]): DocumentRecord[] =>
  documents.filter((d) => d.document_number?.trim() || d.issued_at || d.valid_until || d.is_verified)
