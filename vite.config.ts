import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { supabaseDefines } from './src/app/backend/appMode.ts'

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss()],
  // The project URL and key reach the browser only in confirmed Supabase mode, even if .env defines them.
  define: supabaseDefines(loadEnv(mode, process.cwd(), 'VITE_')),
}))
