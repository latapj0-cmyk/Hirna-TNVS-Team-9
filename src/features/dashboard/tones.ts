import type { Tone } from '../../components/ui/StatusBadge.tsx'

const CELL_TONES: Record<string, Tone> = {
  Expired: 'bad', Failed: 'bad', 'Dead letter': 'bad',
  Expiring: 'warn', Queued: 'warn', Retrying: 'warn', New: 'warn',
}

/** Badge tone for a humanized status shown in a queue's Status or State column. */
export const cellTone = (value: string): Tone => CELL_TONES[value] ?? 'neutral'
