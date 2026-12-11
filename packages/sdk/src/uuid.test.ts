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

  it('keeps ids made in one millisecond in the order they were made (RFC 9562, 6.2)', () => {
    // A fake clock gives rows one time, so their order rests on the id.
    const at = new Date('2030-01-01T08:00:00Z')
    const ids = Array.from({ length: 1000 }, () => uuidv7(at))
    expect(
      ids.every((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-/.test(id)),
    ).toBe(true)
    expect(new Set(ids).size).toBe(ids.length)
    expect([...ids].sort()).toEqual(ids)
    expect(ids.every((id) => id.startsWith(ids[0]?.slice(0, 13) ?? '-'))).toBe(true)
    // Another millisecond draws fresh: an earlier one still sorts before.
    expect(uuidv7(new Date(at.getTime() - 1)) < (ids[0] ?? '')).toBe(true)
    expect(uuidv7(new Date(at.getTime() + 1)) > (ids.at(-1) ?? '')).toBe(true)
  })
})
