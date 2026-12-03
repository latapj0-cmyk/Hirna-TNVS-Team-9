import { resolveAppMode } from './appMode.ts'
import type { Backend } from './types.ts'

/**
 * Keep both imports dynamic. A static import of the Supabase backend would create the client in mock
 * mode too; tests/mockMode.test.ts fails if one appears.
 */
export async function loadBackend(rawMode: string | undefined, enable: string | undefined): Promise<Backend> {
  if (resolveAppMode(rawMode, enable) === 'supabase') return (await import('./supabaseBackend.ts')).supabaseBackend
  const [{ createMockBackend }, { indexedDbDocuments }] = await Promise.all([import('./mock/mockBackend.ts'), import('./mock/documentStore.ts')])
  return createMockBackend(window.localStorage, indexedDbDocuments())
}
