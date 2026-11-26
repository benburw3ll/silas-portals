// @vitest-environment jsdom
// The console grows round a body and sinks back as one surface (ADR-0069, #1268), its tiles
// anywhere and any width (#1269), and a tile opens its portal (#1072): at the rects the shell
// sends, against the stand-in core of testing.ts. Synthetic portals only.
import { CoreProvider, createQueryClient } from '@silas/sdk/react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FOCUS_CHANNEL } from '../widget/focus.ts'
import { consoleRects } from './console.ts'
import type { ConsoleRects } from './rects.ts'
import { Scene, type Rects } from './Scene.tsx'
import type { Motion } from './spring.ts'
import { sceneCore, type SceneCoreOptions } from './testing.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const NOW = new Date(2000, 0, 1, 12, 0, 0)
const OPEN = consoleRects(1600, 1000, 3, true)
const CLOSED = consoleRects(1600, 1000, 3, false)
/** How far the console grows up and to the right round a body, in this test. */
const LIFT = 300
const WIDEN = 296

/** The open console grown from its bottom-left corner, its tiles in a column beside it. */
const GROWN: ConsoleRects = (() => {
  const up = <T extends { y: number; height: number }>(r: T) => ({
    ...r,
    y: r.y - LIFT,
    height: r.height + LIFT,
  })
  const panel = { ...up(OPEN.panel), width: OPEN.panel.width + WIDEN }
  const right = panel.x + panel.width + 8
  return {
    ...OPEN,
    grown: true,
    panel,
    strip: { ...OPEN.strip, y: panel.y, width: panel.width },
    body: { ...up(OPEN.body), width: panel.width },
    rail: up(OPEN.rail),
    pane: { ...up(OPEN.pane), width: OPEN.pane.width + WIDEN },
    // Anywhere and any width: one wide tile, then two of one column.
    tiles: [
      { x: right, y: panel.y + panel.height - 80, width: 584, height: 80 },
      { x: right, y: panel.y + panel.height - 168, width: 288, height: 80 },
      { x: right + 296, y: panel.y + panel.height - 168, width: 288, height: 80 },
    ],
  }
})()

const SPRING = { ms: 520 }
const moved = (seq: number): Motion => ({ ...SPRING, seq })
const jump = (seq: number): Motion => ({ ...SPRING, ms: 0, seq })

const rectsOf = (console: ConsoleRects, motion: Motion, more: Partial<Rects> = {}): Rects => ({
  console,
  focusOpen: null,
  hubOpen: false,
  motion,
  ...more,
})

function show(first: Rects, opts: SceneCoreOptions & { reduced?: boolean } = {}) {
  vi.stubGlobal('matchMedia', () => ({
    matches: opts.reduced ?? false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
  const core = sceneCore({ slots: 3, ...opts })
  const shell = {
    focus: vi.fn(),
    enter: vi.fn(),
    console: vi.fn(() => Promise.resolve()),
    bar: vi.fn(),
  }
  const queryClient = createQueryClient()
  const scene = (rects: Rects) => (
    <CoreProvider client={core.client} queryClient={queryClient}>
      <Scene
        rects={rects}
        shell={shell}
        core={{ client: core.client, still: () => Promise.resolve(null) }}
        clock={() => NOW}
      />
    </CoreProvider>
  )
  const { rerender } = render(scene(first))
  return {
    shell,
    to: (rects: Rects) => {
      rerender(scene(rects))
    },
  }
}

/** A part of the console inside the panel, which clips it: from under its hairline, below the strip. */
const inside = (r: { x: number; y: number; width: number; height: number }, c: ConsoleRects) => ({
  x: r.x - c.panel.x - 1,
  y: r.y - c.strip.y - 1,
  width: r.width,
  height: r.height,
})

const panel = () => document.querySelector<HTMLElement>('[data-open]')
const rail = () => document.querySelector<HTMLElement>('nav[aria-label="Portals"]')
const pane = () => rail()?.nextElementSibling as HTMLElement | null
const tile = (n: number) => document.querySelector<HTMLElement>(`[data-slot="${String(n)}"]`)
const at = (el: HTMLElement | null) => {
  const s = el?.style
  return s === undefined
    ? null
    : {
        x: Number.parseFloat(s.left),
        y: Number.parseFloat(s.top),
        width: Number.parseFloat(s.width),
        height: Number.parseFloat(s.height),
      }
}

describe('the console grows and sinks as one surface (#1268)', () => {
  it('draws the grown and the shrunk console at the given rects, moving on the spring', async () => {
    const { to } = show(rectsOf(OPEN, jump(1)))
    await waitFor(() => {
      expect(screen.getByRole('navigation', { name: 'Portals' })).toBeTruthy()
    })
    // The first layout is a jump: everything at its place, nothing moving.
    expect(at(panel())).toEqual(OPEN.panel)
    expect(at(rail())).toEqual(inside(OPEN.rail, OPEN))
    expect(at(pane())).toEqual(inside(OPEN.pane, OPEN))
    expect(panel()?.style.transition).toBe('none')

    to(rectsOf(GROWN, moved(2)))
    expect(panel()?.getAttribute('data-grown')).toBe('true')
    expect(at(panel())).toEqual(GROWN.panel)
    expect(at(rail())).toEqual(inside(GROWN.rail, GROWN))
    expect(at(pane())).toEqual(inside(GROWN.pane, GROWN))
    // One surface, starting at once: the panel, the strip, the rail and the pane on the spring,
    // each side by its own travel; the panel's top and height share theirs, so its foot holds.
    for (const el of [panel(), rail(), pane()]) {
      expect(el?.style.transition).toMatch(/^left 520ms linear\([^)]*\), top 520ms linear\(/)
    }
    const sides = (panel()?.style.transition ?? '').split(/, (?=[a-z]+ \d)/)
    expect(sides[1]?.replace(/^top/, '')).toBe(sides[3]?.replace(/^height/, ''))
    expect(panel()?.style.minHeight).toBe(`${String(OPEN.strip.height)}px`)
    // The tiles land beside it at their rects, whatever their width, all leaving with it.
    GROWN.tiles.forEach((r, i) => {
      expect(at(tile(i + 1)), String(i)).toEqual(r)
      expect(tile(i + 1)?.style.transition).toMatch(/^left 520ms linear\([^)]*\), top/)
    })
    // Under the console while they move (ADR-0070): not inside the panel, which would paint
    // them over its rows, and the panel sits above them in the stack.
    expect(panel()?.contains(tile(1) ?? null)).toBe(false)
    const sheet = await readFile(join(import.meta.dirname, 'Console.module.css'), 'utf8')
    expect(/\n\.root \{[^}]*z-index: 1;/.test(sheet)).toBe(true)

    // Shrunk, it is the size it had before.
    to(rectsOf(OPEN, moved(3)))
    expect(panel()?.hasAttribute('data-grown')).toBe(false)
    expect(at(panel())).toEqual(OPEN.panel)
    expect(at(rail())).toEqual(inside(OPEN.rail, OPEN))
    expect(at(pane())).toEqual(inside(OPEN.pane, OPEN))
    OPEN.tiles.forEach((r, i) => {
      expect(at(tile(i + 1))).toEqual(r)
    })
  })

  it('closes into the strip: the rail and pane ride down under it, cut off, and hide once it has closed', async () => {
    const { to } = show(rectsOf(OPEN, jump(1)))
    await waitFor(() => {
      expect(screen.getByRole('navigation', { name: 'Portals' })).toBeTruthy()
    })
    to(rectsOf(CLOSED, moved(2)))
    expect(at(panel())).toEqual(CLOSED.panel)
    // Where they were in the panel, under the strip: past its foot, which cuts them off (the panel
    // clips its parts; the tiles are fixed to the window, outside that clip), and hidden from the
    // keyboard and readers once it has closed.
    expect(at(rail())).toEqual(inside(OPEN.rail, OPEN))
    expect(at(rail())?.y).toBeGreaterThanOrEqual(CLOSED.panel.height - 2)
    const css = await readFile(join(import.meta.dirname, 'Console.module.css'), 'utf8')
    expect(/\n\.root \{[^}]*overflow: hidden;/.test(css)).toBe(true)
    const tiles = await readFile(join(import.meta.dirname, 'slots', 'Slots.module.css'), 'utf8')
    expect(/\n\.place \{\s+position: fixed;/.test(tiles)).toBe(true)
    expect(rail()?.style.visibility).toBe('hidden')
    expect(rail()?.style.transition).toContain('visibility 520ms linear')
    expect(rail()?.getAttribute('aria-hidden')).toBe('true')
    expect(rail()?.hasAttribute('inert')).toBe(true)
    expect(screen.queryByRole('navigation')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Overview' })).toBeNull()
  })

  it('reaches the same places with nothing moving under reduced motion', async () => {
    const { to } = show(rectsOf(OPEN, jump(1)), { reduced: true })
    await waitFor(() => {
      expect(screen.getByRole('navigation', { name: 'Portals' })).toBeTruthy()
    })
    to(rectsOf(GROWN, moved(2)))
    expect(at(panel())).toEqual(GROWN.panel)
    expect(at(rail())).toEqual(inside(GROWN.rail, GROWN))
    expect(at(pane())).toEqual(inside(GROWN.pane, GROWN))
    GROWN.tiles.forEach((r, i) => {
      expect(at(tile(i + 1))).toEqual(r)
    })
    for (const el of [panel(), rail(), pane(), tile(1), tile(2), tile(3)]) {
      expect(el?.style.transition).toBe('none')
    }
    to(rectsOf(OPEN, moved(3)))
    expect(at(panel())).toEqual(OPEN.panel)
    expect(panel()?.style.transition).toBe('none')
    expect(document.querySelector('[data-motion]')?.getAttribute('data-motion')).toBe('off')
  })

  it('never leaves the pane blank under a body: a loading line until it paints, in both sizes', async () => {
    const body = { focusOpen: 'portal-b', focusPlace: 'pane' }
    const { to } = show(rectsOf(OPEN, jump(1), body))
    const loading = await screen.findByRole('region', { name: 'Opening Portal B' })
    expect(within(loading).getByRole('status').textContent).toBe('Opening Portal B…')
    expect(at(loading)).toEqual(inside(OPEN.pane, OPEN))
    expect(screen.queryByRole('region', { name: 'Overview' })).toBeNull()
    // Grown round it, the line is in the grown pane until the body says it has painted.
    to(rectsOf(GROWN, moved(2), { ...body, focusPlace: 'grown' }))
    expect(at(loading)).toEqual(inside(GROWN.pane, GROWN))
    const asked: unknown[] = []
    const page = new BroadcastChannel(FOCUS_CHANNEL)
    page.onmessage = (e: MessageEvent) => {
      asked.push(e.data)
    }
    try {
      page.postMessage({ shown: 'portal-x' })
      page.postMessage({ shown: 'portal-b' })
      await waitFor(() => {
        expect(screen.queryByRole('region', { name: /^Opening/ })).toBeNull()
      })
      // The pane under the painted body draws nothing of its own.
      expect(pane()?.textContent).toBe('')
      // A body opened again starts unpainted, and the scene asks its page.
      to(rectsOf(OPEN, moved(3)))
      expect(screen.getByRole('region', { name: 'Overview' })).toBeTruthy()
      to(rectsOf(OPEN, moved(4), body))
      expect(await screen.findByRole('region', { name: 'Opening Portal B' })).toBeTruthy()
      await waitFor(() => {
        expect(asked).toContainEqual({ asked: 'portal-b' })
      })
    } finally {
      page.close()
    }
  })
})

describe('a tile opens its portal in the console (#1072)', () => {
  const views = {
    views: true,
    slotViews: [{ portal: 'portal-b', view: 'line' }, { portal: 'portal-d', view: 'line' }, null],
    kept: ['portal-d'],
  }

  it('opens the console and that portal’s body on a click, as its row does', async () => {
    const { shell } = show(rectsOf(CLOSED, jump(1)), views)
    const open = await screen.findByRole('button', { name: 'Open Portal B' })
    // The whole tile: the button fills the tile's rectangle, inside it.
    expect(tile(1)?.contains(open)).toBe(true)
    // A kept portal's tile and an empty one open nothing.
    await waitFor(() => {
      expect(tile(2)?.textContent).toContain('Portal D')
    })
    expect(screen.queryByRole('button', { name: 'Open Portal D' })).toBeNull()
    expect(tile(3)?.querySelector('button')).toBeNull()
    fireEvent.click(open)
    await waitFor(() => {
      expect(shell.focus).toHaveBeenCalledWith('portal-b')
    })
    expect(shell.console).toHaveBeenCalledWith(true)
    const [asked] = shell.console.mock.invocationCallOrder
    expect(asked).toBeLessThan(shell.focus.mock.invocationCallOrder[0] ?? 0)
  })

  it('opens it on Enter too, giving the body the keyboard', async () => {
    const { shell } = show(rectsOf(OPEN, jump(1)), views)
    const open = await screen.findByRole('button', { name: 'Open Portal B' })
    open.focus()
    act(() => {
      fireEvent.keyDown(open, { key: 'Enter' })
    })
    fireEvent.click(open)
    await waitFor(() => {
      expect(shell.focus).toHaveBeenCalledWith('portal-b', true)
    })
    // Open already: the console is not asked again.
    expect(shell.console).not.toHaveBeenCalled()
  })
})
