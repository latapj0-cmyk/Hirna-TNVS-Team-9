/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** 'mock' (default) or 'supabase'. */
  readonly VITE_APP_MODE?: string
  readonly VITE_ENABLE_SUPABASE?: string
  readonly VITE_SUPABASE_URL?: string
  readonly VITE_SUPABASE_ANON_KEY?: string
}
