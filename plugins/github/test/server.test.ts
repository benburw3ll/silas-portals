import { fakeContext } from '@silas/sdk/testing'
import { describe, expect, it } from 'vitest'
import plugin from '../server/index.ts'

const NOW = new Date('2026-01-02T03:04:05.000Z')

describe('github on the server', () => {
  it('reports its state (#206)', async () => {
    const { ctx } = fakeContext({ now: NOW })
    expect(await plugin.status?.(ctx)).toEqual({ state: 'ready' })
  })
})
