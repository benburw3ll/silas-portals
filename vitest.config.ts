import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: [
      'scripts/**/*.test.ts',
      'apps/*/src/**/*.test.ts',
      'apps/*/test/**/*.test.ts',
      'packages/*/src/**/*.test.{ts,tsx}',
      'plugins/*/test/**/*.test.{ts,tsx}',
    ],
    passWithNoTests: true,
  },
})
