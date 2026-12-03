export type AppMode = 'mock' | 'supabase'

const isSupabaseMode = (mode: string | undefined) => mode?.trim() === 'supabase'
const isConfirmed = (enable: string | undefined) => enable?.trim() === 'true'

/**
 * Mock is the default. Anything other than a recognised value is an error rather than a fallback,
 * so a typo can never make a developer believe they are testing the real integration.
 *
 * Supabase mode also needs VITE_ENABLE_SUPABASE=true. This only guards against switching it on by
 * accident; it is not a security boundary.
 */
export function resolveAppMode(mode: string | undefined, enable: string | undefined): AppMode {
  const value = mode?.trim() ?? ''
  if (value === '' || value === 'mock') return 'mock'
  if (!isSupabaseMode(value)) throw new Error(`Unknown VITE_APP_MODE "${value}". Use "mock" or "supabase".`)
  if (!isConfirmed(enable)) {
    throw new Error('Supabase mode is not confirmed. It can connect to the real project: set VITE_ENABLE_SUPABASE=true only if you intend that.')
  }
  return 'supabase'
}

/**
 * Build-time replacements used by vite.config.ts. Unless Supabase mode is fully enabled, every
 * VITE_SUPABASE_* setting is blanked so it never reaches the browser. Other settings are untouched.
 */
export function supabaseDefines(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  if (isSupabaseMode(env.VITE_APP_MODE) && isConfirmed(env.VITE_ENABLE_SUPABASE)) return {}
  const names = new Set(['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', ...Object.keys(env).filter((name) => name.startsWith('VITE_SUPABASE_'))])
  return Object.fromEntries([...names].map((name) => [`import.meta.env.${name}`, '""']))
}
