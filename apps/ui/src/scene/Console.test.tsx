// @vitest-environment jsdom
// The console (#697): the scene page's only look (ADR-0039), at the rects the shell sends
// (consoleRects, the shell's rule, on a 1600 by 1000 window), against the stand-in core of
// testing.ts and a fake clock at noon on an invented day.
import { CoreProvider, createQueryClient } from '@silas/sdk/react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { FOCUS_CHANNEL } from '../widget/focus.ts'
import { consoleRects } from './console.ts'
import { GLANCE_CHANGED, SCENE_CHANGED } from './data.ts'
import { Scene, type Rects } from './Scene.tsx'
import { sceneCore, type SceneCoreOptions } from './testing.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const NOW = new Date(2000, 0, 1, 12, 0, 0)
const clock = () => NOW
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000).toISOString()

function rectsFor(open: boolean): Rects {
  return { console: consoleRects(1600, 1000, 3, open), focusOpen: null, hubOpen: false }
}

function renderConsole(opts: SceneCoreOptions & { rects?: Rects | null; reduced?: boolean } = {}) {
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
  const rects = opts.rects === undefined ? rectsFor(true) : opts.rects
  const queryClient = createQueryClient()
  const slotCore = { client: core.client, still: () => Promise.resolve(null) }
  const tree = (r: Rects | null) => (
    <CoreProvider client={core.client} queryClient={queryClient}>
      <Scene rects={r} shell={shell} core={slotCore} clock={clock} />
    </CoreProvider>
  )
  const { rerender } = render(tree(rects))
  /** The page drawn again at new rects, as when the shell opens another body. */
  const redraw = (r: Rects | null) => {
    rerender(tree(r))
  }
  return { ...core, shell, rects, redraw }
}

/** A portal's line view changed: core says so, and the page reads it again. */
const lineChanged = (core: ReturnType<typeof renderConsole>, portal: string) => {
  const event = {
    topic: GLANCE_CHANGED,
    description: 'test',
    payload: z.object({ portal: z.string(), view: z.string() }),
    retain: true,
  }
  act(() => {
    core.mock.emit(event, { portal, view: 'line' })
  })
}
const railRow = (id: string) => {
  const row = document.querySelector<HTMLElement>(`button[data-row="${id}"]`)
  if (row === null) throw new Error(`no row ${id}`)
  return row
}

const strip = () => screen.getByRole('region', { name: 'The console' })
const chip = () => within(strip()).getByRole('status')
const rows = () =>
  within(screen.getByRole('navigation', { name: 'Portals' })).getAllByRole('button')
const nameOf = (row: HTMLElement) => row.querySelector('span')?.textContent
const nth = <T,>(list: readonly T[], i: number): T => {
  const item = list[i]
  if (item === undefined) throw new Error(`no item ${String(i)}`)
  return item
}

describe('the console (#697)', () => {
  it.each([undefined, 'console', 'door', 'classic', 'zorbulon'])(
    'is what the scene page draws when core answers the style %s, with a shell or none (#727)',
    async (style) => {
      for (const rects of [null, rectsFor(true)]) {
        renderConsole({ ...(style === undefined ? {} : { style }), rects })
        // With no shell the page places the console itself, closed until it is opened.
        if (rects === null) {
          fireEvent.click(await screen.findByRole('button', { name: 'Open the console' }))
        }
        await waitFor(() => {
          expect(rows()).toHaveLength(21)
        })
        expect(strip().closest('[data-wb-family]')?.getAttribute('data-wb-family')).toBe('console')
        expect(screen.queryByRole('region', { name: 'The gate' })).toBeNull()
        expect(document.querySelector('[data-portal], [data-shelf], [data-plate], img')).toBeNull()
        cleanup()
      }
    },
  )

  it('draws the strip, the rail and the tiles in the console family, and no door, shelf or orb', async () => {
    const { shell } = renderConsole()
    await waitFor(() => {
      expect(rows()).toHaveLength(21)
    })
    expect(strip().closest('[data-wb-family]')?.getAttribute('data-wb-family')).toBe('console')
    expect(document.querySelectorAll('[data-slot][data-variant="console"]')).toHaveLength(3)
    expect(screen.queryByRole('region', { name: 'The gate' })).toBeNull()
    expect(document.querySelector('[data-shelf], [data-plate], button[aria-pressed]')).toBeNull()
    expect(screen.getByRole('region', { name: 'Overview' }).textContent).toContain('20 portals')
    fireEvent.click(screen.getByRole('button', { name: 'Type in the prompt' }))
    expect(shell.bar).toHaveBeenCalledOnce()
  })

  it('says 1 WAITING, 1 RED with the time since its due time, or ALL CLEAR with the next item', async () => {
    renderConsole({ tones: { 'portal-d': 'warn' } })
    await waitFor(() => {
      expect(chip().textContent).toBe('1 WAITING')
    })
    // Its count, and the Overview's counts, in the number face, in spans of their own (section 3).
    const face = chip().querySelectorAll(':scope > [data-level] > span > span')
    expect([...face].map((n) => n.textContent)).toEqual(['1'])
    const states = screen.getByRole('region', { name: 'Overview' }).querySelector('[data-states]')
    expect(states?.querySelectorAll('span').length).toBeGreaterThan(0)
    cleanup()
    renderConsole({
      failing: ['portal-e'],
      dues: { 'portal-e': { title: 'Check', at: minutes(-1) } },
    })
    await waitFor(() => {
      expect(chip().textContent).toBe('1 RED')
    })
    await waitFor(() => {
      expect(within(strip()).getByRole('button', { name: /^Portal E/ }).textContent).toBe(
        'Portal E · Not responding · T+ 00:01:00',
      )
    })
    cleanup()
    renderConsole({ setup: [], dues: { 'portal-b': { title: 'Zorbulon', at: minutes(60) } } })
    await waitFor(() => {
      expect(strip().textContent).toContain('ALL CLEARNext: Zorbulon by 13:00 · T− 01:00:00')
    })
  })

  it('leads the Overview with today, and a portal never connected holds no chip amber (#1433)', async () => {
    // Portal C needs setup, and two portals have an untimed due item: one done, one open. A
    // third has nothing left, a line with no time and no state word.
    renderConsole({
      dues: {
        'portal-a': { title: 'Everything checked', at: null, state: 'Done' },
        'portal-b': { title: 'Lunch: Example soup', at: null, state: '2 of 6' },
        'portal-d': { title: 'Nothing left today', at: null, state: '' },
      },
    })
    await waitFor(() => {
      expect(chip().textContent).toBe('ALL CLEAR')
    })
    const overview = screen.getByRole('region', { name: 'Overview' })
    // The ticker names the open one with no count.
    await waitFor(() => {
      expect(strip().textContent).toContain('Next: Lunch: Example soup')
    })
    expect(strip().textContent).not.toContain('T−')
    // Today comes first, one line per due view; the setup portal still wants something. The
    // next item is one of Today's lines, so no "Next" says it again (#1496).
    const caps = [...overview.querySelectorAll('[class*="cap"]')].map((n) => n.textContent)
    expect(caps).toEqual(['Today', 'Wants something'])
    expect(overview.textContent.split('Lunch: Example soup')).toHaveLength(2)
    const today = [...overview.querySelectorAll('li')].map((n) => n.textContent)
    expect(today.some((t) => t.includes('Lunch: Example soup'))).toBe(true)
    // A portal's nothing is no item: it never reads as if the whole day were done.
    expect(today.some((t) => t.includes('Nothing left today'))).toBe(false)
    expect(overview.querySelectorAll('li [aria-label="done"]')).toHaveLength(1)
    expect(overview.textContent).toContain('Portal C')
    // A portal needs setup, so the states line shows under Today.
    expect(overview.querySelector('[data-states]')?.textContent).toContain('1 to set up')
    cleanup()
    // All ready: no states line, and on a quiet day no empty "Wants something" or "Next" (#1496).
    renderConsole({ setup: [] })
    await waitFor(() => {
      expect(chip().textContent).toBe('ALL CLEAR')
    })
    const quiet = screen.getByRole('region', { name: 'Overview' })
    expect(quiet.querySelector('[data-states]')).toBeNull()
    expect([...quiet.querySelectorAll('[class*="cap"]')].map((n) => n.textContent)).toEqual([
      'Today',
    ])
    expect(quiet.textContent).not.toMatch(/Nothing\.|Nothing due\./)
  })

  it('names an unread weekly report while all is clear, opens the chat on its press, and never before a red portal (#147)', async () => {
    let unread = true
    const t = renderConsole({
      setup: [],
      brief: () => unread,
      dues: { 'portal-b': { title: 'Zorbulon', at: minutes(60) } },
    })
    const ticker = await within(strip()).findByRole('button', { name: 'Weekly report from Silas' })
    // The chip is as it was: its words and its colour.
    expect(chip().textContent).toBe('ALL CLEAR')
    expect(chip().querySelector('[data-level]')?.getAttribute('data-level')).toBe('clear')
    fireEvent.click(ticker)
    expect(t.shell.bar).toHaveBeenCalledOnce()
    expect(t.shell.focus).not.toHaveBeenCalled()
    // The chat opened marks it read, and core publishes the scene: the next item is back.
    unread = false
    const changed = {
      topic: SCENE_CHANGED,
      description: 'test',
      payload: z.object({}),
      retain: true,
    }
    act(() => {
      t.mock.emit(changed, {})
    })
    await waitFor(() => {
      expect(strip().textContent).toContain('ALL CLEARNext: Zorbulon by 13:00')
    })
    expect(strip().textContent).not.toContain('Weekly report')
    cleanup()
    // A red portal comes first, with the brief still unread.
    renderConsole({ failing: ['portal-e'], brief: () => true })
    await waitFor(() => {
      expect(chip().textContent).toBe('1 RED')
    })
    expect(strip().textContent).not.toContain('Weekly report')
  })

  it('lists the belt first, then by name, and says "Set up" on the row’s tooltip', async () => {
    const names = { 'portal-a': 'Zorbulon', 'portal-t': 'Aardvark Example' }
    renderConsole({ belt: 2, names, views: true })
    await waitFor(() => {
      expect(rows()).toHaveLength(21)
    })
    const list = rows()
    expect(list.slice(0, 4).map(nameOf)).toEqual([
      'Zorbulon',
      'Portal B',
      'Aardvark Example',
      'Portal C',
    ])
    expect(nth(list, 1).textContent).toBe('Portal B')
    expect(nth(list, 1).title).toBe('portal-b reading')
    await waitFor(() => {
      expect(nth(list, 3).title).toBe('Set up')
    })
    expect(nth(list, 3).textContent).toBe('Portal C')
    expect(nameOf(nth(list, 20))).toBe('Overview')
  })

  it('draws a row as its glyph and name alone, its line only on its tooltip (the owner, 2026-11-27)', async () => {
    const sentence = 'Polished 2 of 5 Zorbulons since breakfast, as last seen.'
    const values = {
      'portal-a': sentence,
      'portal-b': '182.4 lb',
      'portal-e': sentence,
      'portal-g': '1 zorbulon',
      'portal-i': '72%',
    }
    const names = { 'portal-a': 'Zorbulon Workshop' }
    const tones = { 'portal-e': 'bad' } as const
    renderConsole({ views: true, values, names, tones, kept: ['portal-a'] })
    await waitFor(() => {
      expect(rows()).toHaveLength(21)
    })
    const row = (name: string) => rows().find((r) => nameOf(r) === name) ?? nth(rows(), 20)
    await waitFor(() => {
      expect(row('Portal B').title).toBe('182.4 lb')
    })
    // No value, figure or dot on any row, whatever its line or tone: its name, and its tooltip.
    for (const [name, title] of [
      ['Portal B', '182.4 lb'],
      ['Portal E', sentence],
      ['Portal G', '1 zorbulon'],
      ['Portal I', '72%'],
    ] as const) {
      expect(row(name).textContent, name).toBe(name)
      expect(row(name).title, name).toBe(title)
      expect(within(row(name)).queryByRole('img'), name).toBeNull()
    }
    // A kept row keeps its mark after its whole name, and nothing else.
    const a = row('Zorbulon Workshop')
    expect(a.textContent).toBe('Zorbulon Workshop')
    expect(
      within(a)
        .getAllByRole('img')
        .map((m) => m.getAttribute('aria-label')),
    ).toEqual(['Kept open'])
    // The sheet (jsdom lays nothing out): every row is one line of one height, the name never cut.
    const css = await readFile(join(import.meta.dirname, 'Console.module.css'), 'utf8')
    const rule = (selector: string) =>
      css
        .split('}')
        .find((block) => block.includes(`\n${selector} {`))
        ?.split('{')[1] ?? ''
    expect(rule('.name')).not.toMatch(/text-overflow|overflow|max-width|width/)
    expect(rule('.row')).not.toMatch(/flex-wrap/)
    expect(rule('.row')).toMatch(/\n\s+height: var\(--row-h\)/)
  })

  it('keeps the console’s rectangle with 20 portals as with 2, opened by the page with no shell', async () => {
    const boxes = async (count: number) => {
      renderConsole({ count, style: 'console', rects: null })
      fireEvent.click(await screen.findByRole('button', { name: 'Open the console' }))
      await waitFor(() => {
        expect(rows()).toHaveLength(count + 1)
      })
      const rail = screen.getByRole('navigation', { name: 'Portals' }).getAttribute('style')
      const panel = document.querySelector('[data-open="true"]')?.getAttribute('style')
      cleanup()
      return { panel, rail }
    }
    const twenty = await boxes(20)
    expect(twenty.panel).toContain('height')
    expect(twenty).toEqual(await boxes(2))
  })

  it('a row asks for its body; closed, the ticker asks the shell to open the console first', async () => {
    const open = renderConsole()
    await waitFor(() => {
      expect(rows()).toHaveLength(21)
    })
    fireEvent.click(nth(rows(), 1))
    await waitFor(() => {
      expect(open.shell.focus).toHaveBeenCalledWith('portal-b')
    })
    expect(open.shell.console).not.toHaveBeenCalled()
    cleanup()
    const closed = renderConsole({ failing: ['portal-e'], rects: rectsFor(false) })
    expect(screen.queryByRole('navigation')).toBeNull()
    await waitFor(() => {
      expect(chip().textContent).toBe('1 RED')
    })
    fireEvent.click(within(strip()).getByRole('button', { name: /^Portal E/ }))
    await waitFor(() => {
      expect(closed.shell.focus).toHaveBeenCalledWith('portal-e')
    })
    expect(closed.shell.console).toHaveBeenCalledWith(true)
    const [asked] = closed.shell.console.mock.invocationCallOrder
    expect(asked).toBeLessThan(nth(closed.shell.focus.mock.invocationCallOrder, 0))
  })

  it('makes the red chip a button that says what is red and why; a row opens it, Escape and a press outside close it', async () => {
    const values = { 'portal-e': '2 checks failing' }
    const open = renderConsole({ views: true, values, tones: { 'portal-e': 'bad' } })
    const button = await within(strip()).findByRole('button', { name: '1 red: show what' })
    expect(button.textContent).toBe('1 RED')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(button)
    // At once, under the chip: the red portal by its name and its own line, in its tone.
    const list = screen.getByRole('dialog', { name: 'What’s red' })
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(button.getAttribute('aria-controls')).toBe(list.id)
    const [row, ...more] = within(list).getAllByRole('button')
    expect(more).toEqual([])
    expect(row?.textContent).toBe('Portal E2 checks failing')
    expect(row?.querySelector('[data-tone="bad"]')?.textContent).toBe('2 checks failing')
    // Escape closes the list alone, back on the chip, and leaves the console open.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(button)
    expect(open.shell.console).not.toHaveBeenCalled()
    // A press outside closes it; a row opens its portal and closes it.
    fireEvent.click(button)
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(button)
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button'))
    await waitFor(() => {
      expect(open.shell.focus).toHaveBeenCalledWith('portal-e')
    })
    expect(screen.queryByRole('dialog')).toBeNull()
    cleanup()
    // Closed, a press opens the console first; the list waits for it.
    const closed = renderConsole({ failing: ['portal-e'], rects: rectsFor(false) })
    fireEvent.click(await within(strip()).findByRole('button', { name: '1 red: show what' }))
    expect(closed.shell.console).toHaveBeenCalledWith(true)
    closed.redraw(rectsFor(true))
    expect(
      within(screen.getByRole('dialog', { name: 'What’s red' })).getByRole('button').textContent,
    ).toBe('Portal ENot responding')
  })

  it('marks a kept portal’s row, whose click asks for nothing (#700)', async () => {
    const open = renderConsole({ kept: ['portal-b'] })
    await waitFor(() => {
      expect(rows()).toHaveLength(21)
    })
    const kept = nth(rows(), 1)
    expect(kept.getAttribute('data-kept')).toBe('true')
    expect(within(kept).getByRole('img', { name: 'Kept open' })).toBeTruthy()
    expect(nth(rows(), 0).querySelector('[data-kept]')).toBeNull()
    expect(nth(rows(), 0).hasAttribute('data-kept')).toBe(false)
    fireEvent.click(kept)
    fireEvent.click(nth(rows(), 2))
    await waitFor(() => {
      expect(open.shell.focus).toHaveBeenCalledWith('portal-c')
    })
    expect(open.shell.focus).not.toHaveBeenCalledWith('portal-b')
  })

  it('says OFFLINE on the chip and every row’s tooltip, and the hub’s control still works', async () => {
    const { mock, shell } = renderConsole()
    await waitFor(() => {
      expect(rows()).toHaveLength(21)
    })
    act(() => {
      mock.disconnect({ stayDown: true })
    })
    await waitFor(() => {
      expect(chip().textContent).toBe('OFFLINE')
    })
    for (const r of rows().slice(0, 20)) expect(r.title).toBe('Offline')
    // The ticker says what is wrong and that nothing is asked of the owner (#835).
    expect(strip().textContent).toContain('Core is not answering. Trying again.')
    fireEvent.click(screen.getByRole('button', { name: 'Open the hub' }))
    expect(shell.enter).toHaveBeenCalledWith('portals', false)
  })

  it('jumps to the rail’s ends on Home and End, and names its icon controls on hover (#835)', async () => {
    renderConsole()
    await waitFor(() => {
      expect(rows()).toHaveLength(21)
    })
    const rail = screen.getByRole('navigation', { name: 'Portals' })
    nth(rows(), 3).focus()
    fireEvent.keyDown(rail, { key: 'End' })
    expect(document.activeElement).toBe(nth(rows(), 20))
    fireEvent.keyDown(rail, { key: 'Home' })
    expect(document.activeElement).toBe(nth(rows(), 0))
    expect(screen.getByRole('button', { name: 'Close the console' }).title).toBe(
      'Close the console',
    )
    expect(screen.getByRole('button', { name: 'Type in the prompt' }).title).toBe(
      "The prompt is below: tell Silas about your day, or type / for a portal's command",
    )
  })

  it('keeps a body that outgrew the pane in the pane: no notice and no way back (#1267)', async () => {
    // A synthetic body wider than the pane, in it (and from a shell that still says "stage").
    for (const focusPlace of ['pane', 'stage']) {
      const { shell } = renderConsole({
        rects: { ...rectsFor(true), focusOpen: 'portal-b', focusPlace },
      })
      await waitFor(() => {
        expect(rows()).toHaveLength(21)
      })
      expect(document.body.textContent).not.toMatch(/grew wider|own window|Open beside/)
      expect(screen.queryByRole('button', { name: /Bring it back|Close it/ })).toBeNull()
      expect(screen.queryByRole('region', { name: 'Overview' })).toBeNull()
      expect(shell.focus).not.toHaveBeenCalled()
      cleanup()
    }
  })

  it('names the prompt control with its keys, and where to change keys another app holds', async () => {
    const bar = () => screen.getByRole('button', { name: 'Type in the prompt' })
    renderConsole({ bar: { keys: 'Super+Shift+Space', state: 'ok' } })
    await waitFor(() => {
      expect(bar().title).toBe(
        "The prompt is below: tell Silas about your day, or type / for a portal's command (Win+Shift+Space)",
      )
    })
    cleanup()
    renderConsole({ bar: { keys: 'Ctrl+Alt+K', state: 'taken' } })
    await waitFor(() => {
      expect(bar().title).toBe(
        "The prompt is below: tell Silas about your day, or type / for a portal's command. Its keys, Ctrl+Alt+K, are held by another " +
          "app: change them on the hub's Settings page.",
      )
    })
  })

  it('gives the ticker its whole line as a tooltip, and the clock a date a narrow strip can drop (#878)', async () => {
    renderConsole({
      failing: ['portal-e'],
      dues: { 'portal-e': { title: 'Check', at: minutes(-1) } },
    })
    // The whole line, the count at its end included: the part a narrow strip cuts first.
    await waitFor(() => {
      expect(within(strip()).getByRole('button', { name: /^Portal E/ }).title).toBe(
        'Portal E · Not responding · T+ 00:01:00',
      )
    })
    // The date is an element of its own (the sheet hides it under 800 px); the time is not in it.
    const date = within(strip()).getByText('SAT 1 JAN')
    expect(date.parentElement?.textContent).toBe('SAT 1 JAN 12:00:00')
  })

  it('sets no dot on a row whose line changed while another portal was open (the owner, 2026-11-27)', async () => {
    const values: Record<string, string> = { 'portal-b': '3 notes' }
    const core = renderConsole({
      views: true,
      values,
      tones: { 'portal-b': 'warn' },
      rects: { ...rectsFor(true), focusOpen: 'portal-a' },
    })
    await waitFor(() => {
      expect(railRow('portal-b').title).toBe('3 notes')
    })
    values['portal-b'] = '4 notes'
    lineChanged(core, 'portal-b')
    await waitFor(() => {
      expect(railRow('portal-b').title).toBe('4 notes')
    })
    expect(railRow('portal-b').textContent).toBe('Portal B')
    expect(within(railRow('portal-b')).queryByRole('img')).toBeNull()
  })

  it('pulses the red dot only with motion, and marks the page still under reduced motion', async () => {
    const pulse = () => chip().querySelector('[data-pulse]')?.getAttribute('data-pulse')
    renderConsole({ failing: ['portal-e'] })
    await waitFor(() => {
      expect(chip().textContent).toBe('1 RED')
    })
    expect(pulse()).toBe('true')
    cleanup()
    renderConsole({ failing: ['portal-e'], reduced: true })
    await waitFor(() => {
      expect(chip().textContent).toBe('1 RED')
    })
    expect(pulse()).toBe('false')
    expect(document.querySelector('[data-motion]')?.getAttribute('data-motion')).toBe('off')
  })
})

describe('a portal and its tab share one row (ADR-0068 decision 7, #1258)', () => {
  // Synthetic: Portal A is the main portal, Portal T sits under it as a tab, as Red Light under the
  // lights. Each is named here, never the real ones.
  const names = { 'portal-a': 'Example Lights', 'portal-t': 'Example Game' }
  const tabOf = { 'portal-t': 'portal-a' }
  const both = [
    { id: 'portal-a', name: 'Example Lights' },
    { id: 'portal-t', name: 'Example Game' },
  ]
  afterEach(() => {
    localStorage.clear()
  })

  /** What the open body's page hears on the focus channel, and a way to speak as it. */
  function bodyPage() {
    const heard: unknown[] = []
    const page = new BroadcastChannel(FOCUS_CHANNEL)
    page.onmessage = (e: MessageEvent) => {
      heard.push(e.data)
    }
    return {
      heard,
      say: (m: unknown) => {
        page.postMessage(m)
      },
      close: () => {
        page.close()
      },
    }
  }

  it('shows one row named after the main portal, red with the tab’s line while the tab is red', async () => {
    const tones: Record<string, 'bad'> = { 'portal-t': 'bad' }
    const values = { 'portal-t': 'Red light · 12 min' }
    const core = renderConsole({ views: true, names, tabOf, tones, values, setup: [] })
    await waitFor(() => {
      expect(rows()).toHaveLength(20)
    })
    expect(document.querySelector('button[data-row="portal-t"]')).toBeNull()
    const row = railRow('portal-a')
    expect(nameOf(row)).toBe('Example Lights')
    expect(row.getAttribute('data-red')).toBe('true')
    expect(row.title).toBe('Red light · 12 min')
    expect(chip().textContent).toBe('1 RED')
    // Its press opens the red tab, whichever tab was opened last.
    fireEvent.click(row)
    await waitFor(() => {
      expect(core.shell.focus).toHaveBeenCalledWith('portal-t')
    })
    // The game lets the bulb go: the row is the lights' own again, and not red.
    delete tones['portal-t']
    lineChanged(core, 'portal-t')
    await waitFor(() => {
      expect(railRow('portal-a').hasAttribute('data-red')).toBe(false)
    })
    expect(railRow('portal-a').title).toBe('portal-a reading')
    expect(chip().textContent).toBe('ALL CLEAR')
  })

  it('tells the open body both tabs, main first, and opens a link to the tab on its tab', async () => {
    const body = bodyPage()
    try {
      const core = renderConsole({
        names,
        tabOf,
        rects: { ...rectsFor(true), focusOpen: 'portal-a' },
      })
      await waitFor(() => {
        expect(body.heard).toContainEqual({ tabsOf: 'portal-a', tabs: both })
      })
      expect(railRow('portal-a').getAttribute('aria-current')).toBe('true')
      // A body that loaded after the scene asks, and hears the same tabs.
      body.say({ askTabs: 'portal-t' })
      await waitFor(() => {
        expect(body.heard).toContainEqual({ tabsOf: 'portal-t', tabs: both })
      })
      // A press on the other tab, or a link in the body: that portal's own body opens.
      body.say({ open: 'portal-t' })
      await waitFor(() => {
        expect(core.shell.focus).toHaveBeenCalledWith('portal-t')
      })
      // Shown, the tab is its main portal's row, and kept as the tab opened last on this screen.
      core.redraw({ ...rectsFor(true), focusOpen: 'portal-t' })
      expect(railRow('portal-a').getAttribute('aria-current')).toBe('true')
      expect(localStorage.getItem('silas.portal-a.tab')).toBe('portal-t')
      core.shell.focus.mockClear()
      core.redraw(rectsFor(true))
      fireEvent.click(railRow('portal-a'))
      await waitFor(() => {
        expect(core.shell.focus).toHaveBeenCalledWith('portal-t')
      })
      // A portal that is not on is never opened from a body.
      core.shell.focus.mockClear()
      body.say({ open: 'zorbulon' })
      await act(() => new Promise((done) => setTimeout(done, 50)))
      expect(core.shell.focus).not.toHaveBeenCalled()
    } finally {
      body.close()
    }
  })

  it('gives the main portal no tabs, and the rail its own row, while the tab is switched off', async () => {
    const body = bodyPage()
    try {
      renderConsole({
        names,
        tabOf,
        count: 19,
        off: [{ id: 'portal-t', name: 'Example Game', glyph: 'generic' }],
        rects: { ...rectsFor(true), focusOpen: 'portal-a' },
      })
      await waitFor(() => {
        expect(body.heard).toContainEqual({ tabsOf: 'portal-a', tabs: [] })
      })
      expect(rows()).toHaveLength(20)
      expect(nameOf(railRow('portal-a'))).toBe('Example Lights')
      expect(body.heard).not.toContainEqual({ tabsOf: 'portal-a', tabs: both })
    } finally {
      body.close()
    }
  })
})
