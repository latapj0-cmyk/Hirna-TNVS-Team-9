import type { DocumentType } from '../../types/database.ts'

export const DOCUMENT_LABELS: Record<DocumentType, string> = {
  lto_professional_license: 'LTO professional license',
  ltfrb_driver_accreditation: 'LTFRB driver accreditation',
  nbi_clearance: 'NBI clearance',
  police_clearance: 'Police clearance',
  drug_test: 'Drug test',
  lto_or: 'LTO OR',
  lto_cr: 'LTO CR',
  mvir: 'MVIR',
  pami_ctpl: 'PAMI/CTPL',
  ltfrb_pa_cpc: 'LTFRB PA/CPC',
}
