import { defineConfig } from 'vitest/config'

// While the repo is private, CI runs on the owner's runners, which share one PC with each other and
// the owner's sessions (docs/ci-runners.md, "A busy PC"). Locally the defaults stay, so a test that
// grows slow is still noticed where it is written.
const ci = process.env.CI !== undefined

export default defineConfig({
  test: {
    include: [
      'scripts/**/*.test.ts',
      'apps/*/src/**/*.test.{ts,tsx}',
      'apps/*/test/**/*.test.ts',
      'packages/*/src/**/*.test.{ts,tsx}',
      'plugins/*/test/**/*.test.{ts,tsx}',
    ],
    passWithNoTests: true,
    ...(ci
      ? {
          // With a worker per core each, a test file's worker could take over vitest's fixed 60 s
          // to start and failed the job (2026-11-17). Half the cores on CI.
          maxWorkers: '50%',
          // Six times the defaults (5 s and 10 s). From 2026-11-22 to 11-26, 36 of 213 CI attempts
          // failed on a timeout, in about 50 different tests that each take under a second alone.
          // A test that really hangs still fails, after 30 s.
          testTimeout: 30_000,
          hookTimeout: 60_000,
          // The same allowance for testing-library's findBy and waitFor, vitest's vi.waitFor and
          // vi.waitUntil (in the setup file) and expect.poll: ten times their 1 s.
          setupFiles: ['scripts/vitest-ci.setup.ts'],
          expect: { poll: { timeout: 10_000 } },
        }
      : {}),
  },
})
