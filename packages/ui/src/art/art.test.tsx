// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SCENE_FRAMES, SCENE_LAYERS } from './layers.ts'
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

  const LAYER_OF: Record<ArtSlotName, string> = {
    'gate.background': SCENE_LAYERS.field.src,
    'gate.ring': SCENE_LAYERS.ring.src,
    'gate.wall': SCENE_LAYERS.wall.src,
    'gate.bench': SCENE_LAYERS.figure.src,
    'orb.sphere': SCENE_LAYERS.orb.src,
    'slot.frame': SCENE_FRAMES.slot.src,
    'focus.frame': SCENE_FRAMES.focus.src,
  }

  it.each(ART_SLOT_NAMES)('%s draws its own layer from the owner renders, as WebP', (name) => {
    stubMotion(false)
    const { container } = render(<Draw name={name} />)
    const used = [...container.innerHTML.matchAll(/\/scene\/[a-z-]+\.webp/g)].map((m) => m[0])
    expect(used.length).toBeGreaterThan(0)
    expect(new Set(used)).toEqual(new Set([LAYER_OF[name]]))
  })

  it.each(ART_SLOT_NAMES)('%s draws its vector still when its image cannot load', (name) => {
    stubMotion(false)
    const { container } = render(<Draw name={name} />)
    const image = container.querySelector('img, image')
    if (image === null) throw new Error(`no image in ${name}`)
    fireEvent.error(image)
    const el = container.querySelector(`[data-art="${name}"]`)
    expect(el?.getAttribute('data-still')).toBe('true')
    expect(container.innerHTML).not.toMatch(/\/scene\//)
  })

  it('hides the idle figure while something is inside the ring, and shows it again after', () => {
    stubMotion(false)
    const Figure = ({ inside }: { inside: boolean }) => {
      const { 'gate.bench': Bench } = useArtSlots()
      return <Bench inside={inside} />
    }
    const { container, rerender } = render(<Figure inside />)
    expect(container.querySelector('[data-art="gate.bench"]')).toBe(null)
    rerender(<Figure inside={false} />)
    expect(container.querySelector('[data-art="gate.bench"]')).not.toBe(null)
  })

  it.each([
    ['slot.frame', 'slot-frame.webp', '24 fill', '12px'],
    ['focus.frame', 'focus-frame.webp', '32 fill', '16px'],
  ] as const)(
    '%s is a nine-slice outside its box, so it fits any size without stretching',
    (name, file, slice, border) => {
      stubMotion(false)
      // The same frame in a 356 by 120 slot, a 432 by 124 one and a focus rect: nothing in its
      // styles depends on the box, the corners keep their slice and the edges repeat in tiles.
      for (const [width, height] of [
        [356, 120],
        [432, 124],
        [640, 480],
      ]) {
        const { container, unmount } = render(
          <div style={{ position: 'relative', width, height }}>
            <Draw name={name} />
          </div>,
        )
        const el = container.querySelector(`[data-art="${name}"]`)
        if (!(el instanceof HTMLElement)) throw new Error(`no ${name}`)
        expect(el.style.borderImageSource).toContain(`/scene/${file}`)
        expect(el.style.borderImageSlice).toBe(slice)
        expect(el.style.borderImageWidth).toBe(border)
        expect(el.style.borderImageRepeat).toBe('round')
        expect(el.style.borderWidth).toBe(border)
        expect(el.style.top).toBe(`-${border}`)
        expect(el.style.width).toBe('')
        expect(el.style.height).toBe('')
        unmount()
      }
    },
  )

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
