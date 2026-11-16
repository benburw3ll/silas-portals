import { defineConfig } from 'vitest/config'

// The spike runs on its own (pnpm --filter @silas/echo-spike spike), in a real child process so
// open sockets and signal handlers are this process's own.
export default defineConfig({
  test: {
    include: ['*.spike.test.ts'],
    pool: 'forks',
    testTimeout: 240_000,
    hookTimeout: 60_000,
  },
})
