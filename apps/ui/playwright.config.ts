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
      WIDGETBUTLER_HOME: join(import.meta.dirname, '.e2e-home'),
      WIDGETBUTLER_UI_PORT: String(PORT),
      WIDGETBUTLER_DEV_FRESH: '1',
    },
    reuseExistingServer: false,
    timeout: 60_000,
  },
})
