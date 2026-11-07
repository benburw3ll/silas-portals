// Synthetic: proves CI's `pnpm check` job fails when the test job fails (#273). Removed next commit.
import { expect, test } from 'vitest'

test('fan-in proof: fails on purpose', () => {
  expect(1).toBe(2)
})
