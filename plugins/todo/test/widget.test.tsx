// @vitest-environment jsdom
// The To-do widget against a mock core: the Now card's Start, a running block's countdown, quick
// add, the page's three columns and the console card. Synthetic data only.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { WidgetPageContext } from '@silas/ui'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import { add, board, start, stop, type Board, type Session, type Task } from '../contract.ts'
import Widget, { cards } from '../ui/index.tsx'

const DAY = '2026-03-02'
const NOW = Date.parse('2026-03-02T14:20:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()

const AREAS: z.input<typeof Board>['areas'] = [
  { id: 'area-home', name: 'Home', color: 'jade', sort: 0, minutes: null, open: 2 },
  { id: 'area-admin', name: 'Admin', color: 'blue', sort: 1, minutes: 10, open: 1 },
]

function task(id: string, title: string, areaId: string | null): Task {
  return {
    id,
    title,
    areaId,
    minutes: null,
    note: '',
    repeatDays: null,
    notBefore: null,
    status: 'open',
    notNowToday: false,
    skipDays: 0,
    stuck: false,
    source: 'widget',
    createdAt: iso(NOW - 86_400_000),
    doneAt: null,
  }
}

const RUNNING: Session = {
  id: 'block-1',
  kind: 'work',
  taskId: 't1',
  areaId: 'area-home',
  title: 'Water the plants',
  startedAt: iso(NOW),
  plannedMinutes: 15,
  endsAt: '2026-03-02T14:35:00.000Z',
  endedAt: null,
  outcome: null,
  timeUpAt: null,
}

function boardOf(over: Partial<z.input<typeof Board>> = {}): z.input<typeof Board> {
  return {
    at: iso(NOW),
    day: DAY,
    areas: AREAS,
    tasks: [
      task('t1', 'Water the plants', 'area-home'),
      task('t2', 'Sort the mail', 'area-admin'),
      task('t3', 'Wipe the shelf', 'area-home'),
    ],
    running: null,
    next: ['t1', 't2', 't3'],
    lanes: ['area-home', 'area-admin'],
    lanesBy: 'auto',
    today: { blocks: [], done: 0, focusMinutes: 0, closed: false, full: false },
    finding: null,
    settings: { blockMinutes: 15, breakMinutes: 5, chime: false, dayCap: 8, muted: [] },
    ...over,
  }
}

let client: CoreClient | undefined
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})
afterEach(() => {
  cleanup()
  client?.close()
  vi.useRealTimers()
})

function show(core: MockCore, ui: ReactElement, page = false) {
  client = core.client({ plugin: 'todo' })
  const inner = page
    ? createElement(
        WidgetPageContext.Provider,
        { value: { page: true, popIn: () => undefined } },
        ui,
      )
    : ui
  return render(createElement(CoreProvider, { client, children: inner }))
}

const callsOf = (core: MockCore, action: string) =>
  core.calls.filter((c) => c.action === action).map((c) => c.input)

describe('the To-do widget', () => {
  it('shows the next pick on the Now card, and Start starts it', async () => {
    const core = new MockCore()
      .handle(board, () => boardOf())
      .handle(start, ({ id }) => ({ ...RUNNING, taskId: id ?? null }))
    show(core, createElement(Widget))
    expect(await screen.findByRole('heading', { name: 'Water the plants' })).toBeTruthy()
    // Up next is the second pick, not the one on the card.
    expect(screen.getByRole('button', { name: 'Start Sort the mail' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Start 15 min' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.start')).toEqual([{ id: 't1' }])
    })
  })

  it('counts a running block down from its end, with the end time beside it', async () => {
    const core = new MockCore()
      .handle(board, () => boardOf({ running: RUNNING, next: ['t2'] }))
      .handle(stop, () => ({ ended: { ...RUNNING, outcome: 'done' as const }, next: null }))
    const { container } = show(core, createElement(Widget))
    expect((await screen.findByRole('timer')).textContent).toBe('15:00')
    await waitFor(() => {
      expect(container.querySelector('[data-until]')?.textContent).toBe('until 14:35')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.stop')).toEqual([{ outcome: 'done' }])
    })
  })

  it('quick add sends the parsed line, a known tag as its area', async () => {
    const core = new MockCore()
      .handle(board, () => boardOf())
      .handle(add, (input) => ({ ...task('t9', input.title, 'area-home'), minutes: 20 }))
    const { container } = show(core, createElement(Widget))
    const input = await screen.findByRole('textbox', { name: 'Add a task' })
    fireEvent.change(input, { target: { value: 'feed the fish 20m #home' } })
    expect(container.querySelector('[data-preview]')?.textContent).toContain('feed the fish')
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.add')).toEqual([
        { title: 'feed the fish', minutes: 20, area: 'area-home' },
      ])
    })
    await waitFor(() => {
      expect((input as HTMLInputElement).value).toBe('')
    })
  })

  it('lays the page out in three columns, the timer with its ring', async () => {
    const core = new MockCore().handle(board, () => boardOf({ running: RUNNING, next: ['t2'] }))
    const { container } = show(core, createElement(Widget), true)
    await screen.findByRole('timer')
    expect(container.querySelector('[data-cols="3"]')).not.toBeNull()
    for (const col of ['timer', 'list', 'patterns'])
      expect(container.querySelector(`[data-col="${col}"]`)).not.toBeNull()
    expect(container.querySelector('[data-ring]')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy()
  })
})

describe("To-do's console card", () => {
  it('shows the countdown and marks the block done with its tick', async () => {
    const core = new MockCore()
      .handle(board, () => boardOf({ running: RUNNING, next: ['t2'] }))
      .handle(stop, () => ({ ended: { ...RUNNING, outcome: 'done' as const }, next: null }))
    show(core, createElement(cards.card))
    expect((await screen.findByRole('timer')).textContent).toBe('15:00')
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.stop')).toEqual([{ outcome: 'done' }])
    })
  })
})
