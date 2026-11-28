// The real-Chromium spec of an act with nobody at the PC (#1337, rung 4): Playwright's own
// Chromium (the browser the extension's test build loads into; branded Chrome no longer takes
// --load-extension) against a local fake store, with no core and no native host. The setup
// builds the test build first (build.ts --test-grants, into e2e/dist). CI installs that Chromium
// on every runner; a missing one fails the run, never skips it.
import { defineConfig } from '@playwright/test'

/** On CI's busy runners a page can take several times as long (docs/ci-runners.md, "A busy PC"). */
const CI = process.env.CI !== undefined

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/setup.ts',
  workers: 1,
  forbidOnly: CI,
  timeout: CI ? 180_000 : 90_000,
  expect: { timeout: CI ? 15_000 : 5_000 },
  reporter: CI ? [['list'], ['github']] : 'list',
})
