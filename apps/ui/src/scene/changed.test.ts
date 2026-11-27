// The one rule for "what a portal shows has changed" (changed.ts): the first read and nothing to
// compare are no change; a change marks a portal unless it is open, and opening clears the mark.
import { describe, expect, it } from 'vitest'
import { isChange, masked, see } from './changed.ts'

describe('the rule for a change', () => {
  it('counts a new string after the first, never the first read or nothing to compare', () => {
    const first = see(null, 'a', false)
    expect(first).toEqual({ shown: 'a', marked: false })
    expect(isChange(null, 'a')).toBe(false)
    expect(isChange(first, null)).toBe(false)
    expect(isChange(first, 'a')).toBe(false)
    expect(isChange(first, 'b')).toBe(true)
    expect(masked('Fed 4 days ago')).toBe(masked('Fed 5 days ago'))
  })

  it('marks a change unless its portal is open, and clears the mark when it is opened', () => {
    const a = see(null, 'a', false)
    const b = see(a, 'b', false)
    expect(b).toEqual({ shown: 'b', marked: true })
    // Nothing to compare (core away) keeps it; the same read again is the same thing seen.
    expect(see(b, null, false)).toBe(b)
    expect(see(b, 'b', false)).toBe(b)
    const opened = see(b, 'b', true)
    expect(opened).toEqual({ shown: 'b', marked: false })
    expect(see(opened, 'b', false)).toBe(opened)
    // A change while it is open is seen; opened while core is away clears it too.
    expect(see(opened, 'c', true)).toEqual({ shown: 'c', marked: false })
    expect(see(b, null, true)).toEqual({ shown: 'b', marked: false })
  })

  it('marks the first read only when asked, and never while open', () => {
    expect(see(null, 'a', false, true)).toEqual({ shown: 'a', marked: true })
    expect(see(null, 'a', true, true)).toEqual({ shown: 'a', marked: false })
    expect(see(null, null, false, true)).toBeNull()
  })
})
