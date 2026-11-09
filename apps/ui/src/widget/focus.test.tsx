// @vitest-environment jsdom
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider, createQueryClient } from '@silas/sdk/react'
import { WidgetFrame } from '@silas/ui'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WIDGETS } from '../widgets.gen.ts'
import {
  DESIGNED_FOCUS,
  FOCUS_SIZE,
  FocusChrome,
  FRAME_CHROME_WIDTH,
  RING_BODY_WIDTH,
  RING_BOX,
  RING_CHROME_WIDTH,
  RING_INSIDE,
  STAGE_EVENT,
  viewOf,
} from './focus.ts'

/** The ring portal's live view, its widest body (plugins/ring/ui, WIDE). */
const LIVE_VIEW_WIDTH = 640

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** A core that answers nothing: each body renders its offline or failing state. */
function client() {
  const fetch: typeof globalThis.fetch = () =>
    Promise.resolve(Response.json({ error: 'down' }, { status: 503 }))
  return new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })
}

describe('the focus view (#392)', () => {
  it('reads the view from the hash', () => {
    expect(viewOf('#/zorbulon')).toEqual({ plugin: 'zorbulon', focus: false, ring: false })
    expect(viewOf('#/zorbulon?view=focus')).toEqual({
      plugin: 'zorbulon',
      focus: true,
      ring: false,
    })
    expect(viewOf('#/zorbulon?view=focus&place=ring')).toEqual({
      plugin: 'zorbulon',
      focus: true,
      ring: true,
    })
    expect(viewOf('#/zorbulon?view=other&place=ring')).toEqual({
      plugin: 'zorbulon',
      focus: false,
      ring: false,
    })
  })

  it('sizes the ring’s box round the regular bodies, and leaves the live view to the stage', () => {
    const box = RING_INSIDE * RING_BOX
    expect(RING_BODY_WIDTH).toBeLessThanOrEqual(box)
    expect(LIVE_VIEW_WIDTH + RING_CHROME_WIDTH).toBeGreaterThan(box)
  })

  it.each(Object.keys(WIDGETS).flatMap((id) => [[id, 'stage'] as const, [id, 'ring'] as const]))(
    'shows %s expanded in the %s, with a close control, no compact line, no pin, within its width',
    async (id, place) => {
      vi.stubGlobal('matchMedia', () => ({
        matches: false,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }))
      const load = WIDGETS[id]
      if (load === undefined) throw new Error(id)
      const { default: Widget } = await load()
      const root = document.createElement('div')
      document.body.append(root)
      render(
        <CoreProvider client={client()} queryClient={createQueryClient()}>
          <FocusChrome plugin={id} root={root} ring={place === 'ring'}>
            <Widget />
          </FocusChrome>
        </CoreProvider>,
        { container: root },
      )
      expect(await screen.findByRole('button', { name: /^Close / })).toBeTruthy()
      expect(root.querySelector('[data-place]')?.getAttribute('data-place')).toBe(place)
      expect(document.querySelector('[data-wb-compact]')).toBeNull()
      expect(screen.queryByTitle(/^(Pinned|Unlocked) - /)).toBeNull()
      // The keyboard lands on the body's heading.
      expect(document.activeElement?.tagName).toBe('H1')
      // Each content width, with the frame round it, fits the focus rect, or the ring's box at
      // the inside's size: nothing scrolls sideways (the shell moves a wider body to the stage).
      const [chrome, room] =
        place === 'ring'
          ? [RING_CHROME_WIDTH, RING_INSIDE * RING_BOX]
          : [FRAME_CHROME_WIDTH, FOCUS_SIZE.width]
      const widths = [...root.querySelectorAll<HTMLElement>('section > div[style]')].map((d) =>
        Number.parseFloat(d.style.width),
      )
      expect(widths.length).toBeGreaterThan(0)
      for (const w of widths) expect(w + chrome).toBeLessThanOrEqual(room)
    },
  )

  it('moves to the stage layout when the shell says so, keeping the body', () => {
    const root = document.createElement('div')
    document.body.append(root)
    render(
      <FocusChrome plugin="zorbulon" root={root} ring>
        <WidgetFrame family="glass" title="Zorbulon" width={300}>
          <input aria-label="Draft" defaultValue="kept" />
        </WidgetFrame>
      </FocusChrome>,
      { container: root },
    )
    const draft = screen.getByLabelText<HTMLInputElement>('Draft')
    act(() => {
      window.dispatchEvent(new Event(STAGE_EVENT))
    })
    expect(root.querySelector('[data-place]')?.getAttribute('data-place')).toBe('stage')
    expect(screen.getByLabelText('Draft')).toBe(draft)
  })

  it('sizes the focus rect within the designer’s layouts and round the widest body', () => {
    for (const d of DESIGNED_FOCUS) {
      expect(FOCUS_SIZE.width).toBeLessThanOrEqual(d.width)
      expect(FOCUS_SIZE.height).toBeLessThanOrEqual(d.height)
    }
    expect(LIVE_VIEW_WIDTH + FRAME_CHROME_WIDTH).toBeLessThanOrEqual(FOCUS_SIZE.width)
  })

  it('closes on Escape and on the close control, through the scene’s channel', () => {
    const posted = vi.spyOn(BroadcastChannel.prototype, 'postMessage')
    // Outside the app the view's own window closes too.
    const closed = vi.spyOn(window, 'close').mockImplementation(() => undefined)
    const root = document.createElement('div')
    document.body.append(root)
    render(
      <FocusChrome plugin="zorbulon" root={root}>
        <WidgetFrame family="glass" title="Zorbulon" compact={{ value: '42' }}>
          <input aria-label="Draft" />
        </WidgetFrame>
      </FocusChrome>,
      { container: root },
    )
    expect(document.querySelector('[data-wb-compact]')).toBeNull()
    // Escape in a field is the body's (a draft's cancel): the view stays.
    fireEvent.keyDown(screen.getByLabelText('Draft'), { key: 'Escape' })
    expect(posted).not.toHaveBeenCalled()
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Close Zorbulon' }))
    expect(posted.mock.calls).toEqual([[{ close: 'zorbulon' }], [{ close: 'zorbulon' }]])
    expect(closed).toHaveBeenCalledTimes(2)
    posted.mockRestore()
    closed.mockRestore()
  })
})
