import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router'
import { ApiError } from '@/api'
import { AuditPage } from '@/features/audit/AuditPage'
import { RequireAdmin } from '@/features/audit/RequireAdmin'
import { LoginPage } from '@/features/auth/LoginPage'
import { RequireAuth } from '@/features/auth/RequireAuth'
import { ExpiriesPage } from '@/features/documents/ExpiriesPage'
import { RequireTrips } from '@/features/trips/RequireTrips'
import { TripDetailPage } from '@/features/trips/TripDetailPage'
import { TripReportPage } from '@/features/trips/TripReportPage'
import { TripsPage } from '@/features/trips/TripsPage'
import { WaitsPage } from '@/features/waits/WaitsPage'
import { FleetPage } from '@/features/fleet/FleetPage'
import { HistoryPage } from '@/features/history/HistoryPage'
import { LivePage } from '@/features/live/LivePage'
import { GeofenceReportPage } from '@/features/reports/GeofenceReportPage'
// import { InputsReportPage } from '@/features/reports/InputsReportPage' // hidden temporarily, see the route below
import { IdleReportPage } from '@/features/reports/IdleReportPage'
import { KmReportPage } from '@/features/reports/KmReportPage'
import { RouteReportPage } from '@/features/reports/RouteReportPage'
import { WaitReportPage } from '@/features/waits/WaitReportPage'
import { SharedLinksPage } from '@/features/share/SharedLinksPage'
import { SharePage } from '@/features/share/SharePage'
import { AppShell } from '@/features/shell/AppShell'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // No reintentar errores de sesión: RequireAuth redirige al login
      retry: (count, error) => !(error instanceof ApiError && error.status === 401) && count < 2,
      refetchOnWindowFocus: false,
    },
  },
})

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          {/* Pública: la abre quien recibe un link compartido, sin cuenta propia */}
          <Route path="/share" element={<SharePage />} />
          <Route
            element={
              <RequireAuth>
                <AppShell />
              </RequireAuth>
            }
          >
            <Route index element={<LivePage />} />
            <Route path="units/:unitId" element={<LivePage />} />
            <Route path="history" element={<HistoryPage />} />
            <Route path="reports" element={<GeofenceReportPage />} />
            {/* Sensores report hidden temporarily: restore the import above and use element={<InputsReportPage />} */}
            <Route path="reports/inputs" element={<Navigate to="/reports" replace />} />
            <Route path="reports/km" element={<KmReportPage />} />
            <Route path="reports/route" element={<RouteReportPage />} />
            <Route path="reports/waits" element={<WaitReportPage />} />
            <Route path="reports/idle" element={<IdleReportPage />} />
            <Route path="fleet" element={<FleetPage />} />
            <Route path="shared" element={<SharedLinksPage />} />
            <Route path="expiries" element={<ExpiriesPage />} />
            <Route path="esperando" element={<WaitsPage />} />
            <Route
              path="trips"
              element={
                <RequireTrips>
                  <TripsPage />
                </RequireTrips>
              }
            />
            <Route
              path="trips/:tripId"
              element={
                <RequireTrips>
                  <TripDetailPage />
                </RequireTrips>
              }
            />
            <Route
              path="trips/:tripId/report"
              element={
                <RequireTrips>
                  <TripReportPage />
                </RequireTrips>
              }
            />
            <Route
              path="audit"
              element={
                <RequireAdmin>
                  <AuditPage />
                </RequireAdmin>
              }
            />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  )
}
