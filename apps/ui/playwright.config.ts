// Smoke tests: the real UI in a real browser against a real dev core (scripts/dev.ts, on a
// fresh data home with the fake AI client). The pages are the built UI that core serves, as the
// app's windows get them (#204), with window.__WB__ injected as the shell does (e2e/fixtures.ts).
// Locally they run in the installed Edge, so nothing needs downloading; CI installs Chromium.
import { defineConfig } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'

/** Core's port: the pages come from core, so they share its origin. Each of the owner's CI
 * runners sets its own (SILAS_E2E_PORT), since several share one machine. */
const PORT = Number(process.env.SILAS_E2E_PORT ?? 5199)

/** The browser: the installed Edge locally, and on runners that ask for it (SILAS_E2E_CHANNEL),
 * since Edge is signed and Smart App Control lets it run; otherwise the Chromium CI installs. */
const CHANNEL = process.env.CI === undefined ? 'msedge' : process.env.SILAS_E2E_CHANNEL

// Core's admin token for this run, as the shell's bootstrap token. Set once here, so the workers
// (which load this file again) inherit the same one; never written down.
process.env.SILAS_E2E_TOKEN ??= randomBytes(32).toString('base64url')

/** On CI's busy runners a page can take several times as long (docs/ci-runners.md, "A busy PC"). */
const CI = process.env.CI !== undefined

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  forbidOnly: CI,
  // Three times Playwright's defaults (30 s a test, 5 s an expect) on CI.
  ...(CI ? { timeout: 90_000, expect: { timeout: 15_000 } } : {}),
  reporter: process.env.CI === undefined ? 'list' : [['list'], ['github']],
  use: {
    baseURL: `http://127.0.0.1:${String(PORT)}`,
    ...(CHANNEL === undefined ? {} : { channel: CHANNEL }),
  },
  webServer: {
    command: 'node ../../scripts/dev.ts',
    url: `http://127.0.0.1:${String(PORT)}/hub.html`,
    env: {
      SILAS_HOME: join(import.meta.dirname, '.e2e-home'),
      SILAS_PORT: String(PORT),
      SILAS_DEV_UI: 'served',
      SILAS_BOOTSTRAP_TOKEN: process.env.SILAS_E2E_TOKEN,
      SILAS_DEV_FRESH: '1',
      // A portal switch never restarts this core (scripts/dev.ts ends with it): the hub's switch
      // test sees the change wait for its restart, and switches back, with no race against it.
      SILAS_SWITCH_SETTLE_MS: '600000',
    },
    reuseExistingServer: false,
    // The UI build and core's boot together, on a CI runner that may be busy (scripts/dev.ts): it
    // ran past 120 s three times from 2026-11-22 to 11-26.
    timeout: CI ? 300_000 : 120_000,
  },
})
