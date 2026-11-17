// The Portals page's pure rules (#614): packing, density and the state words, at their edges.
import { describe, expect, it } from 'vitest'
import { hubPageHash, hubRoute, portalHref } from './route.ts'
import { columnsFor, compactRows, portalState, shelfSpan } from './wall.ts'

describe('the Portals page rules', () => {
  it('fits seven tiles across the widest hub, five at 1100 and 960, four at 720', () => {
    // The wall: the window less the rail and the page's sides.
    expect(columnsFor(1440 - 196 - 56)).toBe(7)
    expect(columnsFor(1100 - 196 - 40)).toBe(5)
    expect(columnsFor(960 - 196 - 40)).toBe(5)
    expect(columnsFor(720 - 64 - 32)).toBe(4)
  })

  it('counts columns at their edges: 132 px tiles under an 800 px wall, 150 px from it', () => {
    expect(columnsFor(0)).toBe(1)
    expect(columnsFor(275)).toBe(1)
    expect(columnsFor(276)).toBe(2)
    expect(columnsFor(799)).toBe(5)
    expect(columnsFor(800)).toBe(5)
    expect(columnsFor(959)).toBe(5)
    expect(columnsFor(960)).toBe(6)
  })

  it('makes a shelf as long as its portals, from two tiles up to the wall', () => {
    expect(shelfSpan(1, 7)).toBe(2)
    expect(shelfSpan(4, 7)).toBe(4)
    expect(shelfSpan(9, 7)).toBe(7)
    expect(shelfSpan(3, 1)).toBe(1)
  })

  it('turns the shelves into compact rows under 700 px high or past 21 portals', () => {
    expect(compactRows(700, 21)).toBe(false)
    expect(compactRows(699, 21)).toBe(true)
    expect(compactRows(700, 22)).toBe(true)
    expect(compactRows(1200, 1)).toBe(false)
  })

  it('says a portal’s state in the compact line’s words', () => {
    const on = { on: true, running: true }
    expect(portalState({ on: false, running: false }, undefined)).toMatchObject({
      word: 'Off',
      lit: false,
      needsYou: false,
    })
    expect(portalState({ on: true, running: false }, undefined).word).toBe('on after the restart')
    expect(portalState({ on: false, running: true }, undefined)).toMatchObject({
      word: 'off after the restart',
      lit: false,
    })
    expect(portalState(on, { state: 'ready' })).toMatchObject({ word: 'Ready', tone: 'good' })
    expect(portalState(on, { state: 'needs-setup', step: 'Pair it.' })).toMatchObject({
      word: 'Set up in the hub',
      tone: 'warn',
      needsYou: true,
    })
    expect(portalState(on, { state: 'failing', cause: 'Timed out.' })).toMatchObject({
      word: 'Not responding',
      tone: 'bad',
      needsYou: true,
    })
    // No status read yet: never "Ready" unseen.
    expect(portalState(on, undefined)).toMatchObject({ word: 'On', tone: 'neutral' })
  })

  it('links a portal to its page, keeping the hub screen’s ?scene=1', () => {
    expect(portalHref('zorbulon', '#/portals')).toBe('#/portals/zorbulon')
    expect(portalHref('zorbulon', '#/portals?scene=1')).toBe('#/portals/zorbulon?scene=1')
  })

  it('keeps the slash of the scene’s portals/<id> page, so the dev hub opens the portal', () => {
    const hash = hubPageHash('portals/zorb-lamp')
    expect(hash).toBe('#/portals/zorb-lamp')
    expect(hubRoute(`${hash}?scene=1`, ['portals']).portal).toBe('zorb-lamp')
    expect(hubPageHash('portals')).toBe('#/portals')
  })
})
