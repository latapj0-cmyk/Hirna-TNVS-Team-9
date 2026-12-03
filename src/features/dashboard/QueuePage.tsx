import { Link, useParams } from 'react-router'
import { RequirePermission } from '../../app/guards.tsx'
import { ModulePage } from '../../app/ModulePage.tsx'
import { moduleForQueue } from '../../app/modules.ts'
import { Card } from '../../components/ui/Card.tsx'
import { findQueue } from './queues.ts'

/** Deep link to one queue, shown inside the module that owns it. */
export function QueuePage() {
  const queue = findQueue(useParams().queueKey)
  const module = queue && moduleForQueue(queue.key)

  if (!queue || !module) {
    return (
      <Card title="Queue not found">
        <Link to="/dashboard" className="rounded text-sm font-medium text-blue-700 hover:underline">Back to dashboard</Link>
      </Card>
    )
  }

  return (
    <RequirePermission permission={queue.permission}>
      <ModulePage module={module} queueKey={queue.key} />
    </RequirePermission>
  )
}
