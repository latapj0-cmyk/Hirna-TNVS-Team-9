import type { Tone } from '../../components/ui/StatusBadge.tsx'
import type { VehicleStatus } from '../../types/database.ts'
import type { Milestone } from '../dashboard/maintenance.ts'
import type { Availability } from './types.ts'

export const STATUS_TONES: Record<VehicleStatus, Tone> = { available: 'good', assigned: 'warn', on_trip: 'warn', maintenance: 'warn', grounded: 'bad', inactive: 'neutral' }
export const AVAILABILITY_TONES: Record<Availability, Tone> = { dispatch_ready: 'good', held_compliance: 'bad', on_trip: 'warn', maintenance: 'warn', grounded: 'bad', inactive: 'neutral' }
export const MILESTONE_TONES: Record<Milestone['status'], Tone> = { overdue: 'bad', upcoming: 'neutral', insufficient_data: 'neutral' }
