// Smoke tests: the real UI in a real browser against a real dev core (scripts/dev.ts, on a
// fresh data home with the fake AI client). Locally they run in the installed Edge, so nothing
// needs downloading; CI installs Chromium.
import { defineConfig } from '@playwright/test'
import { join } from 'node:path'

const PORT = 5199

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  forbidOnly: process.env.CI !== undefined,
  reporter: process.env.CI === undefined ? 'list' : [['list'], ['github']],
  use: {
    baseURL: `http://127.0.0.1:${String(PORT)}`,
    ...(process.env.CI === undefined ? { channel: 'msedge' } : {}),
  },
  webServer: {
    command: 'node ../../scripts/dev.ts',
    url: `http://127.0.0.1:${String(PORT)}/hub.html`,
    env: {
      SILAS_HOME: join(import.meta.dirname, '.e2e-home'),
      SILAS_UI_PORT: String(PORT),
      SILAS_DEV_FRESH: '1',
      // A portal switch never restarts this core (scripts/dev.ts ends with it): the hub's switch
      // test sees the change wait for its restart, and switches back, with no race against it.
      SILAS_SWITCH_SETTLE_MS: '600000',
    },
    reuseExistingServer: false,
    timeout: 60_000,
  },
})
