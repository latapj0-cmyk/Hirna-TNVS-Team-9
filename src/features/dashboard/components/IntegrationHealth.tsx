import { Link } from 'react-router'
import { useBackend } from '../../../app/backend/backendContext.ts'
import { Card } from '../../../components/ui/Card.tsx'
import { EmptyState, ErrorState, Loading } from '../../../components/ui/StateViews.tsx'
import { StatusBadge, type Tone } from '../../../components/ui/StatusBadge.tsx'
import { useAsync } from '../../../hooks/useAsync.ts'
import type { IntegrationStatus } from '../../../types/database.ts'
import { humanize } from '../../../utils/format.ts'

const TONES: Record<IntegrationStatus, Tone> = {
  queued: 'warn', processing: 'neutral', received: 'neutral', succeeded: 'good', retrying: 'warn', failed: 'bad', dead_letter: 'bad',
}
const ALWAYS_SHOWN: readonly IntegrationStatus[] = ['queued', 'succeeded', 'retrying', 'failed']
const TEAMS = { team5: 'Team 5 · Finance', team6: 'Team 6 · Supply Chain', team10: 'Team 10 · Booking' } as const

export function IntegrationHealth({ refreshToken }: { refreshToken: number }) {
  const { loadIntegrationHealth } = useBackend().data
  const { data, error, loading, reload } = useAsync('integration-health', loadIntegrationHealth, refreshToken)

  return (
    <Card title="Integration health (all time)" description="Events exchanged with partner subsystems">
      {loading && !data && <Loading />}
      {error && <ErrorState message={error} onRetry={reload} />}
      <ul className="grid gap-3 md:grid-cols-3">
        {data?.map(({ team, counts }) => (
          <li key={team} className="rounded-lg border border-slate-200 p-3">
            <p className="mb-2 text-sm font-medium">{TEAMS[team as keyof typeof TEAMS]}</p>
            {counts.every((c) => c.count === 0) ? (
              <EmptyState message="No events logged." />
            ) : (
              <div className="flex flex-wrap gap-2">
                {counts.filter((c) => c.count > 0 || ALWAYS_SHOWN.includes(c.status)).map((c) => (
                  <StatusBadge key={c.status} tone={TONES[c.status]} label={`${humanize(c.status)}: ${c.count}`} />
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
      <Link to="/queues/integrations" className="mt-3 inline-block rounded text-sm font-medium text-blue-700 hover:underline">Open unresolved events →</Link>
    </Card>
  )
}
