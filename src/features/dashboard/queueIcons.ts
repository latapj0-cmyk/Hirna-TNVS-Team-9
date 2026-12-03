import type { IconName } from '../../components/ui/iconPaths.ts'
import type { QueueKey } from './queues.ts'

export const QUEUE_ICONS: Record<QueueKey, IconName> = {
  drivers: 'driver', vehicles: 'vehicle', trips: 'route', bookings: 'calendar',
  compliance: 'clock', 'low-stock': 'box', integrations: 'activity',
}
