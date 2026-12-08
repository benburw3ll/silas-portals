// @vitest-environment jsdom
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider, createQueryClient } from '@silas/sdk/react'
import { useOpenPortal, useWidgetPage, WidgetFrame } from '@silas/ui'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WIDE, WIDGETS } from '../widgets.gen.ts'
import {
  expands,
  FOCUS_CHANNEL,
  FocusChrome,
  PLACE_EVENT,
  viewOf,
  type FocusPlace,
  type WideSize,
} from './focus.ts'

/** The widest a frame's own width may be under a slot, its plate's padding round it (#472). */
const SLOT_ROOM = 720 - 2 * 16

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

const noMotion = () => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
}

/** The focus view's stylesheet, and one rule's body by its selector as written there. */
async function sheet() {
  const css = await readFile(join(import.meta.dirname, 'focus.module.css'), 'utf8')
  const rule = (selector: string) => {
    const from = css.indexOf(`${selector} {`)
    expect(from, selector).toBeGreaterThanOrEqual(0)
    return css.slice(from, css.indexOf('}', from))
  }
  return { css, rule }
}

describe('the focus view (#392)', () => {
  it('reads the view from the hash: the pane, grown, kept or under a slot (ADR-0069)', () => {
    expect(viewOf('#/zorbulon')).toEqual({
      plugin: 'zorbulon',
      focus: false,
      place: null,
      card: null,
    })
    expect(viewOf('#/zorbulon?view=focus')).toEqual({
      plugin: 'zorbulon',
      focus: true,
      place: 'pane',
      card: null,
    })
    expect(viewOf('#/zorbulon?view=focus&place=pane').place).toBe('pane')
    expect(viewOf('#/zorbulon?view=focus&place=grown').place).toBe('grown')
    expect(viewOf('#/zorbulon?view=focus&place=slot').place).toBe('slot')
    expect(viewOf('#/zorbulon?view=focus&place=kept').place).toBe('kept')
    // The stage, the hub screen's page and the ring are no places: a shell still sending one
    // opens the body in the pane.
    for (const gone of ['stage', 'page', 'ring', 'elsewhere']) {
      expect(viewOf(`#/zorbulon?view=focus&place=${gone}`).place).toBe('pane')
    }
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

  it.each(
    Object.keys(WIDGETS).flatMap((id) => [
      [id, 'pane'] as const,
      [id, 'grown'] as const,
      [id, 'slot'] as const,
    ]),
  )(
    'shows %s expanded in the %s, with a close control, no compact line and no pin',
    async (id, place) => {
      noMotion()
      const load = WIDGETS[id]
      if (load === undefined) throw new Error(id)
      const { default: Widget } = await load()
      const root = document.createElement('div')
      document.body.append(root)
      render(
        <CoreProvider client={client()} queryClient={createQueryClient()}>
          <FocusChrome plugin={id} root={root} place={place} wide={WIDE[id]}>
            <Widget />
          </FocusChrome>
        </CoreProvider>,
        { container: root },
      )
      expect(await screen.findByRole('button', { name: /^Close / })).toBeTruthy()
      expect(root.querySelector('[data-place]')?.getAttribute('data-place')).toBe(place)
      expect(root.querySelector('section h1')?.textContent).toBeTruthy()
      // Every body declares its `sizes.wide` (ADR-0069), which the generated list carries.
      expect(WIDE[id]).toBeDefined()
      // In the console, one Expand control, pressed while grown, where it reads Shrink (ADR-0069);
      // in the pane only when growing changes the console's shape; under a slot there is no
      // console round it to grow.
      const expand = screen.queryAllByRole('button', { name: /^(Expand|Shrink)$/ })
      if (place === 'slot' || (place === 'pane' && !expands(WIDE[id]))) {
        expect(expand).toHaveLength(0)
      } else {
        expect(expand.length).toBeGreaterThan(0)
        for (const b of expand) {
          expect(b.textContent).toBe('⤢')
          expect(b.getAttribute('aria-label')).toBe(place === 'grown' ? 'Shrink' : 'Expand')
          expect(b.getAttribute('aria-pressed')).toBe(String(place === 'grown'))
          expect(b.title).toBe(b.getAttribute('aria-label'))
        }
      }
      expect(screen.queryByRole('button', { name: /full page|^Back/ })).toBeNull()
      // In the console every frame takes the console's family; under a slot its own.
      const families = new Set(
        [...root.querySelectorAll('[data-wb-family]')].map((f) => f.getAttribute('data-wb-family')),
      )
      if (place !== 'slot') expect(families).toEqual(new Set(['console']))
      // The body is whole, under one full header.
      expect(
        root.querySelectorAll('[data-wb-family] > section > div > header > div > h1'),
      ).toHaveLength(1)
      expect(screen.queryByTitle(/^(Pinned|Unlocked) - /)).toBeNull()
      // The keyboard lands on the body's heading.
      expect(document.activeElement?.tagName).toBe('H1')
      // Under a slot each content width, with the plate's padding round it, fits the cap.
      if (place === 'slot') {
        const widths = [...root.querySelectorAll<HTMLElement>('section > div[style]')].map((d) =>
          Number.parseFloat(d.style.width),
        )
        for (const w of widths) expect(w).toBeLessThanOrEqual(SLOT_ROOM)
      }
    },
  )

  /** A synthetic portal that asks for more than the pane grown, as most do. */
  const BIGGER: WideSize = { width: 1000, height: 800 }
  /** `wide` null: a portal with no sizes. */
  const zorbulon = (place: FocusPlace, width = 300, wide: WideSize | null = BIGGER) => {
    const root = document.createElement('div')
    document.body.append(root)
    function Body() {
      // A body lays out wide while the console is grown round it (useWidgetPage, ADR-0069).
      const { page } = useWidgetPage()
      return (
        <WidgetFrame family="glass" title="Zorbulon" width={width}>
          <input aria-label="Draft" defaultValue="kept" />
          <p data-testid="layout">{page ? 'wide' : 'compact'}</p>
        </WidgetFrame>
      )
    }
    render(
      <FocusChrome plugin="zorbulon" root={root} place={place} wide={wide ?? undefined}>
        <Body />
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
  const layout = () => screen.getByTestId('layout').textContent

  it('moves to the place the shell says, keeping the body, and lays out wide while grown', () => {
    const at = zorbulon('pane')
    const draft = screen.getByLabelText<HTMLInputElement>('Draft')
    expect(layout()).toBe('compact')
    shellSays('grown')
    expect(at()).toBe('grown')
    expect(layout()).toBe('wide')
    // The stage, the page and the ring are no places: a shell that still says one moves nothing.
    for (const gone of ['stage', 'page', 'ring', 'zorbulon']) {
      shellSays(gone)
      expect(at()).toBe('grown')
    }
    shellSays('pane')
    expect(at()).toBe('pane')
    expect(layout()).toBe('compact')
    expect(screen.getByLabelText('Draft')).toBe(draft)
  })

  it('expands and shrinks with the same pressed control, keeping the body (ADR-0069)', () => {
    // Outside the app there is no shell: the page moves itself, as the shell moves the window.
    const at = zorbulon('pane')
    const draft = screen.getByLabelText<HTMLInputElement>('Draft')
    fireEvent.change(draft, { target: { value: 'Habit A' } })
    const expand = screen.getByRole('button', { name: 'Expand' })
    expect(expand.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(expand)
    expect(at()).toBe('grown')
    expect(layout()).toBe('wide')
    // The close control stays; the control now reads Shrink, pressed, in the console's family.
    expect(screen.getByRole('button', { name: 'Close Zorbulon' })).toBeTruthy()
    const shrink = screen.getByRole('button', { name: 'Shrink' })
    expect(shrink.getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('button', { name: 'Expand' })).toBeNull()
    expect(document.querySelector('[data-wb-family]')?.getAttribute('data-wb-family')).toBe(
      'console',
    )
    fireEvent.click(shrink)
    expect(at()).toBe('pane')
    expect(screen.getByLabelText<HTMLInputElement>('Draft')).toBe(draft)
    expect(draft.value).toBe('Habit A')
  })

  it('offers Expand only when the portal asks for more than the pane, and a grown body keeps Shrink', () => {
    // The pane's own 656 by 632 (SIZES_WIDE.least): wider or taller grows the console.
    expect(expands({ width: 656, height: 632 })).toBe(false)
    expect(expands({ width: 657, height: 632 })).toBe(true)
    expect(expands({ width: 656, height: 633 })).toBe(true)
    expect(expands(undefined)).toBe(false)
    for (const wide of [{ width: 656, height: 632 }, null]) {
      // In the pane: growing would change nothing, so the frame draws no control for it.
      const at = zorbulon('pane', 300, wide)
      expect(screen.queryByRole('button', { name: /^(Expand|Shrink)$/ })).toBeNull()
      expect(screen.getByRole('button', { name: 'Close Zorbulon' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Keep open' })).toBeTruthy()
      // A body the shell grew all the same (a home whose sizes changed) keeps its way back.
      shellSays('grown')
      expect(at()).toBe('grown')
      const shrink = screen.getByRole('button', { name: 'Shrink' })
      expect(shrink.getAttribute('aria-pressed')).toBe('true')
      fireEvent.click(shrink)
      expect(at()).toBe('pane')
      expect(screen.queryByRole('button', { name: /^(Expand|Shrink)$/ })).toBeNull()
      cleanup()
    }
    // Larger: the control is there in the pane.
    zorbulon('pane', 300, { width: 656, height: 760 })
    expect(screen.getByRole('button', { name: 'Expand' }).getAttribute('aria-pressed')).toBe(
      'false',
    )
  })

  it('opens under a slot as an opaque plate with no Expand (#472)', async () => {
    const at = zorbulon('slot')
    const place = document.querySelector('[data-place="slot"]')
    // The plate's class from the shared sheet (jsdom keeps CSS module names as given).
    expect(place?.className).toMatch(/plate/)
    expect(screen.queryByRole('button', { name: /^(Expand|Shrink)$/ })).toBeNull()
    shellSays('slot')
    expect(at()).toBe('slot')
    const { rule } = await sheet()
    // It scrolls inside the cap, and the page fits the window to the body's own width.
    expect(rule(".place[data-place='slot'] > .box")).toMatch(/overflow: hidden auto/)
    expect(rule(".place[data-place='slot'] .measure")).toMatch(/width: max-content/)
    expect(rule(".place[data-place='slot'] .measure")).toMatch(/padding: 0 16px 16px/)
    // The heading the keyboard lands on draws no focus ring in any place.
    expect(rule(".place h1[tabindex='-1']:focus")).toMatch(/outline: none/)
  })

  it('draws a body in the pane and grown as a rectangle on the console, no plate and no disc (#699)', async () => {
    for (const place of ['pane', 'grown'] as const) {
      zorbulon(place)
      const at = document.querySelector(`[data-place="${place}"]`)
      expect(at?.querySelector('[data-wb-family]')?.getAttribute('data-wb-family')).toBe('console')
      // No plate from the shared sheet: the scene page's panel is the surface under the window.
      expect(at?.className).not.toMatch(/plate/)
      cleanup()
    }
    const { css, rule } = await sheet()
    const both = ".place:is([data-place='pane'], [data-place='grown'])"
    // No disc, no fade and no background of its own.
    expect(rule(both)).not.toMatch(/border-radius|background/)
    expect(css).not.toMatch(/::after|data-place='(stage|page|ring)'/)
    // The frame's window variables are cleared, so it draws no plate inside the pane.
    const frame = rule(`${both} [data-wb-family]`)
    expect(frame).toMatch(/--wb-window-bg: transparent;/)
    expect(frame).toMatch(/--wb-window-border: transparent;/)
    expect(frame).toMatch(/--wb-window-shadow: none;/)
    expect(frame).toMatch(/--wb-window-radius: 0;/)
    // As wide as the pane whatever the plugin passed, with the pane's padding, scrolling inside.
    expect(css).toMatch(
      /\.place:is\(\[data-place='pane'\], \[data-place='grown'\], \[data-place='kept'\]\)\s+\[data-wb-family\]\s+> section\s+> div \{\s+width: auto !important;/,
    )
    expect(rule(`${both} .measure`)).toMatch(/width: 100%;/)
    expect(rule(`${both} .measure`)).toMatch(/padding: 0 20px 20px/)
    // Either of these would make Chromium drop the thin bars' ::-webkit-scrollbar rules.
    expect(css).not.toMatch(/scrollbar-(width|color):/)
  })

  it('keeps a body wider than the pane in the pane, scrolling sideways inside it (#1267)', async () => {
    // A synthetic body 1400 px wide, as wide as nothing the pane can hold.
    const at = zorbulon('pane', 1400)
    const frame = document.querySelector<HTMLElement>('[data-wb-family] > section > div')
    expect(frame?.style.width).toBe('1400px')
    // It stays in the pane's wrapper: nothing here moves it, and the page says no notice.
    expect(at()).toBe('pane')
    const wrapper = document.querySelector('[data-place="pane"]')
    expect(wrapper?.contains(frame ?? null)).toBe(true)
    expect(document.body.textContent).not.toMatch(/grew wider|own window|Bring it back/)
    // The wrapper is the window's width and the box scrolls both ways; the measure is the content's
    // narrowest when that is wider, which the page reports to the shell.
    const { css, rule } = await sheet()
    const both = ".place:is([data-place='pane'], [data-place='grown'])"
    expect(rule(both)).toMatch(/position: fixed;\s+inset: 0;/)
    expect(rule(`${both} > .box`)).toMatch(/overflow: auto;/)
    expect(rule(`${both} .measure`)).toMatch(/min-width: min-content;/)
    const bars =
      /\.place:is\(\[data-place='pane'\], \[data-place='grown'\], \[data-place='kept'\]\)\s+> \.box::-webkit-scrollbar \{([^}]*)\}/.exec(
        css,
      )?.[1] ?? ''
    expect(bars).toMatch(/width: 6px;/)
    expect(bars).toMatch(/height: 6px;/)
  })

  it('fills a kept window’s width, at the body’s own height (ADR-0069)', async () => {
    const { rule } = await sheet()
    const measure = rule(".place[data-place='kept'] .measure")
    expect(measure).toMatch(/width: 100%;/)
    expect(measure).not.toMatch(/max-content|max-width/)
    expect(rule(".place[data-place='kept'] > .box")).toMatch(/overflow: auto;/)
  })

  it('tells the scene once its body has painted, and again when the scene asks (ADR-0069)', async () => {
    const heard: unknown[] = []
    const scene = new BroadcastChannel(FOCUS_CHANNEL)
    scene.onmessage = (e: MessageEvent) => {
      heard.push(e.data)
    }
    try {
      zorbulon('pane')
      await waitFor(() => {
        expect(heard).toContainEqual({ shown: 'zorbulon' })
      })
      heard.length = 0
      scene.postMessage({ asked: 'quaxle' })
      scene.postMessage({ asked: 'zorbulon' })
      await waitFor(() => {
        expect(heard).toEqual([{ shown: 'zorbulon' }])
      })
    } finally {
      scene.close()
    }
  })

  it('closes on Escape and on the close control, through the scene’s channel', () => {
    const posted = vi.spyOn(BroadcastChannel.prototype, 'postMessage')
    // Outside the app the view's own window closes too.
    const closed = vi.spyOn(window, 'close').mockImplementation(() => undefined)
    const root = document.createElement('div')
    document.body.append(root)
    render(
      <FocusChrome plugin="zorbulon" root={root} place="slot">
        <WidgetFrame
          family="glass"
          title="Zorbulon"
          subtitle="Echoes through core"
          compact={{ value: '42' }}
        >
          <input aria-label="Draft" />
        </WidgetFrame>
      </FocusChrome>,
      { container: root },
    )
    // The full header with its title and status text, not the fold's line (#793).
    const titles = root.querySelector('[data-wb-family] > section > div > header > div')
    expect(titles?.textContent).toBe('ZorbulonEchoes through core')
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

describe('a portal’s tabs over its body (ADR-0068 decision 7, #1258)', () => {
  // Synthetic: Zorbulon is the main portal and Quaxle its tab, as the lights and Red Light.
  const both = [
    { id: 'zorbulon', name: 'Zorbulon' },
    { id: 'quaxle', name: 'Quaxle' },
  ]

  /** The scene's side of the channel: it answers a body's ask with `tabs`, and keeps what it hears. */
  function scene(tabs: { id: string; name: string }[]) {
    const heard: unknown[] = []
    const channel = new BroadcastChannel(FOCUS_CHANNEL)
    channel.onmessage = (e: MessageEvent) => {
      heard.push(e.data)
      const asked = (e.data as { askTabs?: unknown }).askTabs
      if (typeof asked === 'string') channel.postMessage({ tabsOf: asked, tabs })
    }
    return {
      heard,
      close: () => {
        channel.close()
      },
    }
  }

  function body(plugin: string, place: FocusPlace = 'pane') {
    const root = document.createElement('div')
    document.body.append(root)
    function Body() {
      const open = useOpenPortal()
      return (
        <WidgetFrame family="glass" title={plugin}>
          <input aria-label="Draft" />
          <button type="button" onClick={() => open?.('quaxle')}>
            Open Quaxle
          </button>
        </WidgetFrame>
      )
    }
    render(
      <FocusChrome plugin={plugin} root={root} place={place}>
        <Body />
      </FocusChrome>,
      { container: root },
    )
  }

  it('shows a tab per portal over the body, its own chosen, and a press on another asks the scene to open it', async () => {
    const at = scene(both)
    try {
      body('zorbulon')
      const draft = screen.getByLabelText('Draft')
      const list = await screen.findByRole('tablist', { name: 'Zorbulon' })
      const tabs = within(list).getAllByRole('tab')
      expect(tabs.map((t) => [t.textContent, t.getAttribute('aria-selected')])).toEqual([
        ['Zorbulon', 'true'],
        ['Quaxle', 'false'],
      ])
      // The body is the chosen tab's panel, the same element it was before the strip came.
      const panel = screen.getByRole('tabpanel', { name: 'Zorbulon' })
      expect(panel.contains(draft)).toBe(true)
      expect(screen.getByLabelText('Draft')).toBe(draft)
      expect(list.closest('[data-wb-family]')?.getAttribute('data-wb-family')).toBe('console')
      // Its own tab asks nothing; the other asks the scene for that portal's body.
      fireEvent.click(within(list).getByRole('tab', { name: 'Zorbulon' }))
      fireEvent.click(within(list).getByRole('tab', { name: 'Quaxle' }))
      await waitFor(() => {
        expect(at.heard).toContainEqual({ open: 'quaxle' })
      })
      expect(at.heard).not.toContainEqual({ open: 'zorbulon' })
    } finally {
      at.close()
    }
  })

  it('lets a body open another portal itself, as a chip in the lights’ body opens the game', async () => {
    const at = scene([])
    try {
      body('zorbulon')
      fireEvent.click(screen.getByRole('button', { name: 'Open Quaxle' }))
      await waitFor(() => {
        expect(at.heard).toContainEqual({ open: 'quaxle' })
      })
    } finally {
      at.close()
    }
  })

  it('draws no strip for a portal alone (its tab switched off), and none outside the console', async () => {
    const lone = scene([{ id: 'zorbulon', name: 'Zorbulon' }])
    try {
      body('zorbulon')
      await waitFor(() => {
        expect(lone.heard).toContainEqual({ askTabs: 'zorbulon' })
      })
      await act(() => new Promise((done) => setTimeout(done, 50)))
      expect(screen.queryByRole('tablist')).toBeNull()
      expect(screen.queryByRole('tabpanel')).toBeNull()
    } finally {
      lone.close()
    }
    cleanup()
    const kept = scene(both)
    try {
      body('zorbulon', 'kept')
      await act(() => new Promise((done) => setTimeout(done, 50)))
      expect(kept.heard).not.toContainEqual({ askTabs: 'zorbulon' })
      expect(screen.queryByRole('tablist')).toBeNull()
    } finally {
      kept.close()
    }
  })
})
