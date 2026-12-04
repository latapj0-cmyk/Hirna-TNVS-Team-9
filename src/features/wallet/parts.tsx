// Frame shared by the wallet screens: header, views and the note about what they do not show.
import { PageHeader } from '../../components/ui/PageHeader.tsx'
import { StatusBadge } from '../../components/ui/StatusBadge.tsx'
import { Tabs } from '../../components/ui/Tabs.tsx'

const VIEWS = [{ to: '/wallet', label: 'Wallet overview' }, { to: '/wallet/settlements', label: 'Settlement monitor' }, { to: '/wallet/top-ups', label: 'Top-ups' }, { to: '/wallet/rates', label: 'Share rates' }]

export function WalletHeader({ view, title, description }: { view: string; title: string; description: string }) {
  return (
    <>
      <PageHeader
        title={title}
        description={description}
        breadcrumbs={[
          { label: 'Dashboard', to: '/dashboard' },
          { label: 'Driver Wallet & Earnings', to: view === '/wallet' ? undefined : '/wallet' },
          ...(view === '/wallet' ? [] : [{ label: title }]),
        ]}
        action={<StatusBadge tone="warn" label="Simulated, no real money" />}
      />
      <Tabs label="Wallet views" tabs={VIEWS.map((tab) => ({ ...tab, active: tab.to === view }))} />
      <p className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
        <strong>Simulated settlement, top-ups and corrections.</strong> Completed does not mean settled, and a settled trip is settled in this demo only. No payment is received for a top-up. No money moves, and neither Team 5 nor Team 10 is contacted. Opening balances are fictional and are not earnings.
      </p>
    </>
  )
}
