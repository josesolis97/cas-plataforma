import { defineConfig, devices } from '@playwright/test'

const PORT = 4173
const BASE_URL = `http://127.0.0.1:${PORT}`

// Viewport checks: key pages at the four sizes the app must support. All network traffic is mocked
// (see e2e/mock.ts), so the Vite proxy to Traccar is never used.
const viewport = (name: string, width: number, height: number, metadata: Record<string, unknown> = {}) => ({
  name,
  metadata,
  use: { ...devices['Desktop Chrome'], viewport: { width, height } },
})

export default defineConfig({
  testDir: './e2e',
  testMatch: '*.spec.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: [['list']],
  snapshotPathTemplate: '{testDir}/__screenshots__/{projectName}/{arg}{ext}',
  expect: { timeout: 15_000, toHaveScreenshot: { maxDiffPixelRatio: 0.01, animations: 'disabled', stylePath: './e2e/no-motion.css' } },
  use: {
    baseURL: BASE_URL,
    locale: 'es-AR',
    timezoneId: 'America/Argentina/Buenos_Aires',
    reducedMotion: 'reduce',
    // No service worker or push registration while testing
    serviceWorkers: 'block',
  },
  projects: [
    viewport('phone', 360, 640),
    viewport('tablet', 768, 1024),
    // Specs that set their own viewport (header.spec.ts) run only in the project flagged `runsOnce`
    viewport('laptop', 1366, 768, { runsOnce: true }),
    viewport('desktop', 1920, 1080),
  ],
  // Built bundle served by `vite preview`: faster and steadier than the dev server. The proxy to
  // Traccar exists in vite.config.ts but nothing is ever sent to it because every /api call is intercepted.
  webServer: {
    command: `VITE_E2E=1 npm run build && npx vite preview --port ${PORT} --strictPort --host 127.0.0.1`,
    url: BASE_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
})
