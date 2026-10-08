import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router'
import { ApiError } from '@/api'
import { LoginPage } from '@/features/auth/LoginPage'
import { RequireAuth } from '@/features/auth/RequireAuth'
import { HistoryPage } from '@/features/history/HistoryPage'
import { LivePage } from '@/features/live/LivePage'
import { GeofenceReportPage } from '@/features/reports/GeofenceReportPage'
import { InputsReportPage } from '@/features/reports/InputsReportPage'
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
            <Route path="reports/inputs" element={<InputsReportPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  )
}
