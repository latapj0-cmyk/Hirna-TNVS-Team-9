import type { Tone } from '../../components/ui/StatusBadge.tsx'
import type { Outcome } from '../../lib/compliance.ts'

export const OUTCOME_TONES: Record<Outcome, Tone> = {
  met: 'good', pending_verification: 'warn', insufficient_information: 'neutral', not_met: 'bad',
}

/** Wording for a single requirement; overall results use the feature's own labels. */
export const CHECK_LABELS: Record<Outcome, string> = {
  met: 'Met', pending_verification: 'Unverified', insufficient_information: 'Missing', not_met: 'Not met',
}
