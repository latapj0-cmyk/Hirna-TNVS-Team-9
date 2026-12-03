// The only entry into the Supabase client. Importing this module creates the client, which throws when
// VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY is missing. Load it only through loadBackend().
import { loadIntegrationHealth, loadMaintenanceMilestones, loadStockRisks, loadTrend } from '../../features/dashboard/services/analyticsService.ts'
import { METRIC_LOADERS } from '../../features/dashboard/services/metricsService.ts'
import { QUEUE_LOADERS } from '../../features/dashboard/services/queueService.ts'
import { supabase } from '../../lib/supabase/client.ts'
import type { Backend } from './types.ts'

export const supabaseBackend: Backend = {
  mode: 'supabase',
  demoAccounts: [],
  records: null,
  auth: {
    subscribe(listener) {
      // Keep this callback synchronous: awaiting Supabase calls inside it can deadlock the auth lock.
      const { data } = supabase.auth.onAuthStateChange((_event, session) => listener(session?.user.id ?? null))
      return () => data.subscription.unsubscribe()
    },
    async loadProfile(userId) {
      const { data, error } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle()
      return { profile: data, error: error?.message ?? null }
    },
    async signIn(email, password) {
      const { error } = await supabase.auth.signInWithPassword({ email, password })
      return error?.message ?? null
    },
    async signOut() {
      // 'local' removes this device's session before contacting the server.
      const { error } = await supabase.auth.signOut({ scope: 'local' })
      if (error) console.warn('Server sign-out failed:', error.message)
    },
  },
  data: {
    metrics: METRIC_LOADERS,
    queues: QUEUE_LOADERS,
    loadTrend,
    loadStockRisks,
    loadMaintenanceMilestones,
    loadIntegrationHealth,
  },
}
