import { BrowserRouter, Navigate, Route, Routes } from 'react-router'
import { DashboardPage } from '../features/dashboard/DashboardPage.tsx'
import { QueuePage } from '../features/dashboard/QueuePage.tsx'
import { AppShell } from './AppShell.tsx'
import { AuthProvider } from './AuthProvider.tsx'
import { RequireAuth, RequireModule, RequirePermission } from './guards.tsx'
import { LoginPage } from './LoginPage.tsx'
import { ModulePage } from './ModulePage.tsx'
import { MODULES } from './modules.ts'

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route element={<RequireAuth />}>
            <Route element={<AppShell />}>
              <Route path="/dashboard" element={<RequirePermission permission="dashboard.read"><DashboardPage /></RequirePermission>} />
              {MODULES.filter((module) => module.key !== 'dashboard').map((module) => (
                <Route key={module.key} path={module.path} element={<RequireModule module={module}><ModulePage key={module.key} module={module} /></RequireModule>} />
              ))}
              <Route path="/queues/:queueKey" element={<QueuePage />} />
              <Route path="*" element={<Navigate to="/dashboard" replace />} />
            </Route>
          </Route>
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  )
}
