import { describe, expect, it } from 'vitest'
import { counts, grouped, PORTALS, SEARCH_FROM, stateWord } from './data.ts'

const asSaved = (id: string) => PORTALS.find((p) => p.id === id)?.on === true

describe('the ledger mockup’s portals', () => {
  it('show what the brief asks: 14 tiles, three off, one to set up, one failing', () => {
    expect(PORTALS.length).toBe(14)
    expect(PORTALS.length).toBeGreaterThanOrEqual(SEARCH_FROM)
    const words = PORTALS.map((p) => stateWord(p, p.on).word)
    expect(words.filter((w) => w === 'Off').length).toBe(3)
    expect(words.filter((w) => w === 'Set up in the hub').length).toBe(1)
    expect(words.filter((w) => w === 'Not responding').length).toBe(1)
    // The marker build.test.ts looks for in a built folder.
    expect(PORTALS.every((p) => p.id.startsWith('example-portal-'))).toBe(true)
  })

  it('group by cluster in the menu’s order, and keep the off ones', () => {
    const all = grouped(PORTALS, asSaved, '', 'all')
    expect(all.map((c) => c.title)).toEqual(['Home', 'Body', 'Mind', 'Not on the desktop'])
    expect(all.flatMap((c) => c.portals).length).toBe(14)
  })

  it('narrow by the search and the Show filter, dropping empty clusters', () => {
    expect(grouped(PORTALS, asSaved, ' LAMP ', 'all').map((c) => c.portals[0]?.name)).toEqual([
      'Lamps',
    ])
    const off = grouped(PORTALS, asSaved, '', 'off')
    expect(off.flatMap((c) => c.portals.map((p) => p.name))).toEqual([
      'Reading light',
      'Steps',
      'Budget',
    ])
    const needs = grouped(PORTALS, asSaved, '', 'needs')
    expect(needs.flatMap((c) => c.portals.map((p) => p.name))).toEqual(['Plants', 'Sleep band'])
    expect(counts(PORTALS, asSaved)).toEqual({ all: 14, on: 11, off: 3, needs: 2 })
    expect(grouped(PORTALS, asSaved, 'no such portal', 'all')).toEqual([])
  })
})
