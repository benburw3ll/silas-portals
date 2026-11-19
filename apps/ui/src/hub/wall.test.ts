// The Portals page's pure rules (#614): the state words at their edges, and the portal links.
import { describe, expect, it } from 'vitest'
import { hubPageHash, hubRoute, portalHref } from './route.ts'
import { portalState } from './wall.ts'

describe('the Portals page rules', () => {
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
