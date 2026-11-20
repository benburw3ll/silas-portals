import { describe, expect, it } from 'vitest'
import { anglesFor } from '../server/plan.ts'

describe('hunt plans', () => {
  it('drops the generics angle when the owner wants the exact brand', () => {
    expect(anglesFor('quick', true)).toContain('generics')
    expect(anglesFor('quick', false)).not.toContain('generics')
    expect(anglesFor('deep', true).length).toBeGreaterThan(anglesFor('quick', true).length)
  })
})
