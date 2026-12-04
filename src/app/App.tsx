import type { ReactNode } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router'
import { DashboardPage } from '../features/dashboard/DashboardPage.tsx'
import { BookingPage } from '../features/dispatch/BookingPage.tsx'
import { DispatchPage } from '../features/dispatch/DispatchPage.tsx'
import { TripHistoryPage } from '../features/dispatch/TripHistoryPage.tsx'
import { TripPage } from '../features/dispatch/TripPage.tsx'
import { QueuePage } from '../features/dashboard/QueuePage.tsx'
import { DriverFormPage } from '../features/drivers/DriverFormPage.tsx'
import { DriverProfilePage } from '../features/drivers/DriverProfilePage.tsx'
import { DriversPage } from '../features/drivers/DriversPage.tsx'
import { ByFleetAccess } from '../features/fleet/ByFleetAccess.tsx'
import { FleetPage } from '../features/fleet/FleetPage.tsx'
import { ServiceFleetPage, ServiceVehiclePage } from '../features/fleet/ServicePages.tsx'
import { VehicleFormPage } from '../features/fleet/VehicleFormPage.tsx'
import { VehicleProfilePage } from '../features/fleet/VehicleProfilePage.tsx'
import { RatePolicyPage } from '../features/wallet/RatePolicyPage.tsx'
import { SettlementMonitorPage } from '../features/wallet/SettlementMonitorPage.tsx'
import { TopUpsPage } from '../features/wallet/TopUpsPage.tsx'
import { WalletPage } from '../features/wallet/WalletPage.tsx'
import { AppShell } from './AppShell.tsx'
import { AuthProvider } from './AuthProvider.tsx'
import { useBackend } from './backend/backendContext.ts'
import { RequireAuth, RequireModule, RequirePermission } from './guards.tsx'
import { LoginPage } from './LoginPage.tsx'
import { ModulePage } from './ModulePage.tsx'
import { MODULES, moduleByKey, type AppModule } from './modules.ts'

export function App() {
  const { records } = useBackend()
  // Modules with record screens replace the read-only page when the backend has repositories.
  const screens: Partial<Record<string, ReactNode>> = records
    ? { drivers: <DriversPage />, fleet: <ByFleetAccess operational={<FleetPage />} service={<ServiceFleetPage />} />, dispatch: <DispatchPage />, wallet: <WalletPage /> }
    : {}
  const guarded = (key: 'drivers' | 'fleet' | 'dispatch', screen: ReactNode, manage = false) => (
    <RequireModule module={moduleByKey(key) as AppModule}>
      {manage ? <RequirePermission permission={`${key}.manage`}>{screen}</RequirePermission> : screen}
    </RequireModule>
  )

  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route element={<RequireAuth />}>
            <Route element={<AppShell />}>
              <Route path="/dashboard" element={<RequirePermission permission="dashboard.read"><DashboardPage /></RequirePermission>} />
              {MODULES.filter((module) => module.key !== 'dashboard').map((module) => (
                <Route key={module.key} path={module.path} element={<RequireModule module={module}>{screens[module.key] ?? <ModulePage key={module.key} module={module} />}</RequireModule>} />
              ))}
              {records && (
                <>
                  <Route path="/drivers/new" element={guarded('drivers', <DriverFormPage key="new" />, true)} />
                  <Route path="/drivers/:id" element={guarded('drivers', <DriverProfilePage />)} />
                  <Route path="/drivers/:id/edit" element={guarded('drivers', <DriverFormPage key="edit" />, true)} />
                  <Route path="/fleet/new" element={guarded('fleet', <VehicleFormPage key="new" />, true)} />
                  <Route path="/fleet/:id" element={guarded('fleet', <ByFleetAccess operational={<VehicleProfilePage />} service={<ServiceVehiclePage />} />)} />
                  <Route path="/fleet/:id/edit" element={guarded('fleet', <VehicleFormPage key="edit" />, true)} />
                  <Route path="/dispatch/history" element={guarded('dispatch', <TripHistoryPage />)} />
                  <Route path="/dispatch/bookings/:id" element={guarded('dispatch', <BookingPage />)} />
                  <Route path="/dispatch/trips/:id" element={guarded('dispatch', <TripPage />)} />
                  <Route path="/wallet/settlements" element={<RequireModule module={moduleByKey('wallet') as AppModule}><SettlementMonitorPage /></RequireModule>} />
                  <Route path="/wallet/top-ups" element={<RequireModule module={moduleByKey('wallet') as AppModule}><TopUpsPage /></RequireModule>} />
                  <Route path="/wallet/rates" element={<RequireModule module={moduleByKey('wallet') as AppModule}><RatePolicyPage /></RequireModule>} />
                </>
              )}
              <Route path="/queues/:queueKey" element={<QueuePage />} />
              <Route path="*" element={<Navigate to="/dashboard" replace />} />
            </Route>
          </Route>
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  )
}
