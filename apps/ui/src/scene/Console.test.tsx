// @vitest-environment jsdom
// The console (#697): the scene page's only look (ADR-0039), at the rects the shell sends
// (consoleRects, the shell's rule, on a 1600 by 1000 window), against the stand-in core of
// testing.ts and a fake clock at noon on an invented day.
import { bodyViewKey } from '@silas/sdk'
import { CoreProvider, createQueryClient } from '@silas/sdk/react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { consoleRects } from './console.ts'
import { GLANCE_CHANGED } from './data.ts'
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
const CHANGED = 'Changed since you opened it'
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
    renderConsole()
    await waitFor(() => {
      expect(chip().textContent).toBe('1 WAITING')
    })
    // Its count, and the Overview's counts, in the number face, in spans of their own (section 3).
    const face = chip().querySelectorAll(':scope > [data-level] > span > span')
    expect([...face].map((n) => n.textContent)).toEqual(['1'])
    const states = screen.getByRole('region', { name: 'Overview' }).querySelector('h3')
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

  it('lists the belt first, then by name, and says "Set up" in place of a value', async () => {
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
    expect(nth(list, 1).textContent).toBe('Portal Bportal-b reading')
    await waitFor(() => {
      expect(nth(list, 3).textContent).toBe('Portal CSet up')
    })
    expect(nameOf(nth(list, 20))).toBe('Overview')
  })

  it('keeps every row to one line: a short value at its end, a longer one only on the row’s tooltip, numbers in the number face, and never cuts a name (#749)', async () => {
    const sentence = 'Polished 2 of 5 Zorbulons since breakfast, as last seen.'
    const short = '2 Zorbulons up.'
    const values = {
      'portal-a': sentence,
      'portal-b': '182.4 lb',
      'portal-d': short,
      'portal-e': sentence,
      'portal-f': 'No data yet',
      'portal-g': '1 zorbulon',
      'portal-h': '4 of 11 lit',
      'portal-i': '72%',
      'portal-j': '−0.6',
    }
    const names = { 'portal-a': 'Zorbulon Workshop' }
    const tones = { 'portal-e': 'bad' } as const
    renderConsole({ views: true, values, names, tones, kept: ['portal-a'] })
    await waitFor(() => {
      expect(rows()).toHaveLength(21)
    })
    const valueOf = (row: HTMLElement) => row.querySelector('[data-text]')
    const row = (name: string) => rows().find((r) => nameOf(r) === name) ?? nth(rows(), 20)
    await waitFor(() => {
      expect(valueOf(row('Portal B'))).not.toBeNull()
      expect(valueOf(row('Portal D'))).not.toBeNull()
      expect(valueOf(row('Portal J'))).not.toBeNull()
    })
    const [a, d, e, f] = [
      row('Zorbulon Workshop'),
      row('Portal D'),
      row('Portal E'),
      row('Portal F'),
    ]
    // A sentence is never drawn on its row: the whole of it is the row's tooltip.
    expect(a.textContent).toBe('Zorbulon Workshop')
    expect(a.title).toBe(sentence)
    // One rule for every row (2026-11-26): words in the UI face, each number in the number face,
    // a short line without its full stop, a count with its noun and a unit word alike.
    const numbers = (r: HTMLElement) =>
      [...(valueOf(r)?.querySelectorAll('span') ?? [])].map((s) => s.textContent)
    expect(d.title).toBe(short)
    expect(valueOf(d)?.textContent).toBe('2 Zorbulons up')
    for (const [name, text, nums] of [
      ['Portal D', '2 Zorbulons up', ['2']],
      ['Portal B', '182.4 lb', ['182.4']],
      ['Portal G', '1 zorbulon', ['1']],
      ['Portal H', '4 of 11 lit', ['4', '11']],
    ] as const) {
      expect(valueOf(row(name))?.getAttribute('data-text'), name).toBe('words')
      expect(valueOf(row(name))?.textContent, name).toBe(text)
      expect(numbers(row(name)), name).toEqual(nums)
    }
    // Only a bare figure, a number with at most a sign and a unit sign, is whole in the number face.
    for (const [name, text] of [
      ['Portal I', '72%'],
      ['Portal J', '−0.6'],
    ] as const) {
      expect(valueOf(row(name))?.getAttribute('data-text'), name).toBe('figure')
      expect(numbers(row(name)), name).toEqual([text])
    }
    // A sentence from a portal that wants the owner leaves a dot in its tone, named by it.
    const flag = within(e).getByRole('img', { name: sentence })
    expect(flag.getAttribute('data-tone')).toBe('bad')
    expect(flag.textContent).toBe('')
    // A portal with nothing yet is its name alone.
    expect(f.textContent).toBe('Portal F')
    expect(within(f).queryByRole('img')).toBeNull()
    // The name is whole, with the kept mark after it.
    expect(nameOf(a)).toBe('Zorbulon Workshop')
    expect(a.querySelector('span + [role="img"]')).not.toBeNull()
    // The sheet (jsdom lays nothing out): every row is one line of one height, the name is
    // never cut, and the value takes the room left at the right.
    const css = await readFile(join(import.meta.dirname, 'Console.module.css'), 'utf8')
    const rule = (selector: string) =>
      css
        .split('}')
        .find((block) => block.includes(`\n${selector} {`))
        ?.split('{')[1] ?? ''
    expect(rule('.name')).not.toMatch(/text-overflow|overflow|max-width|width/)
    expect(rule('.row')).not.toMatch(/flex-wrap/)
    expect(rule('.row')).toMatch(/\n\s+height: var\(--row-h\)/)
    expect(rule('.value')).toMatch(/text-align: right/)
    expect(rule('.value')).not.toMatch(/max-width/)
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

  it('draws a rail key on the row of the portal that declares one; a press keeps its view, then opens the body (#1249)', async () => {
    const open = renderConsole({ railKeys: { 'portal-b': { label: 'Board', view: 'board' } } })
    const rail = await screen.findByRole('navigation', { name: 'Portals' })
    const key = await within(rail).findByRole('button', { name: 'Board' })
    // Beside portal B's row, not inside it, and reachable by Tab; no other row has a key.
    const row = rail.querySelector<HTMLElement>('button[data-row="portal-b"]')
    expect(key.parentElement?.contains(row)).toBe(true)
    expect(row?.contains(key)).toBe(false)
    expect(key.tabIndex).toBe(0)
    expect(rail.querySelectorAll('[data-key-for]')).toHaveLength(1)
    const set = vi.spyOn(Storage.prototype, 'setItem')
    fireEvent.click(key)
    expect(localStorage.getItem(bodyViewKey('portal-b'))).toBe('board')
    // Asked once, so the row's own click did not run too, and after the view was kept.
    expect(open.shell.focus).toHaveBeenCalledExactlyOnceWith('portal-b')
    expect(nth(set.mock.invocationCallOrder, 0)).toBeLessThan(
      nth(open.shell.focus.mock.invocationCallOrder, 0),
    )
    set.mockRestore()
    localStorage.clear()
    // From the key, Up moves to the row above its own.
    key.focus()
    fireEvent.keyDown(rail, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(rail.querySelector('button[data-row="portal-a"]'))
  })

  it('says OFFLINE on the chip and every row, and the hub’s control still works', async () => {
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
    for (const r of rows().slice(0, 20)) expect(r.textContent).toMatch(/Offline$/)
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

  it('keeps a dot on a row whose line changed while another portal was open, in its tone, until its portal is opened (#1300)', async () => {
    const values: Record<string, string> = { 'portal-b': '3 notes', 'portal-d': '2 Zorbulons' }
    const tones: Record<string, 'good' | 'warn' | 'bad'> = {}
    const core = renderConsole({
      views: true,
      values,
      tones,
      rects: { ...rectsFor(true), focusOpen: 'portal-a' },
    })
    await waitFor(() => {
      expect(railRow('portal-b').title).toBe('3 notes')
    })
    // A load sets none.
    expect(screen.queryAllByRole('img', { name: CHANGED })).toHaveLength(0)
    values['portal-b'] = '4 notes'
    tones['portal-b'] = 'warn'
    lineChanged(core, 'portal-b')
    await waitFor(() => {
      expect(railRow('portal-b').title).toBe('4 notes')
    })
    const dot = within(railRow('portal-b')).getByRole('img', { name: CHANGED })
    expect(dot.getAttribute('data-tone')).toBe('warn')
    // After its value, at the row's end; the row's tooltip keeps the whole line.
    expect(dot.previousElementSibling?.getAttribute('data-text')).toBe('words')
    expect(dot.nextElementSibling).toBeNull()
    expect(screen.getAllByRole('img', { name: CHANGED })).toHaveLength(1)
    // A row in no tone takes the accent: no tone named.
    values['portal-d'] = '3 Zorbulons'
    lineChanged(core, 'portal-d')
    await waitFor(() => {
      expect(within(railRow('portal-d')).getByRole('img', { name: CHANGED })).toBeTruthy()
    })
    expect(
      within(railRow('portal-d')).getByRole('img', { name: CHANGED }).hasAttribute('data-tone'),
    ).toBe(false)
    // Opening B clears its dot and leaves D's; back on the Overview, B's stays clear.
    core.redraw({ ...rectsFor(true), focusOpen: 'portal-b' })
    expect(within(railRow('portal-b')).queryByRole('img', { name: CHANGED })).toBeNull()
    expect(within(railRow('portal-d')).getByRole('img', { name: CHANGED })).toBeTruthy()
    core.redraw(rectsFor(true))
    expect(within(railRow('portal-b')).queryByRole('img', { name: CHANGED })).toBeNull()
  })

  it('never dots the open row or a value that only ticks, and never shows the dot and the flag together (#1300)', async () => {
    const sentence = 'Polished 2 of 5 Zorbulons since breakfast, as last seen.'
    const values: Record<string, string> = {
      'portal-b': '3 notes',
      'portal-d': 'Fed 4 days ago',
      'portal-e': sentence,
    }
    const core = renderConsole({
      views: true,
      values,
      tones: { 'portal-e': 'bad' },
      rects: { ...rectsFor(true), focusOpen: 'portal-b' },
    })
    await waitFor(() => {
      expect(within(railRow('portal-e')).getByRole('img', { name: sentence })).toBeTruthy()
    })
    values['portal-b'] = '4 notes'
    values['portal-d'] = 'Fed 5 days ago'
    lineChanged(core, 'portal-b')
    lineChanged(core, 'portal-d')
    await waitFor(() => {
      expect(railRow('portal-b').title).toBe('4 notes')
      expect(railRow('portal-d').title).toBe('Fed 5 days ago')
    })
    expect(screen.queryAllByRole('img', { name: CHANGED })).toHaveLength(0)
    // Another sentence, still bad: the changed dot in the flag's place, in its tone, and one dot.
    const other = 'Polished 3 of 5 Zorbulons since breakfast, as last seen.'
    values['portal-e'] = other
    lineChanged(core, 'portal-e')
    await waitFor(() => {
      expect(railRow('portal-e').title).toBe(other)
    })
    const marks = within(railRow('portal-e')).getAllByRole('img')
    expect(marks.map((m) => m.getAttribute('aria-label'))).toEqual([CHANGED])
    expect(marks[0]?.getAttribute('data-tone')).toBe('bad')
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
