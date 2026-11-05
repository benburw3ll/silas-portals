import { describe, expect, it } from 'vitest'
import plugin from '../server/index.ts'

describe('ring', () => {
  it('is the ring plugin', () => {
    expect(plugin.manifest.id).toBe('ring')
  })
})
