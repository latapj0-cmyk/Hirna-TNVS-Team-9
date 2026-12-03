import { useRef } from 'react'
import { useBackend } from '../../app/backend/backendContext.ts'
import { moduleByKey } from '../../app/modules.ts'
import { Card } from '../../components/ui/Card.tsx'
import { EmptyState } from '../../components/ui/StateViews.tsx'
import { useAsync } from '../../hooks/useAsync.ts'
import { MasterDetail } from '../dispatch/components.tsx'
import { LinkButton, LoadState } from '../records/shared.tsx'
import { WalletHeader } from './parts.tsx'

const BALANCES = [
  ['Earned Payout Balance', 'Would hold money owed to a driver from settled trips paid by GCash, card or Maya. Not implemented.'],
  ['Prepaid Load Balance', 'Would hold load a driver keeps with the platform. Commission on cash trips would be taken from it at settlement. Not implemented.'],
] as const

export function WalletPage() {
  const repository = useBackend().records?.wallet
  const { data, error, loading, reload } = useAsync('wallet-overview', () => repository!.listCompletedTrips())
  const panel = useRef<HTMLDivElement>(null)

  return (
    <>
      <WalletHeader view="/wallet" title="Driver Wallet & Earnings" description="Planned driver wallet balances, earnings and settlements. None is implemented." />
      <LoadState loading={loading} error={error} hasData={!!data} onRetry={reload} />

      {data && !error && (
        <MasterDetail
          inspector={panel}
          detail={(
            <div className="space-y-4">
              <Card title="Completed trips">
                <p className="text-sm text-slate-700">
                  {data.length === 0 ? 'No trips have been completed.' : `${data.length} completed, none settled.`}
                </p>
                <div className="mt-3"><LinkButton to="/wallet/settlements">Open settlement monitor</LinkButton></div>
              </Card>
              <Card title="Not available yet" description="No action on this screen changes money">
                <ul className="list-disc space-y-1 pl-5 text-sm text-slate-600">
                  {moduleByKey('wallet')?.notBuilt?.map((item) => <li key={item}>{item}</li>)}
                </ul>
                <p className="mt-3 text-xs text-slate-500">
                  Payouts and ledger posting depend on Team 5, which is not connected. Share rates, top-ups, refunds and payout approval are undecided.
                </p>
              </Card>
            </div>
          )}
        >
          <Card title="Wallet balances" description="Two separate balances planned per driver">
            <dl className="grid gap-3 sm:grid-cols-2">
              {BALANCES.map(([name, meaning]) => (
                <div key={name} className="rounded-lg border border-dashed border-slate-300 p-3">
                  <dt className="text-sm font-semibold text-slate-800">{name}</dt>
                  <dd className="mt-1 text-sm text-slate-500">No balance on record</dd>
                  <dd className="mt-2 text-xs text-slate-500">{meaning}</dd>
                </div>
              ))}
            </dl>
            <EmptyState message="No driver wallets exist in this demo. A missing balance is not a balance of zero." />
          </Card>
          <Card title="Driver earnings">
            <EmptyState message="No earnings are recorded. Driver shares and platform fees are not calculated." />
          </Card>
          <Card title="Wallet transaction history">
            <EmptyState message="No wallet transactions exist. Nothing has been credited, debited or paid out." />
          </Card>
        </MasterDetail>
      )}
    </>
  )
}
