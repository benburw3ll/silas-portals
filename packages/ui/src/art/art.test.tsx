// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ART_SLOT_NAMES, ArtSlotsContext, useArtSlots, type ArtSlotName } from './slots.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function stubMotion(reduced: boolean) {
  vi.stubGlobal('matchMedia', () => ({
    matches: reduced,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
}

function Draw({ name }: { name: ArtSlotName }) {
  const parts = useArtSlots()
  const Part = parts[name]
  return <Part />
}

const drawn = (name: ArtSlotName) => {
  const { container } = render(<Draw name={name} />)
  const el = container.querySelector(`[data-art="${name}"]`)
  if (!(el instanceof Element)) throw new Error(`no ${name}`)
  return el
}

describe('the art slots', () => {
  it.each(ART_SLOT_NAMES)('%s draws its default, decorative, when motion is allowed', (name) => {
    stubMotion(false)
    const el = drawn(name)
    expect(el.getAttribute('data-still')).toBe('false')
    // Decorative: hidden from assistive tech (the sphere's glass is; its glyph sits inside).
    expect(el.closest('[aria-hidden="true"]') ?? el.querySelector('[aria-hidden="true"]')).not.toBe(
      null,
    )
  })

  it.each(ART_SLOT_NAMES)('%s draws its still under reduced motion', (name) => {
    stubMotion(true)
    expect(drawn(name).getAttribute('data-still')).toBe('true')
  })

  it('stills the animated field while the page is hidden, and moves again when shown', () => {
    stubMotion(false)
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const el = drawn('gate.background')
    expect(el.getAttribute('data-still')).toBe('true')
    state.mockReturnValue('visible')
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    // The still and the default are different components: read the slot again.
    expect(document.querySelector('[data-art="gate.background"]')?.getAttribute('data-still')).toBe(
      'false',
    )
  })

  it('draws a replacement given through the context instead of the default', () => {
    stubMotion(false)
    const Theirs = () => <i data-art="gate.ring" data-still="false" aria-hidden="true" />
    const { container } = render(
      <ArtSlotsContext.Provider value={{ 'gate.ring': { Default: Theirs, Still: Theirs } }}>
        <Draw name="gate.ring" />
      </ArtSlotsContext.Provider>,
    )
    expect(container.querySelector('i[data-art="gate.ring"]')).not.toBe(null)
  })
})
