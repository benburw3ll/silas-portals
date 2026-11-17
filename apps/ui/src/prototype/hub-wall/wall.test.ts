import { describe, expect, it } from 'vitest'
import { columnsFor, compactRows, MANY_PORTALS, PORTALS, shelfSpan, stateOf } from './data.ts'

// The mockup's stand-in data is the brief's: fourteen synthetic portals in every state.
describe('the workshop wall', () => {
  it('shows fourteen synthetic portals: three off, one to set up, one failing', () => {
    expect(PORTALS).toHaveLength(14)
    expect(PORTALS.every((p) => p.id.startsWith('example-portal-'))).toBe(true)
    const words = PORTALS.map((p) => stateOf(p, p.on).word)
    expect(words.filter((w) => w === 'Off')).toHaveLength(3)
    expect(words.filter((w) => w === 'Set up in the hub')).toHaveLength(1)
    expect(words.filter((w) => w === 'Not responding')).toHaveLength(1)
  })

  it('fits seven tiles across the widest hub, five at 1100 and 960, four at the smallest', () => {
    expect(columnsFor(1440 - 196 - 56)).toBe(7)
    expect(columnsFor(1100 - 196 - 40)).toBe(5)
    expect(columnsFor(960 - 196 - 40)).toBe(5)
    expect(columnsFor(720 - 64 - 32)).toBe(4)
  })

  it('turns the shelves into compact rows under 700 px high or past 21 portals', () => {
    expect(compactRows(960, 14)).toBe(false)
    expect(compactRows(700, 21)).toBe(false)
    expect(compactRows(699, 14)).toBe(true)
    expect(compactRows(480, 14)).toBe(true)
    expect(compactRows(960, 22)).toBe(true)
  })

  it('has thirty synthetic portals for the crowded wall', () => {
    expect(MANY_PORTALS).toHaveLength(30)
    expect(new Set(MANY_PORTALS.map((p) => p.id)).size).toBe(30)
    expect(MANY_PORTALS.every((p) => p.id.startsWith('example-portal-'))).toBe(true)
  })

  it('makes a shelf as long as its portals, from two tiles up to the wall', () => {
    expect(shelfSpan(1, 7)).toBe(2)
    expect(shelfSpan(4, 7)).toBe(4)
    expect(shelfSpan(9, 7)).toBe(7)
  })
})
