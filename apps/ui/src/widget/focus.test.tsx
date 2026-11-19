// @vitest-environment jsdom
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider, createQueryClient } from '@silas/sdk/react'
import { WidgetFrame } from '@silas/ui'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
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
  PAGE_COLUMN,
  PLACE_EVENT,
  RING_INSIDE,
  viewOf,
} from './focus.ts'

/** What the slot's plate adds round a body's content width: its padding (focus.module.css). */
const SLOT_CHROME_WIDTH = 2 * 16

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
    expect(viewOf('#/zorbulon')).toEqual({
      plugin: 'zorbulon',
      focus: false,
      place: null,
      card: null,
    })
    expect(viewOf('#/zorbulon?view=focus')).toEqual({
      plugin: 'zorbulon',
      focus: true,
      place: 'stage',
      card: null,
    })
    expect(viewOf('#/zorbulon?view=focus&place=ring')).toEqual({
      plugin: 'zorbulon',
      focus: true,
      place: 'ring',
      card: null,
    })
    expect(viewOf('#/zorbulon?view=focus&place=page')).toEqual({
      plugin: 'zorbulon',
      focus: true,
      place: 'page',
      card: null,
    })
    expect(viewOf('#/zorbulon?view=focus&place=slot').place).toBe('slot')
    expect(viewOf('#/zorbulon?view=focus&place=pane')).toEqual({
      plugin: 'zorbulon',
      focus: true,
      place: 'pane',
      card: null,
    })
    expect(viewOf('#/zorbulon?view=focus&place=elsewhere').place).toBe('stage')
    expect(viewOf('#/zorbulon?view=other&place=ring')).toEqual({
      plugin: 'zorbulon',
      focus: false,
      place: null,
      card: null,
    })
    // A card slot (ADR-0032): its view id, or empty for one that is not a view id.
    expect(viewOf('#/zorbulon?view=slot&card=rooms')).toMatchObject({ focus: false, card: 'rooms' })
    expect(viewOf('#/zorbulon?view=slot&card=a%26b').card).toBe('')
  })

  it('sizes the ring’s box round the regular bodies, and leaves the live view to the stage', () => {
    const box = RING_INSIDE * RING_BOX
    expect(RING_BODY_WIDTH).toBeLessThanOrEqual(box)
    expect(LIVE_VIEW_WIDTH + RING_CHROME_WIDTH).toBeGreaterThan(box)
  })

  it.each(
    Object.keys(WIDGETS).flatMap((id) => [
      [id, 'stage'] as const,
      [id, 'ring'] as const,
      [id, 'page'] as const,
      [id, 'slot'] as const,
    ]),
  )(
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
          <FocusChrome plugin={id} root={root} place={place}>
            <Widget />
          </FocusChrome>
        </CoreProvider>,
        { container: root },
      )
      expect(await screen.findByRole('button', { name: /^Close / })).toBeTruthy()
      expect(root.querySelector('[data-place]')?.getAttribute('data-place')).toBe(place)
      // The body's title, and the move the place offers (#468): out to the page, or back in.
      expect(root.querySelector('section h1')?.textContent).toBeTruthy()
      const move = place === 'page' ? 'Back to the ring' : 'Open the full page'
      expect(screen.getAllByRole('button', { name: move }).length).toBeGreaterThan(0)
      expect(
        screen.queryByRole('button', {
          name: place === 'page' ? 'Open the full page' : 'Back to the ring',
        }),
      ).toBeNull()
      expect(document.querySelector('[data-wb-compact]')).toBeNull()
      expect(screen.queryByTitle(/^(Pinned|Unlocked) - /)).toBeNull()
      // The keyboard lands on the body's heading.
      expect(document.activeElement?.tagName).toBe('H1')
      // Each content width, with the frame round it, fits the focus rect, or the ring's box at
      // the inside's size: nothing scrolls sideways (the shell moves a wider body to the stage).
      const [chrome, room] =
        place === 'ring'
          ? [RING_CHROME_WIDTH, RING_INSIDE * RING_BOX]
          : place === 'page'
            ? [0, PAGE_COLUMN]
            : place === 'slot'
              ? [SLOT_CHROME_WIDTH, FOCUS_SIZE.width]
              : [FRAME_CHROME_WIDTH, FOCUS_SIZE.width]
      const widths = [...root.querySelectorAll<HTMLElement>('section > div[style]')].map((d) =>
        Number.parseFloat(d.style.width),
      )
      expect(widths.length).toBeGreaterThan(0)
      for (const w of widths) expect(w + chrome).toBeLessThanOrEqual(room)
    },
  )

  it.each(Object.keys(WIDGETS))(
    'shows %s in the console’s pane in the console family, with its controls (#699)',
    async (id) => {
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
          <FocusChrome plugin={id} root={root} place="pane">
            <Widget />
          </FocusChrome>
        </CoreProvider>,
        { container: root },
      )
      expect(await screen.findByRole('button', { name: /^Close / })).toBeTruthy()
      expect(root.querySelector('[data-place]')?.getAttribute('data-place')).toBe('pane')
      const families = [...root.querySelectorAll('[data-wb-family]')].map((f) =>
        f.getAttribute('data-wb-family'),
      )
      expect(families.length).toBeGreaterThan(0)
      expect(new Set(families)).toEqual(new Set(['console']))
      expect(screen.getAllByRole('button', { name: 'Open the full page' }).length).toBeGreaterThan(
        0,
      )
      expect(document.querySelector('[data-wb-compact]')).toBeNull()
      expect(document.activeElement?.tagName).toBe('H1')
    },
  )

  const zorbulon = (place: 'ring' | 'stage' | 'page' | 'slot' | 'pane') => {
    const root = document.createElement('div')
    document.body.append(root)
    render(
      <FocusChrome plugin="zorbulon" root={root} place={place}>
        <WidgetFrame family="glass" title="Zorbulon" width={300}>
          <input aria-label="Draft" defaultValue="kept" />
        </WidgetFrame>
      </FocusChrome>,
      { container: root },
    )
    return () => root.querySelector('[data-place]')?.getAttribute('data-place')
  }
  const shellSays = (place: string) => {
    act(() => {
      window.dispatchEvent(new CustomEvent(PLACE_EVENT, { detail: place }))
    })
  }

  it('moves to the place the shell says, keeping the body', () => {
    const at = zorbulon('ring')
    const draft = screen.getByLabelText<HTMLInputElement>('Draft')
    shellSays('stage')
    expect(at()).toBe('stage')
    shellSays('page')
    expect(at()).toBe('page')
    shellSays('zorbulon')
    expect(at()).toBe('page')
    shellSays('ring')
    expect(at()).toBe('ring')
    expect(screen.getByLabelText('Draft')).toBe(draft)
  })

  it('pops out onto the page and back with the frame’s controls, keeping the body (#468)', () => {
    // Outside the app there is no shell: the page moves itself.
    const at = zorbulon('ring')
    const draft = screen.getByLabelText<HTMLInputElement>('Draft')
    fireEvent.change(draft, { target: { value: 'Habit A' } })
    expect(screen.queryByRole('button', { name: 'Back to the ring' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open the full page' }))
    expect(at()).toBe('page')
    // The page is the hub screen's plate, and the close control stays.
    expect(screen.getByRole('button', { name: 'Close Zorbulon' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Open the full page' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Back to the ring' }))
    expect(at()).toBe('ring')
    expect(screen.getByLabelText<HTMLInputElement>('Draft')).toBe(draft)
    expect(draft.value).toBe('Habit A')
  })

  it('opens under a slot as an opaque plate, pops out and comes back there (#472)', async () => {
    const at = zorbulon('slot')
    const place = document.querySelector('[data-place="slot"]')
    // The plate's class from the shared sheet (jsdom keeps CSS module names as given).
    expect(place?.className).toMatch(/plate/)
    // Outside the app the page moves itself; back from the page it is under its slot again.
    fireEvent.click(screen.getByRole('button', { name: 'Open the full page' }))
    expect(at()).toBe('page')
    fireEvent.click(screen.getByRole('button', { name: 'Back to the ring' }))
    expect(at()).toBe('slot')
    shellSays('slot')
    expect(at()).toBe('slot')
    const css = await readFile(join(import.meta.dirname, 'focus.module.css'), 'utf8')
    const rule = (selector: string) => {
      const from = css.indexOf(`${selector} {`)
      expect(from, selector).toBeGreaterThanOrEqual(0)
      return css.slice(from, css.indexOf('}', from))
    }
    // It scrolls inside the cap, and the page fits the window to the body's own width.
    expect(rule(".place[data-place='slot'] > .box")).toMatch(/overflow: hidden auto/)
    expect(rule(".place[data-place='slot'] .measure")).toMatch(/width: max-content/)
    expect(rule(".place[data-place='slot'] .measure")).toMatch(/padding: 0 16px 16px/)
    // The heading the keyboard lands on draws no focus ring in any place.
    expect(rule(".place h1[tabindex='-1']:focus")).toMatch(/outline: none/)
  })

  it('draws a body in the pane as a rectangle on the console, no plate and no disc (#699)', async () => {
    const at = zorbulon('pane')
    expect(at()).toBe('pane')
    const place = document.querySelector('[data-place="pane"]')
    expect(place?.querySelector('[data-wb-family]')?.getAttribute('data-wb-family')).toBe('console')
    // No plate from the shared sheet: the scene page's panel is the surface under the window.
    expect(place?.className).not.toMatch(/plate/)
    const css = await readFile(join(import.meta.dirname, 'focus.module.css'), 'utf8')
    const rule = (selector: string) => {
      const from = css.indexOf(`${selector} {`)
      expect(from, selector).toBeGreaterThanOrEqual(0)
      return css.slice(from, css.indexOf('}', from))
    }
    // No disc, no fade and no background of its own.
    expect(rule(".place[data-place='pane']")).not.toMatch(/border-radius|background/)
    expect(css).not.toContain(".place[data-place='pane']::after")
    // The frame's window variables are cleared, so it draws no plate inside the pane.
    const frame = rule(".place[data-place='pane'] [data-wb-family]")
    expect(frame).toMatch(/--wb-window-bg: transparent;/)
    expect(frame).toMatch(/--wb-window-border: transparent;/)
    expect(frame).toMatch(/--wb-window-shadow: none;/)
    expect(frame).toMatch(/--wb-window-radius: 0;/)
    // As wide as the pane whatever the plugin passed, with the pane's padding, scrolling inside.
    expect(rule(".place[data-place='pane'] [data-wb-family] > section > div")).toMatch(
      /width: auto !important/,
    )
    expect(rule(".place[data-place='pane'] .measure")).toMatch(/width: 100%;/)
    expect(rule(".place[data-place='pane'] .measure")).toMatch(/padding: 0 20px 20px/)
    expect(rule(".place[data-place='pane'] > .box")).toMatch(/overflow: hidden auto/)
    expect(rule(".place[data-place='pane'] > .box::-webkit-scrollbar")).toMatch(/width: 6px/)
  })

  it('pops out of the pane onto the page and back to the console, keeping the body (#699)', () => {
    const at = zorbulon('pane')
    const family = () => document.querySelector('[data-wb-family]')?.getAttribute('data-wb-family')
    const draft = screen.getByLabelText<HTMLInputElement>('Draft')
    fireEvent.change(draft, { target: { value: 'Habit A' } })
    fireEvent.click(screen.getByRole('button', { name: 'Open the full page' }))
    expect(at()).toBe('page')
    // On the page the body is in its own family, and the way back names the console.
    expect(family()).toBe('glass')
    expect(screen.queryByRole('button', { name: 'Back to the ring' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Back to the console' }))
    expect(at()).toBe('pane')
    expect(family()).toBe('console')
    expect(screen.getByLabelText<HTMLInputElement>('Draft')).toBe(draft)
    expect(draft.value).toBe('Habit A')
    // In the app the shell moves the body and says only where to: the page remembers the rest.
    shellSays('page')
    expect(screen.getByRole('button', { name: 'Back to the console' })).toBeTruthy()
    shellSays('pane')
    shellSays('ring')
    shellSays('page')
    expect(screen.getByRole('button', { name: 'Back to the ring' })).toBeTruthy()
    expect(screen.getByLabelText('Draft')).toBe(draft)
    expect(draft.value).toBe('Habit A')
  })

  it('draws the page as the hub screen’s plate with a centred column (#468)', async () => {
    const css = await readFile(join(import.meta.dirname, 'focus.module.css'), 'utf8')
    const at = css.indexOf(".place[data-place='page'] .measure {")
    expect(at).toBeGreaterThanOrEqual(0)
    expect(css.slice(at, css.indexOf('}', at))).toMatch(
      new RegExp(`max-width: ${String(PAGE_COLUMN)}px`),
    )
    expect(css).toMatch(/\.measure:has\(\[data-wb-page='wide'\]\)/)
    const shared = await readFile(join(import.meta.dirname, '..', 'screen.module.css'), 'utf8')
    expect(shared).toMatch(/\.plate \{[^}]*background: var\(--scene-iron\)/)
    expect(shared).toMatch(/\.scroll::-webkit-scrollbar \{/)
    expect(shared).not.toMatch(/scrollbar-(width|color):/)
  })

  it('draws the ring as one opaque sheet, the bar in a gutter, the close control in the box (#471)', async () => {
    // jsdom applies no CSS modules: the rules are read from the source, and the e2e measures them.
    const css = await readFile(join(import.meta.dirname, 'focus.module.css'), 'utf8')
    const rule = (selector: string) => {
      const at = css.indexOf(`${selector} {`)
      expect(at, selector).toBeGreaterThanOrEqual(0)
      return css.slice(at, css.indexOf('}', at))
    }
    const disc = rule(".place[data-place='ring']")
    expect(disc).toMatch(/background: var\(--ring-sheet\)/)
    // The sheet's colour is the glass window's, with no alpha: nothing behind shows through.
    expect(disc).toMatch(/--ring-sheet: rgb\(22 22 26\);/)
    // The bar sits in a gutter beside the box, so the body keeps its whole width.
    expect(rule(".place[data-place='ring'] > .box")).toMatch(/scrollbar-gutter: stable both-edges/)
    // Either of these would make Chromium drop the thin bar's ::-webkit-scrollbar rules.
    expect(css).not.toMatch(/scrollbar-(width|color):/)

    const root = document.createElement('div')
    document.body.append(root)
    render(
      <FocusChrome plugin="zorbulon" root={root} place="ring">
        <WidgetFrame
          family="glass"
          title="Zorbulon"
          subtitle="Example Room"
          width={RING_BODY_WIDTH - 2}
        >
          <p>Habit A</p>
        </WidgetFrame>
      </FocusChrome>,
      { container: root },
    )
    const close = screen.getByRole('button', { name: 'Close Zorbulon' })
    const box = root.querySelector('[data-place="ring"] > div')
    expect(box?.contains(close)).toBe(true)
    // In the header, which stays on top of the scrolling body.
    expect(close.closest('header')?.parentElement?.parentElement?.tagName).toBe('SECTION')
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
