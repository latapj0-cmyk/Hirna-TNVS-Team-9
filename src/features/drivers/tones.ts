import type { Tone } from '../../components/ui/StatusBadge.tsx'
import type { DriverStatus } from '../../types/database.ts'

const TONES: Record<DriverStatus, Tone> = { qualified: 'good', pending: 'warn', suspended: 'bad', disqualified: 'bad', inactive: 'neutral' }

export const driverStatusTone = (status: DriverStatus): Tone => TONES[status]
