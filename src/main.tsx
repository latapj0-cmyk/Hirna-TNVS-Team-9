import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app/App.tsx'
import { BackendContext } from './app/backend/backendContext.ts'
import { loadBackend } from './app/backend/loadBackend.ts'
import './index.css'

const element = document.getElementById('root')
if (!element) throw new Error('Missing #root element')
const root = createRoot(element)

loadBackend(import.meta.env.VITE_APP_MODE, import.meta.env.VITE_ENABLE_SUPABASE).then(
  (backend) => root.render(
    <StrictMode>
      <BackendContext value={backend}>
        <App />
      </BackendContext>
    </StrictMode>,
  ),
  // No fallback to mock mode: a broken Supabase setup must be visible.
  (cause: unknown) => root.render(
    <main role="alert" className="mx-auto max-w-lg p-6">
      <h1 className="text-lg font-semibold">The application could not start</h1>
      <p className="mt-2 text-sm text-rose-800">{cause instanceof Error ? cause.message : 'Unknown configuration error'}</p>
      <p className="mt-2 text-sm text-slate-600">Check VITE_APP_MODE and the settings described in the README.</p>
    </main>,
  ),
)
