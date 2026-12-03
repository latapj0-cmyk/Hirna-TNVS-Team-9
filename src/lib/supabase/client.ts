import { createClient } from '@supabase/supabase-js'
import type { Database } from '../../types/database.ts'

const url = import.meta.env.VITE_SUPABASE_URL
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

if (!url || !anonKey) {
  throw new Error('Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in .env')
}

// Anon/publishable key only. Never place a service-role key in browser code.
export const supabase = createClient<Database>(url, anonKey)
