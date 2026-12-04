// Shared by the wallet screens: the header with views and the note about what they do not show, and the list of what was
// put right for a driver.
import { PageHeader } from '../../components/ui/PageHeader.tsx'
import { StatusBadge } from '../../components/ui/StatusBadge.tsx'
import { Tabs } from '../../components/ui/Tabs.tsx'
import { formatDateTime } from '../../utils/datetime.ts'
import { formatCentavos, formatEntry } from './rules.ts'
import type { CompensationView } from './types.ts'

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
        <strong>Simulated settlement, reversals, top-ups and corrections.</strong> Completed does not mean settled, and a settled trip is settled in this demo only. No payment is received for a top-up, and no passenger is refunded by a reversal. No money moves, and neither Team 5 nor Team 10 is contacted. Opening balances are fictional and are not earnings.
      </p>
    </>
  )
}

/** Corrections and reversals with their issue references, so that the same mistake is not put right twice. */
export function CompensationHistory({ title, items, note }: { title: string; items: readonly CompensationView[]; note: string }) {
  if (items.length === 0) return null
  return (
    <section aria-label={title} className="mt-3 border-t border-slate-200 pt-3 text-sm text-slate-700">
      <h3 className="text-xs font-semibold text-slate-500">{title}</h3>
      <p className="text-xs text-slate-500">{note}</p>
      <ul className="mt-2 space-y-2">
        {items.map((item) => (
          <li key={item.id} className="break-words">
            <span className="font-medium">{item.issue_reference}</span> · {item.kind === 'correction' ? 'top-up correction' : 'settlement reversal'}
            <span className="block text-xs text-slate-500">
              {item.amount_centavos === 0 ? formatCentavos(0) : formatEntry(item)} {item.wallet_kind === 'earned_payout' ? 'earned payout' : 'prepaid load'} · {formatDateTime(item.created_at)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
