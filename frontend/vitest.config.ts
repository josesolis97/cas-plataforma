import path from 'node:path'
import { defineConfig } from 'vitest/config'

// Tests cover pure logic only, so they skip the app's Vite config (PWA, proxy) and run in node
export default defineConfig({
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  test: { environment: 'node', include: ['src/**/*.test.{ts,tsx}'] },
})
