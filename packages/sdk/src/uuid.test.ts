import { describe, expect, it } from 'vitest'
import { uuidv7 } from './uuid.ts'

describe('uuidv7 (ADR-0020 rule 4)', () => {
  it('is a version 7 UUID that sorts by the time it is given', () => {
    const early = uuidv7(new Date('2030-01-01T08:00:00Z'))
    const late = uuidv7(new Date('2030-01-01T08:00:00.001Z'))
    expect(early).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(early < late).toBe(true)
    expect(uuidv7(new Date('2030-01-01T08:00:00Z')).slice(0, 13)).toBe(early.slice(0, 13))
  })
})
