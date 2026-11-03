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
    env: {
      // Core tests load the real plugins; keep the usage plugin away from this machine's Codex
      // logs (tests give it their own folders).
      CODEX_HOME: join(tmpdir(), 'wb-test-no-codex'),
    },
  },
})
