import { Card } from '../components/ui/Card.tsx'
import { Icon } from '../components/ui/Icon.tsx'
import { PageHeader } from '../components/ui/PageHeader.tsx'
import { StatusBadge } from '../components/ui/StatusBadge.tsx'
import { Tabs } from '../components/ui/Tabs.tsx'
import { QueuePanel } from '../features/dashboard/components/QueuePanel.tsx'
import { canOpenQueue, findQueue, type QueueKey } from '../features/dashboard/queues.ts'
import { useProfile } from './authContext.ts'
import { useBackend } from './backend/backendContext.ts'
import type { AppModule } from './modules.ts'

const RECORD_TABS: Partial<Record<string, readonly { to: string; label: string }[]>> = {
  drivers: [{ to: '/drivers', label: 'Directory' }],
  fleet: [{ to: '/fleet', label: 'Directory' }],
  dispatch: [{ to: '/dispatch', label: 'Dispatch board' }, { to: '/dispatch/history', label: 'Trip history' }],
}

/** A module screen: its existing read-only queues, and an honest list of what is not built. */
export function ModulePage({ module, queueKey }: { module: AppModule; queueKey?: QueueKey }) {
  const { role } = useProfile()
  const records = useBackend().records !== null
  const queues = module.queues.flatMap((key) => {
    const queue = findQueue(key)
    return queue && canOpenQueue(role, queue, records) ? [queue] : []
  })
  const active = queues.find((queue) => queue.key === queueKey) ?? queues[0]
  // Modules with their own record screens show the queues as extra views beside them.
  const screens = records ? RECORD_TABS[module.key] : undefined

  return (
    <>
      <PageHeader
        title={module.label}
        description={module.description}
        breadcrumbs={[
          { label: role === 'administrator' ? 'Administrator Dashboard' : 'Operations Dashboard', to: '/dashboard' },
          { label: module.label, to: queueKey ? module.path : undefined },
          ...(queueKey && active ? [{ label: active.title }] : []),
        ]}
        action={<StatusBadge tone={active ? 'warn' : 'neutral'} label={active ? 'Partially available · read-only' : 'Not yet implemented'} />}
      />

      {(screens || queues.length > 1) && (
        <Tabs label={`${module.label} views`} tabs={[
          ...(screens ?? []).map((tab) => ({ ...tab, active: false })),
          ...queues.map((queue) => ({ to: `/queues/${queue.key}`, label: queue.title, active: queue.key === active?.key })),
        ]} />
      )}
      {active && <QueuePanel key={active.key} queue={active} />}

      {!active && (
        <section className="rounded-xl border border-dashed border-slate-300 bg-white px-4 py-10 text-center">
          <span className="mx-auto flex size-12 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
            <Icon name={module.icon} className="size-6" />
          </span>
          <h2 className="mt-3 text-base font-semibold">{module.queues.length ? 'No views available for your role' : 'This module is not built yet'}</h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">No records are shown and nothing can be changed from this screen.</p>
        </section>
      )}

      {!screens && (
        <Card title="Planned for this module" description="Not available yet" className="mt-4">
          <ul className="grid gap-2 sm:grid-cols-2">
            {module.planned.map((item) => (
              <li key={item} className="flex items-start gap-2 text-sm text-slate-600">
                <span aria-hidden="true" className="mt-1.5 size-1.5 shrink-0 rounded-full bg-slate-300" />
                {item}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  )
}
