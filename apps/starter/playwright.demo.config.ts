import { defineConfig, devices } from '@playwright/test'

/** Drives the built static shell straight from file:// — no server involved. */
export default defineConfig({
    testDir: './tests/demo-static',
    fullyParallel: true,
    // A guided tour starves past two workers on a CI runner and misses its targets; locally, Playwright picks by cores.
    ...(process.env['CI'] ? { workers: 2 } : {}),
    expect: { timeout: 10_000 },
    // A stray `test.only` would pass CI while running one spec.
    forbidOnly: !!process.env['CI'],
    reporter: process.env['CI'] ? 'github' : 'list',
    projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
})
