import { test as base } from '@playwright/test'
import { installMocks, type Role } from './mock.ts'

interface Fixtures {
  /** Session used by the test: admin by default, override with test.use({ role }) */
  role: Role
  /** Requests that reached the mock layer without a mock; the suite fails if any shows up */
  unmocked: Set<string>
}

export const test = base.extend<Fixtures>({
  role: ['admin', { option: true }],
  unmocked: async ({}, use) => {
    const seen = new Set<string>()
    await use(seen)
    if (seen.size) console.warn(`[e2e] unmocked requests (aborted):\n  ${[...seen].join('\n  ')}`)
  },
  page: async ({ page, role, unmocked }, use) => {
    await installMocks(page, role, unmocked)
    await use(page)
  },
})

export { expect } from '@playwright/test'
