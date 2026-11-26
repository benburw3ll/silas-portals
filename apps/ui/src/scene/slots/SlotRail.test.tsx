// @vitest-environment jsdom
import { CoreClient } from '@silas/sdk/client'
import { MockCore } from '@silas/sdk/testing'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { easing, LANDING } from '../spring.ts'
import { SlotRail, type Rect } from './SlotRail.tsx'
import { GLANCE_CHANGED } from './useSlotViews.ts'

afterEach(cleanup)

const RECTS: Rect[] = [0, 1, 2].map((i) => ({ x: 10, y: 10 + i * 130, width: 356, height: 120 }))
const CHANGED = {
  topic: GLANCE_CHANGED,
  description: 'test',
  payload: z.object({ portal: z.string(), view: z.string(), at: z.string() }),
  retain: true,
}

/** A core with one synthetic portal and its `next` due view; the payload can change. */
function fakeCore() {
  const mock = new MockCore()
  const plugins = [
    {
      id: 'zorbulon',
      name: 'Example Portal',
      scene: {
        glance: [
          { id: 'next', shape: 'due' },
          { id: 'tally', shape: 'card' },
        ],
      },
    },
  ]
  const due = { title: 'Polish the Zorbulon', at: null as string | null, state: 'Due' }
  const reads: string[] = []
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname
    reads.push(path)
    const res = await mock.fetch(input, init) // offline when the mock is down
    if (path === '/v1/plugins') return json({ plugins })
    if (path === '/v1/portals/zorbulon/glance/next') {
      const updatedAt = '2026-01-01T12:00:00.000Z'
      return json({
        shape: 'due',
        portal: 'zorbulon',
        view: 'next',
        state: 'ready',
        updatedAt,
        payload: due,
      })
    }
    if (path === '/v1/portals/zorbulon/glance/tally') {
      return json({
        shape: 'card',
        portal: 'zorbulon',
        view: 'tally',
        state: 'ready',
        updatedAt: '2026-01-01T12:00:00.000Z',
        payload: null,
      })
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
  return { mock, core, plugins, due, reads }
}

const slot = (n: number) => document.querySelector<HTMLElement>(`[data-slot="${String(n)}"]`)

describe('SlotRail', () => {
  it('draws empty slots and a chosen view at their rects, and an off portal by name', async () => {
    const { core } = fakeCore()
    const views = [null, { portal: 'zorbulon', view: 'next' }, { portal: 'quibble', view: 'line' }]
    render(<SlotRail rects={RECTS} slots={{ count: 3, views }} core={core} />)
    expect(within(slot(1) ?? document.body).getByText('Choose in the hub')).toBeTruthy()
    expect(slot(1)?.textContent).toContain('1')
    await screen.findByText('Polish the Zorbulon')
    expect(slot(2)?.style.top).toBe('140px')
    expect(slot(2)?.style.width).toBe('356px')
    // Not in /v1/plugins: core doesn't run it, so its slot says Off with its name.
    await waitFor(() => {
      expect(slot(3)?.textContent).toBe('quibbleOff')
    })
  })

  it('fetches a view again on its core.glanceChanged, and a new portal fills no slot', async () => {
    const { mock, core, plugins, due, reads } = fakeCore()
    const views = [{ portal: 'zorbulon', view: 'next' }, null, null]
    const { unmount } = render(<SlotRail rects={RECTS} slots={{ count: 3, views }} core={core} />)
    await screen.findByText('Polish the Zorbulon')
    // The page opens again with a portal added to the list core runs: it reads it, fills nothing.
    unmount()
    plugins.push({
      id: 'quibble',
      name: 'Invented Portal',
      scene: { glance: [{ id: 'next', shape: 'due' }] },
    })
    const listed = reads.filter((p) => p === '/v1/plugins').length
    render(<SlotRail rects={RECTS} slots={{ count: 3, views }} core={core} />)
    await screen.findByText('Polish the Zorbulon')
    await waitFor(() => {
      expect(reads.filter((p) => p === '/v1/plugins').length).toBe(listed + 1)
    })
    due.title = 'Wax the Zorbulon'
    act(() => {
      mock.emit(CHANGED, { portal: 'zorbulon', view: 'next', at: '2026-01-01T12:01:00.000Z' })
    })
    await screen.findByText('Wax the Zorbulon')
    expect(slot(2)?.textContent).toBe('2Choose in the hub')
    expect(slot(3)?.textContent).toBe('3Choose in the hub')
    expect(document.body.textContent).not.toContain('Invented Portal')
  })

  it('follows a reorder and a clear from the store without a reload', async () => {
    const { core, reads } = fakeCore()
    const chosen = { portal: 'zorbulon', view: 'next' }
    const { rerender } = render(
      <SlotRail rects={RECTS} slots={{ count: 3, views: [chosen, null, null] }} core={core} />,
    )
    await screen.findByText('Polish the Zorbulon')
    const before = reads.length
    rerender(
      <SlotRail rects={RECTS} slots={{ count: 3, views: [null, chosen, null] }} core={core} />,
    )
    expect(slot(1)?.textContent).toBe('1Choose in the hub')
    expect(slot(2)?.textContent).toContain('Polish the Zorbulon')
    // The same view in another slot: nothing fetched again.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(reads.length).toBe(before)
    rerender(<SlotRail rects={RECTS} slots={{ count: 3, views: [null, null, null] }} core={core} />)
    expect(document.body.textContent).not.toContain('Zorbulon')
  })

  it('opens a running slot’s portal under it and closes it again, and only there (#472)', async () => {
    const { core } = fakeCore()
    const views = [null, { portal: 'zorbulon', view: 'next' }, { portal: 'quibble', view: 'line' }]
    const expand = vi.fn()
    const { rerender } = render(
      <SlotRail rects={RECTS} slots={{ count: 3, views }} core={core} onExpand={expand} />,
    )
    await screen.findByText('Polish the Zorbulon')
    await waitFor(() => {
      expect(slot(3)?.textContent).toBe('quibbleOff')
    })
    // One control, on the filled running slot: none on the empty one or the off one.
    const control = screen.getByRole('button', { name: 'Open Example Portal below' })
    expect(screen.getAllByRole('button', { name: /below$/ })).toHaveLength(1)
    expect(slot(2)?.contains(control)).toBe(true)
    // The slot keeps its footprint with the control drawn inside it.
    expect(slot(2)?.style.width).toBe('356px')
    expect(slot(2)?.style.height).toBe('120px')
    expect(control.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(control)
    expect(expand).toHaveBeenLastCalledWith('zorbulon', 1)
    // The shell says the body is open under this slot: pressed again, it closes.
    rerender(
      <SlotRail
        rects={RECTS}
        slots={{ count: 3, views }}
        core={core}
        open={{ portal: 'zorbulon', slot: 1 }}
        onExpand={expand}
      />,
    )
    expect(control.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(control)
    expect(expand).toHaveBeenLastCalledWith(null, 1)
    // Open elsewhere (the ring): not expanded here.
    rerender(
      <SlotRail
        rects={RECTS}
        slots={{ count: 3, views }}
        core={core}
        open={{ portal: 'zorbulon', slot: null }}
        onExpand={expand}
      />,
    )
    expect(control.getAttribute('aria-expanded')).toBe('false')
  })

  it('says Offline when core cannot be reached', async () => {
    const { mock, core } = fakeCore()
    mock.disconnect({ stayDown: true })
    render(
      <SlotRail
        rects={RECTS}
        slots={{ count: 1, views: [{ portal: 'zorbulon', view: 'next' }] }}
        core={core}
      />,
    )
    const badge = await screen.findByRole('status')
    expect(badge.textContent).toBe('Offline')
    expect(slot(1)?.textContent).toContain('zorbulon offline')
  })

  it('says Offline as soon as core goes, without waiting for its next read (#827)', async () => {
    const { mock, core, reads } = fakeCore()
    const views = [{ portal: 'zorbulon', view: 'next' }]
    render(<SlotRail rects={RECTS} slots={{ count: 1, views }} core={core} />)
    await screen.findByText('Polish the Zorbulon')
    const before = reads.length
    act(() => {
      mock.disconnect({ stayDown: true })
    })
    await waitFor(() => {
      expect(slot(1)?.textContent).toContain('Example Portal offline')
    })
    // No read brought the news: the socket's status did.
    expect(reads.length).toBe(before)
  })

  it('draws a card as where it runs outside the app, with no control (ADR-0032)', async () => {
    const { core } = fakeCore()
    const views = [{ portal: 'zorbulon', view: 'tally' }]
    render(<SlotRail rects={RECTS} slots={{ count: 1, views }} core={core} />)
    await screen.findByText('Opens in the app')
    expect(slot(1)?.dataset.card).toBe('tally')
    expect(slot(1)?.querySelector('button')).toBeNull()
  })
})

describe('SlotRail moving (ADR-0069, #1269)', () => {
  const at = (n: number) => {
    const s = slot(n)?.style
    return s === undefined
      ? null
      : [s.left, s.top, s.width, s.height].map((v) => Number.parseFloat(v))
  }
  const views = (...ids: string[]) => ids.map((portal) => ({ portal, view: 'next' }))
  const moving = { ms: 520, stagger: 24, most: 144, seq: 2 }
  const row = (n: number, y: number, width: number): Rect[] =>
    Array.from({ length: n }, (_, i) => ({ x: 10 + i * (width + 8), y, width, height: 80 }))

  it('draws each tile at its rect, whatever its width, and moves it there on the spring', async () => {
    const { core } = fakeCore()
    const first = [{ x: 10, y: 500, width: 880, height: 80 }, ...row(2, 412, 436)]
    const { rerender } = render(
      <SlotRail rects={first} slots={{ count: 3, views: views('a', 'b', 'c') }} core={core} />,
    )
    expect(at(1)).toEqual([10, 500, 880, 80])
    expect(at(2)).toEqual([10, 412, 436, 80])
    expect(slot(1)?.style.transition).toBe('none')
    // Eight tiles' delays: 24 ms apart, never more than 144.
    const eight = views('a', 'b', 'c', 'd', 'e', 'f', 'g', 'h')
    const next = row(8, 100, 288)
    rerender(
      <SlotRail rects={next} slots={{ count: 8, views: eight }} core={core} motion={moving} />,
    )
    expect(at(1)).toEqual([10, 100, 288, 80])
    expect(slot(1)?.style.transition).toContain(`top 520ms ${easing(400)} 0ms`)
    // A tile that narrows lands on its width, and its left with it, never going under it.
    expect(slot(1)?.style.transition).toContain(`width 520ms ${LANDING} 0ms`)
    expect(slot(2)?.style.transition).toContain(`left 520ms ${LANDING} 24ms`)
    expect(slot(2)?.style.transition).toContain(`top 520ms ${easing(312)} 24ms`)
    expect(slot(3)?.style.transition).toMatch(/ 48ms/)
    expect(slot(8)?.style.transition).toMatch(/ 144ms$/)
    // No fixed tile width anywhere in the tiles' sheet.
    const css = await readFile(join(import.meta.dirname, 'Slots.module.css'), 'utf8')
    expect(css).not.toMatch(/\b288px\b/)
  })

  it('fades a new tile in as it falls the last 24 px, and a gone one out where it was', async () => {
    const { core } = fakeCore()
    const { rerender } = render(
      <SlotRail
        rects={row(2, 300, 288)}
        slots={{ count: 2, views: views('a', 'b') }}
        core={core}
      />,
    )
    rerender(
      <SlotRail
        rects={row(3, 300, 288)}
        slots={{ count: 3, views: views('a', 'b', 'c') }}
        core={core}
        motion={moving}
      />,
    )
    // It starts 24 px above its place, clear, and falls into it as it fades in, 48 ms late.
    expect(at(3)).toEqual([602, 300, 288, 80])
    expect(slot(3)?.style.opacity).toBe('1')
    expect(slot(3)?.style.transition).toContain(`top 520ms ${easing(24)} 48ms`)
    expect(slot(3)?.style.transition).toContain('opacity 520ms ease-out 48ms')
    // The tiles that stayed did not move.
    expect(slot(1)?.style.transition).not.toContain('opacity')
    // B leaves: C takes its place, and B fades out where it was, then goes.
    rerender(
      <SlotRail
        rects={row(2, 300, 288)}
        slots={{ count: 2, views: views('a', 'c') }}
        core={core}
        motion={{ ...moving, seq: 3 }}
      />,
    )
    expect(at(2)).toEqual([306, 300, 288, 80])
    await Promise.resolve()
    const gone = document.querySelector<HTMLElement>('[data-leaving]')
    expect(gone?.getAttribute('aria-hidden')).toBe('true')
    expect(gone?.style.opacity).toBe('0')
    expect(gone?.style.top).toBe('300px')
    expect(gone?.style.transition).toBe('opacity 260ms ease-out')
    await waitFor(() => {
      expect(document.querySelector('[data-leaving]')).toBeNull()
    })
    // With no motion (a jump, reduced motion) a tile just goes, and one arrives in place.
    rerender(
      <SlotRail rects={row(1, 300, 288)} slots={{ count: 1, views: views('a') }} core={core} />,
    )
    await Promise.resolve()
    expect(document.querySelector('[data-leaving]')).toBeNull()
    rerender(
      <SlotRail
        rects={row(2, 300, 288)}
        slots={{ count: 2, views: views('a', 'd') }}
        core={core}
      />,
    )
    expect(at(2)).toEqual([306, 300, 288, 80])
    expect(slot(2)?.style.transition).toBe('none')
    expect(slot(2)?.style.opacity).toBe('')
  })
})
