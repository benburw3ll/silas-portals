// @vitest-environment jsdom
// A tile's cue (cue.ts): its border lights once when what it shows changes, never on a first
// paint, never for what changes by the clock alone, at most once every 20 s, and still under
// reduced motion; a tile in trouble then glows until its portal is opened (#1299). The hook on a
// bare element first, then once through the rail with a core.
import { CoreClient } from '@silas/sdk/client'
import { MockCore } from '@silas/sdk/testing'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { shownOf } from '../changed.ts'
import { CUE_MS, CUE_QUIET_MS, cueToneOf, useCue } from './cue.ts'
import { SlotRail } from './SlotRail.tsx'
import { GLANCE_CHANGED, type SlotData } from './useSlotViews.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

type ViewData = Extract<SlotData, { kind: 'view' }>

const view = (shape: 'line' | 'due' | 'card' | 'graph', payload: unknown, at = 0): ViewData => ({
  kind: 'view',
  name: 'Example Portal',
  shape,
  state: 'ready',
  payload,
  updatedAt: new Date(at),
  src: null,
  empty: null,
})
const line = (value: string, tone = 'neutral', state = '') => view('line', { value, state, tone })
const due = (title: string, state: string, at: number) =>
  view('due', { title, at: '2000-01-01T18:30:00.000Z', state }, at)

function Tile({
  data,
  at = '0 0 288 80',
  reduced = false,
  open = false,
}: {
  data: SlotData | null
  at?: string
  reduced?: boolean
  open?: boolean
}) {
  const el = useRef<HTMLDivElement>(null)
  useCue(el, data, at, reduced, open)
  return <div ref={el} data-testid="tile" />
}

/** The tile, drawn at each step after `wait` ms, and its cue after each. */
function steps(first: SlotData | null, opts: { reduced?: boolean } = {}) {
  vi.useFakeTimers()
  const { rerender, unmount } = render(<Tile data={first} {...opts} />)
  const tile = screen.getByTestId('tile')
  return {
    tile,
    unmount,
    next(data: SlotData | null, wait = 0, at?: string) {
      act(() => {
        vi.advanceTimersByTime(wait)
      })
      rerender(<Tile data={data} {...opts} {...(at === undefined ? {} : { at })} />)
      return tile.dataset.cue
    },
    after(ms: number) {
      act(() => {
        vi.advanceTimersByTime(ms)
      })
      return tile.dataset.cue
    },
    /** Drawn again after `wait` ms, its portal open or not (#1299). */
    draw(
      data: SlotData | null,
      { wait = 0, open = false }: { wait?: number; open?: boolean } = {},
    ) {
      act(() => {
        vi.advanceTimersByTime(wait)
      })
      rerender(<Tile data={data} open={open} {...opts} />)
      return tile.dataset.cue
    },
  }
}

describe('a tile’s cue', () => {
  it('lights once when what the tile shows changes, in the accent, and then clears', () => {
    const t = steps(line('3 notes'))
    expect(t.tile.dataset.cue).toBeUndefined()
    expect(t.next(line('4 notes'), CUE_QUIET_MS)).toBe('sweep')
    // A ready line in no tone of its own: the accent, no tone named.
    expect(t.tile.dataset.cueTone).toBeUndefined()
    expect(t.after(CUE_MS - 1)).toBe('sweep')
    expect(t.after(1)).toBeUndefined()
    // Drawn again with the same view: nothing.
    expect(t.next(line('4 notes'), CUE_QUIET_MS)).toBeUndefined()
  })

  it('takes the tile’s tone when it is good, warn or bad', () => {
    const t = steps(line('3 notes'))
    expect(t.next(line('Not responding', 'bad'), CUE_QUIET_MS)).toBe('sweep')
    expect(t.tile.dataset.cueTone).toBe('bad')
    expect(cueToneOf({ ...line('x'), state: 'needsSetup' })).toBe('warn')
    expect(cueToneOf(line('x', 'info'))).toBeNull()
  })

  it('never lights on a first paint: not while loading, not when the view first comes', () => {
    const t = steps({ kind: 'loading', name: 'Example Portal' })
    expect(t.next(line('3 notes'), CUE_QUIET_MS)).toBeUndefined()
    expect(t.next(line('3 notes'), CUE_QUIET_MS)).toBeUndefined()
  })

  it('lights at most once every 20 s, its first paint counting as one', () => {
    const t = steps(line('1'))
    expect(t.next(line('2'), 5_000)).toBeUndefined()
    expect(t.next(line('3'), CUE_QUIET_MS - 5_000)).toBe('sweep')
    expect(t.next(line('4'), CUE_MS)).toBeUndefined()
    expect(t.next(line('5'), CUE_QUIET_MS - CUE_MS - 1)).toBeUndefined()
    expect(t.next(line('6'), 1)).toBe('sweep')
  })

  it('does not light for what the clock changes by itself: a due’s countdown, a day’s words', () => {
    const t = steps(due('Polish the Zorbulon', 'in 6 days', 0))
    // A new read a day later: the same item, its state word counted down, its read time newer.
    const day = 86_400_000
    expect(t.next(due('Polish the Zorbulon', 'in 5 days', day), CUE_QUIET_MS)).toBeUndefined()
    expect(t.next(due('Polish the Zorbulon', "time's up", day), CUE_QUIET_MS)).toBeUndefined()
    expect(t.next(due('Wax the Zorbulon', "time's up", day), CUE_QUIET_MS)).toBe('sweep')
    expect(shownOf(line('Last order 4 days ago'))).toBe(shownOf(line('Last order 5 days ago')))
    expect(shownOf(line('Birthday today'))).toBe(shownOf(line('Birthday tomorrow')))
    expect(shownOf(line('3 orders'))).not.toBe(shownOf(line('4 orders')))
  })

  it('does not light for core going and coming back, nor for a card', () => {
    const t = steps(line('3 notes'))
    const offline = { ...line('3 notes'), state: 'offline' as const }
    expect(t.next(offline, CUE_QUIET_MS)).toBeUndefined()
    expect(t.next(line('3 notes'), CUE_QUIET_MS)).toBeUndefined()
    expect(shownOf(view('card', null))).toBeNull()
  })

  it('holds still under reduced motion', () => {
    const t = steps(line('3 notes'), { reduced: true })
    expect(t.next(line('4 notes'), CUE_QUIET_MS)).toBe('still')
    expect(t.after(CUE_MS)).toBeUndefined()
  })

  it('ends on its way when the tile moves or leaves', () => {
    const t = steps(line('3 notes'))
    expect(t.next(line('4 notes'), CUE_QUIET_MS)).toBe('sweep')
    expect(t.next(line('4 notes'), 100, '8 0 288 80')).toBeUndefined()
    expect(t.next(line('5 notes'), CUE_QUIET_MS, '8 0 288 80')).toBe('sweep')
    t.unmount()
    expect(t.tile.dataset.cue).toBeUndefined()
    expect(t.after(CUE_MS)).toBeUndefined()
  })
})

describe('a tile in trouble’s glow (#1299)', () => {
  it('glows in its tone once it turns warn or bad, after its arc, until its portal is opened', () => {
    const t = steps(line('3 notes'))
    expect(t.draw(line('Not responding', 'bad'), { wait: CUE_QUIET_MS })).toBe('sweep')
    // The arc first, then the glow on the same ring, in the tile's tone, for as long as it takes.
    expect(t.after(CUE_MS)).toBe('glow')
    expect(t.tile.dataset.cueTone).toBe('bad')
    expect(t.after(10 * 60_000)).toBe('glow')
    expect(t.draw(line('Not responding', 'bad'), { open: true })).toBeUndefined()
    t.unmount()
    // Within the quiet time there is no arc: a tile that turns warn glows at once.
    const w = steps(line('3 notes'))
    expect(w.draw(line('Zorbulon low', 'warn'), { wait: 5_000 })).toBe('glow')
    expect(w.tile.dataset.cueTone).toBe('warn')
  })

  it('glows with no arc when it is already in trouble at its first paint', () => {
    const t = steps({ kind: 'loading', name: 'Example Portal' })
    expect(t.draw({ ...line('x'), state: 'failing' })).toBe('glow')
    expect(t.tile.dataset.cueTone).toBe('bad')
  })

  it('stays clear once opened, coming back only when what it shows changes while still in trouble', () => {
    const t = steps(line('Zorbulon due in 3 days', 'warn'))
    expect(t.tile.dataset.cue).toBe('glow')
    expect(t.draw(line('Zorbulon due in 3 days', 'warn'), { open: true })).toBeUndefined()
    // Closed again, and a value that only ticks: still clear.
    expect(t.draw(line('Zorbulon due in 3 days', 'warn'))).toBeUndefined()
    expect(t.draw(line('Zorbulon due in 2 days', 'warn'), { wait: CUE_QUIET_MS })).toBeUndefined()
    // A change while its portal is open is seen: still clear once closed.
    expect(t.draw(line('2 Zorbulons due', 'warn'), { wait: CUE_QUIET_MS, open: true })).toBe(
      'sweep',
    )
    expect(t.after(CUE_MS)).toBeUndefined()
    expect(t.draw(line('2 Zorbulons due', 'warn'))).toBeUndefined()
    // A real change while still warn: the arc, then the glow again.
    expect(t.draw(line('3 Zorbulons due', 'warn'), { wait: CUE_QUIET_MS })).toBe('sweep')
    expect(t.after(CUE_MS)).toBe('glow')
  })

  it('stops by itself when its tone is good or neutral again, and keeps it through core going and coming back', () => {
    const t = steps(line('Not responding', 'bad'))
    expect(t.tile.dataset.cue).toBe('glow')
    const offline = { ...line('Not responding', 'bad'), state: 'offline' as const }
    expect(t.draw(offline, { wait: 1_000 })).toBeUndefined()
    expect(t.draw(line('Not responding', 'bad'), { wait: 1_000 })).toBe('glow')
    expect(t.draw(line('All Zorbulons fine', 'good'), { wait: 1_000 })).toBeUndefined()
    expect(t.draw(line('3 notes'), { wait: CUE_QUIET_MS })).toBe('sweep')
    expect(t.after(CUE_MS)).toBeUndefined()
  })

  it('holds still under reduced motion', () => {
    const t = steps(line('Not responding', 'bad'), { reduced: true })
    expect(t.tile.dataset.cue).toBe('held')
    expect(t.draw(line('Still not responding', 'bad'), { wait: CUE_QUIET_MS })).toBe('still')
    expect(t.after(CUE_MS)).toBe('held')
    expect(t.after(10 * 60_000)).toBe('held')
  })

  it('never glows on a card or a neutral tile', () => {
    const card = steps({ ...view('card', null), state: 'failing' })
    expect(card.tile.dataset.cue).toBeUndefined()
    const setup = { ...view('card', null), state: 'needsSetup' as const }
    expect(card.draw(setup, { wait: CUE_QUIET_MS })).toBeUndefined()
    card.unmount()
    // A graph has no tone of its own: its changes light it once, and it never glows.
    const graph = (value: string) => view('graph', { value, change: '', points: [] })
    const g = steps(graph('3'))
    expect(g.draw(graph('4'), { wait: CUE_QUIET_MS })).toBe('sweep')
    expect(g.after(CUE_MS)).toBeUndefined()
    g.unmount()
    const n = steps(line('Zorbulon', 'info'))
    expect(n.tile.dataset.cue).toBeUndefined()
  })
})

describe('a tile’s cue on the rail', () => {
  it('lights the tile whose glance changed, once its quiet time is past', async () => {
    let clock = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    const mock = new MockCore()
    const answer = { value: '3 notes', state: '', tone: 'neutral' }
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input).pathname
      const res = await mock.fetch(input, init)
      const json = (body: unknown) => Response.json(body)
      if (path === '/v1/plugins') {
        const glance = [{ id: 'line', shape: 'line' }]
        return json({ plugins: [{ id: 'zorbulon', name: 'Example Portal', scene: { glance } }] })
      }
      if (path === '/v1/portals/zorbulon/glance/line') {
        const updatedAt = new Date(clock).toISOString()
        return json({ shape: 'line', state: 'ready', updatedAt, payload: { ...answer } })
      }
      return res
    }
    const client = new CoreClient({
      baseUrl: 'http://core.test',
      token: mock.token,
      fetch,
      WebSocket: mock.WebSocket,
    })
    const core = { client, still: () => Promise.resolve(null) }
    const rects = [{ x: 10, y: 10, width: 288, height: 80 }]
    const slots = { count: 1, views: [{ portal: 'zorbulon', view: 'line' }] }
    const drawn = render(<SlotRail rects={rects} slots={slots} core={core} variant="console" />)
    await screen.findByText('3 notes')
    // The text is drawn a task before the tile's first paint is seen (the cue's effect), and on a
    // busy machine the test got here first and moved the clock under it: the quiet time then
    // started at the new clock and the tile never swept (#1455). React runs a commit's effects
    // before the next one, so drawn again the first paint is seen at this clock.
    drawn.rerender(<SlotRail rects={rects} slots={slots} core={core} variant="console" />)
    const tile = document.querySelector<HTMLElement>('[data-slot="1"]')
    expect(tile?.dataset.cue).toBeUndefined()
    const changed = {
      topic: GLANCE_CHANGED,
      description: 'test',
      payload: z.object({ portal: z.string(), view: z.string() }),
      retain: true,
    }
    clock += CUE_QUIET_MS
    answer.value = '4 notes'
    answer.tone = 'warn'
    // Every cue the tile takes, in order (#1346): the sweep runs on real timers for CUE_MS, so
    // on a busy machine the new text may be found only once it rests on its glow. Read from the
    // records, not the tile: each holds the value before its change, so two changes delivered
    // together both count.
    const cues: (string | undefined)[] = []
    const watch = new MutationObserver((records) => {
      const after = [...records.slice(1).map((r) => r.oldValue ?? undefined), tile?.dataset.cue]
      for (const cue of after) if (cues.at(-1) !== cue) cues.push(cue)
    })
    if (tile !== null) {
      watch.observe(tile, {
        attributes: true,
        attributeFilter: ['data-cue'],
        attributeOldValue: true,
      })
    }
    act(() => {
      mock.emit(changed, { portal: 'zorbulon', view: 'line' })
    })
    await screen.findByText('4 notes')
    await waitFor(() => {
      expect(cues[0]).toBe('sweep')
    })
    expect(tile?.dataset.cueTone).toBe('warn')
    // A warn tile, so the arc rests on its glow (#1299), which its portal opened clears.
    await waitFor(
      () => {
        expect(tile?.dataset.cue).toBe('glow')
      },
      { timeout: CUE_MS + 1_000 },
    )
    // It swept first, then rested on its glow, whatever the wait for the text took.
    expect(cues).toEqual(['sweep', 'glow'])
    watch.disconnect()
    drawn.rerender(
      <SlotRail
        rects={rects}
        slots={slots}
        core={core}
        variant="console"
        open={{ portal: 'zorbulon', slot: null }}
      />,
    )
    expect(tile?.dataset.cue).toBeUndefined()
  })
})
