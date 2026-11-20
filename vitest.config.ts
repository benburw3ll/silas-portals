import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from 'vitest/config'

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
    // While the repo is private, CI runs on the owner's runners, which share one PC
    // (docs/ci-runners.md): with a worker per core each, a test file's worker could take over
    // vitest's fixed 60 s to start and failed the job (2026-11-17). Half the cores on CI.
    ...(process.env.CI === undefined ? {} : { maxWorkers: '50%' }),
    env: {
      // Core tests load the real plugins; keep the usage plugin away from this machine's Codex
      // logs (tests give it their own folders).
      CODEX_HOME: join(tmpdir(), 'wb-test-no-codex'),
    },
  },
})
