// The one rule for "what a portal shows has changed" (changed.ts): the first read and nothing to
// compare are no change; a change marks a portal unless it is open, and opening clears the mark.
// A rail row (#1300) is read by the same rule, on synthetic portals.
import { describe, expect, it } from 'vitest'
import { isChange, lineShownOf, masked, see, seeRows, type Seen } from './changed.ts'
import type { Portal } from './data.ts'

const portal = (id: string, value: string, tone: Portal['state']['tone'] = 'neutral'): Portal => ({
  id,
  name: `Portal ${id}`,
  glyph: 'generic',
  state: { word: '', tone, off: false },
  value,
  views: [],
})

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

  it('reads a row by its line, with nothing to compare while it loads, while off or while core is away', () => {
    const a = portal('a', 'Fed 4 days ago')
    expect(lineShownOf(a, true)).toBe(lineShownOf(portal('a', 'Fed 5 days ago'), true))
    expect(lineShownOf(a, true)).not.toBe(lineShownOf(portal('a', 'Fed 2 Zorbulons'), true))
    expect(lineShownOf(a, true)).not.toBe(lineShownOf(portal('a', 'Fed 4 days ago', 'warn'), true))
    expect(lineShownOf({ ...a, loading: true }, true)).toBeNull()
    expect(lineShownOf(a, false)).toBeNull()
    expect(lineShownOf({ ...a, state: { ...a.state, off: true } }, true)).toBeNull()
  })

  it('marks the rows that changed while another portal was open, until theirs is opened', () => {
    const empty: ReadonlyMap<string, Seen> = new Map()
    const marked = (seen: ReadonlyMap<string, Seen>) =>
      [...seen].flatMap(([id, s]) => (s.marked ? [id] : []))
    // A load, and the same read again, mark nothing and keep the map.
    const loading = seeRows(empty, [{ ...portal('a', ''), loading: true }], true, null, [])
    expect(loading).toBe(empty)
    let seen = seeRows(
      empty,
      [portal('a', '1'), portal('b', '1'), portal('c', '1')],
      true,
      null,
      [],
    )
    expect(marked(seen)).toEqual([])
    expect(
      seeRows(seen, [portal('a', '1'), portal('b', '1'), portal('c', '1')], true, null, []),
    ).toBe(seen)
    // B is open and C kept beside the console: only A is marked.
    const changed = [portal('a', '2'), portal('b', '2'), portal('c', '2')]
    seen = seeRows(seen, changed, true, 'b', ['c'])
    expect(marked(seen)).toEqual(['a'])
    // Core away and back with the same lines: nothing new, A still marked.
    expect(seeRows(seen, changed, false, null, ['c'])).toBe(seen)
    expect(seeRows(seen, changed, true, null, ['c'])).toBe(seen)
    // Opening A clears it; a portal that left the rail is forgotten.
    seen = seeRows(seen, changed, true, 'a', ['c'])
    expect(marked(seen)).toEqual([])
    expect([...seeRows(seen, changed.slice(0, 2), true, 'a', ['c']).keys()]).toEqual(['a', 'b'])
  })

  it('marks the first read only when asked, and never while open', () => {
    expect(see(null, 'a', false, true)).toEqual({ shown: 'a', marked: true })
    expect(see(null, 'a', true, true)).toEqual({ shown: 'a', marked: false })
    expect(see(null, null, false, true)).toBeNull()
  })
})
