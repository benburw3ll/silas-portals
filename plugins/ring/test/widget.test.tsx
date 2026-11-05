// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import Widget from '../ui/index.tsx'

describe('ring widget', () => {
  it('exists', () => {
    expect(typeof Widget).toBe('function')
  })
})
