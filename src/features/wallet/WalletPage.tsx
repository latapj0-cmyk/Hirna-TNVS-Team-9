import { useBackend } from '../../app/backend/backendContext.ts'
import { moduleByKey } from '../../app/modules.ts'
import { Card } from '../../components/ui/Card.tsx'
import { DataTable } from '../../components/ui/DataTable.tsx'
import { EmptyState } from '../../components/ui/StateViews.tsx'
import { StatusBadge } from '../../components/ui/StatusBadge.tsx'
import { useAsync } from '../../hooks/useAsync.ts'
import { formatDate, formatDateTime } from '../../utils/datetime.ts'
import { humanize } from '../../utils/format.ts'
import { MasterDetail, TableSection } from '../dispatch/components.tsx'
import { useSelection } from '../dispatch/useSelection.ts'
import { Details, LinkButton, LoadState } from '../records/shared.tsx'
import { WalletHeader } from './parts.tsx'
import { formatCentavos, formatEntry, isPayoutBlocked, LEDGER_TYPES, WALLET_KIND_LABELS } from './rules.ts'
import type { WalletOverview, WalletView } from './types.ts'

const WALLET_COLUMNS = ['Code', 'Driver', 'Driver status', 'Earned payout', 'Prepaid load', 'Payouts']
const LEDGER_COLUMNS = ['Driver', 'Recorded', 'Balance', 'Entry', 'Amount', 'Balance after']

export function WalletPage() {
  const repository = useBackend().records?.wallet
  const { data, error, loading, reload } = useAsync('wallet-overview', () => repository!.getOverview())
  const { selectedId, select, clear, inspector } = useSelection()
  const selected = data?.wallets.find((wallet) => wallet.driver_id === selectedId)

  return (
    <>
      <WalletHeader view="/wallet" title="Driver Wallet & Earnings" description="Fictional wallet balances, simulated trip earnings and ledger entries per driver." />
      <LoadState loading={loading} error={error} hasData={!!data} onRetry={reload} />

      {data && !error && (
        <MasterDetail
          inspector={inspector}
          detail={selected ? <WalletDetail wallet={selected} ledger={data.ledger} onClear={clear} /> : <AboutBalances setup={data.setup} />}
        >
          <TableSection title="Driver wallets" description="Earned payout and prepaid load are separate balances and are never combined. All amounts are fictional.">
            {data.wallets.length === 0 ? <EmptyState message="No drivers are recorded yet." /> : (
              <DataTable
                caption="Driver wallets" columns={WALLET_COLUMNS} total={data.wallets.length}
                rows={data.wallets.map((wallet) => ({
                  id: wallet.driver_id,
                  cells: [
                    wallet.driver_code, wallet.driver_name, humanize(wallet.driver_status),
                    formatCentavos(wallet.earned_payout_centavos), formatCentavos(wallet.prepaid_load_centavos),
                    isPayoutBlocked(wallet.earned_payout_centavos) ? 'Payouts blocked' : '—',
                  ],
                }))}
                filters={['Driver status', 'Prepaid load']} selectedId={selectedId} onSelect={(row) => select(row.id)}
                renderCell={(_column, value) => (value === 'Payouts blocked' ? <StatusBadge tone="bad" label={value} /> : value)}
              />
            )}
          </TableSection>
          <TripEarnings wallets={data.wallets} />
          <TableSection title="Wallet ledger" description="Entries are only ever added, never changed or removed.">
            {data.ledger.length === 0 ? <EmptyState message="No wallet entries exist." /> : (
              <DataTable
                caption="Wallet ledger" columns={LEDGER_COLUMNS} total={data.ledger.length}
                rows={data.ledger.map((entry) => ({
                  id: entry.id,
                  cells: [
                    entry.driver_code, formatDateTime(entry.created_at), entry.wallet_kind === 'earned_payout' ? 'Earned payout' : 'Prepaid load',
                    LEDGER_TYPES[entry.transaction_type].label, formatEntry(entry), formatCentavos(entry.balance_after_centavos),
                  ],
                }))}
                filters={['Balance', 'Entry']}
                renderCell={(column, value) => (column === 'Recorded' || column === 'Entry' ? value : <span className="whitespace-nowrap">{value}</span>)}
              />
            )}
          </TableSection>
        </MasterDetail>
      )}
    </>
  )
}

type Shares = Pick<WalletView, 'digital_share_centavos' | 'cash_share_centavos' | 'digital_share_reversed_centavos' | 'cash_share_reversed_centavos'>

/** What settlements gave the driver, what was reversed of it, and the rest. */
const shareItems = (shares: Shares): [string, string][] => [
  ['Share credited, digital trips', formatCentavos(shares.digital_share_centavos)],
  ['Reversed, digital trips', formatCentavos(shares.digital_share_reversed_centavos)],
  ['Net share, digital trips', formatCentavos(shares.digital_share_centavos - shares.digital_share_reversed_centavos)],
  ['Share kept in cash, in no balance', formatCentavos(shares.cash_share_centavos)],
  ['Reversed, cash trips (in no balance)', formatCentavos(shares.cash_share_reversed_centavos)],
  ['Net share, cash trips', formatCentavos(shares.cash_share_centavos - shares.cash_share_reversed_centavos)],
]

/** Simulated settlements only. Opening balances are never part of these figures. */
function TripEarnings({ wallets }: { wallets: readonly WalletView[] }) {
  const sum = (key: 'settled_trips' | keyof Shares) => wallets.reduce((total, wallet) => total + wallet[key], 0)
  return (
    <Card title="Simulated trip earnings" description="All drivers together, from settled trips only. Opening balances are not earnings.">
      {sum('settled_trips') === 0 ? <EmptyState message="No trip has been settled, so there are no trip earnings." /> : (
        <Details items={[
          ['Settled trips', String(sum('settled_trips'))],
          ...shareItems({
            digital_share_centavos: sum('digital_share_centavos'), digital_share_reversed_centavos: sum('digital_share_reversed_centavos'),
            cash_share_centavos: sum('cash_share_centavos'), cash_share_reversed_centavos: sum('cash_share_reversed_centavos'),
          }),
        ]} />
      )}
    </Card>
  )
}

function WalletDetail({ wallet, ledger, onClear }: { wallet: WalletView; ledger: WalletOverview['ledger']; onClear: () => void }) {
  const entries = ledger.filter((entry) => entry.driver_id === wallet.driver_id)
  return (
    <Card
      title="Selected wallet" description={`${wallet.driver_code} · ${wallet.driver_name}`}
      action={<button type="button" onClick={onClear} className="rounded text-xs font-medium text-blue-700 hover:underline">Clear selection</button>}
    >
      {isPayoutBlocked(wallet.earned_payout_centavos) && (
        <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
          <StatusBadge tone="bad" label="Payouts blocked" />
          <p className="mt-2">
            The earned payout is {formatCentavos(wallet.earned_payout_centavos)}: reversals took back more than was there. Future earned credits first reduce this negative balance. Nothing is taken from the prepaid load.
          </p>
        </div>
      )}
      <Details items={[
        [WALLET_KIND_LABELS.earned_payout, formatCentavos(wallet.earned_payout_centavos)],
        [WALLET_KIND_LABELS.prepaid_load, formatCentavos(wallet.prepaid_load_centavos)],
        ['Settled trips (simulated)', String(wallet.settled_trips)],
        ['Driver status', humanize(wallet.driver_status)],
        ...shareItems(wallet),
      ]} />
      <h3 className="mt-4 mb-2 border-t border-slate-200 pt-3 text-xs font-semibold text-slate-500">Ledger entries</h3>
      {entries.length === 0 ? <p className="text-sm text-slate-500">No entries. This wallet started at zero.</p> : (
        <ul className="space-y-2 text-sm text-slate-700">
          {entries.map((entry) => (
            <li key={entry.id}>
              <span className="font-medium">{formatEntry(entry)}</span> {entry.direction === 'credit' ? 'to' : 'from'} {WALLET_KIND_LABELS[entry.wallet_kind]}
              <span className="block text-xs text-slate-500">{entry.description} {formatDateTime(entry.created_at)}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4"><LinkButton to={`/drivers/${wallet.driver_id}`}>Open driver</LinkButton></div>
    </Card>
  )
}

function AboutBalances({ setup }: { setup: WalletOverview['setup'] }) {
  return (
    <div className="space-y-4">
      <Card title="Opening balances" description="Fictional starting amounts, not trip earnings">
        <Details items={[
          ['Created', formatDateTime(setup.created_at)],
          ['Reason', setup.source === 'seed' ? 'New demo data' : 'Upgrade of earlier demo data'],
          ['Eligibility checked as of', formatDate(setup.eligibility_reference_date)],
        ]} />
        <p className="mt-3 text-sm text-slate-600">
          Only starting demo drivers who were eligible for dispatch on that date received one. Every other driver starts at zero. This is never recalculated.
        </p>
      </Card>
      <Card title="Not available yet">
        <ul className="list-disc space-y-1 pl-5 text-sm text-slate-600">
          {moduleByKey('wallet')?.notBuilt?.map((item) => <li key={item}>{item}</li>)}
        </ul>
        <p className="mt-3 text-xs text-slate-500">Nothing is sent to Team 5 or Team 10. Neither is connected.</p>
      </Card>
    </div>
  )
}
