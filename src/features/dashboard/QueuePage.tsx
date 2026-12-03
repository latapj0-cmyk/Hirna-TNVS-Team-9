import { Link, useParams } from 'react-router'
import { useProfile } from '../../app/authContext.ts'
import { useBackend } from '../../app/backend/backendContext.ts'
import { Forbidden } from '../../app/guards.tsx'
import { ModulePage } from '../../app/ModulePage.tsx'
import { moduleForQueue } from '../../app/modules.ts'
import { Card } from '../../components/ui/Card.tsx'
import { canOpenQueue, findQueue } from './queues.ts'

/** Deep link to one queue, shown inside the module that owns it. */
export function QueuePage() {
  const queue = findQueue(useParams().queueKey)
  const { role } = useProfile()
  const records = useBackend().records !== null
  const module = queue && moduleForQueue(queue.key)

  if (!queue || !module) {
    return (
      <Card title="Queue not found">
        <Link to="/dashboard" className="rounded text-sm font-medium text-blue-700 hover:underline">Back to dashboard</Link>
      </Card>
    )
  }

  return canOpenQueue(role, queue, records) ? <ModulePage module={module} queueKey={queue.key} /> : <Forbidden />
}
