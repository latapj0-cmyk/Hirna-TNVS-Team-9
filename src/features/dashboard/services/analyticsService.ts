import { supabase } from '../../../lib/supabase/client.ts'
import { fetchAll } from '../../../lib/supabase/fetchAll.ts'
import { addDays, manilaDate, manilaDayStartIso } from '../../../utils/datetime.ts'
import { buildTrend, INTEGRATION_STATUSES, PARTNER_TEAMS, STOCK_LOOKBACK_DAYS, stockRisks } from '../logic.ts'
import { maintenanceMilestones, verifiedPreventive } from '../maintenance.ts'
import { readCount } from './metricsService.ts'

export async function loadTrend(from: string, to: string) {
  const trips = await fetchAll((start, end) => supabase.from('trips')
    .select('status, settlement_id, completed_at, final_gross_fare')
    .eq('status', 'completed')
    .gte('completed_at', manilaDayStartIso(from))
    .lt('completed_at', manilaDayStartIso(addDays(to, 1)))
    .order('id').range(start, end))
  return buildTrend(trips, from, to)
}

export async function loadStockRisks() {
  const since = manilaDayStartIso(addDays(manilaDate(new Date()), -STOCK_LOOKBACK_DAYS))
  const [items, issues] = await Promise.all([
    fetchAll((from, to) => supabase.from('inventory_items')
      .select('id, sku, name, unit, quantity_on_hand, reorder_threshold').order('id').range(from, to)),
    fetchAll((from, to) => supabase.from('stock_movements')
      .select('inventory_item_id, quantity_delta')
      .eq('movement_type', 'requisition_issue').gte('created_at', since).order('id').range(from, to)),
  ])
  return stockRisks(items, issues)
}

export async function loadMaintenanceMilestones() {
  // select('*') so this works before and after migration 000005 adds the verification columns.
  const [vehicles, records] = await Promise.all([
    fetchAll((from, to) => supabase.from('vehicles')
      .select('*')
      .neq('status', 'inactive').order('id').range(from, to)),
    fetchAll((from, to) => supabase.from('vehicle_maintenance_records')
      .select('*').order('id').range(from, to)),
  ])
  return maintenanceMilestones(vehicles, verifiedPreventive(records))
}

export async function loadIntegrationHealth() {
  return Promise.all(PARTNER_TEAMS.map(async (team) => {
    const counts = await Promise.all(INTEGRATION_STATUSES.map(async (status) => {
      const result = await supabase.from('integration_logs')
        .select('*', { count: 'exact', head: true })
        .or(`source_team.eq.${team},target_team.eq.${team}`)
        .eq('status', status)
      return { status, count: readCount(result) }
    }))
    return { team, counts }
  }))
}
