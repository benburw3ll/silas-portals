// @vitest-environment jsdom
// The To-do widget against a mock core: adding with a category, the timer card's Start, a running
// timer's countdown and its Stop, a task dropped from its row, the numbers, the page's three
// columns and the console card. Synthetic data only.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { WidgetPageContext } from '@silas/ui'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import {
  add,
  board,
  history,
  muteFinding,
  remove,
  review,
  start,
  stop,
  type Board,
  type Finding,
  type History,
  type Session,
  type Task,
} from '../contract.ts'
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
    stuck: false,
    source: 'widget',
    createdAt: iso(NOW - 86_400_000),
    doneAt: null,
    droppedAt: null,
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
  untimed: false,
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

const HISTORY: History = {
  at: iso(NOW),
  day: DAY,
  totals: { open: 3, doneToday: 2, doneWeek: 5, doneAll: 31, droppedAll: 4 },
  byArea: [{ areaId: 'area-home', open: 2, done: 20, dropped: 1 }],
  tasks: [],
}

/** A mock core that answers the board and the history. */
const coreWith = (over: Partial<z.input<typeof Board>> = {}) =>
  new MockCore().handle(board, () => boardOf(over)).handle(history, () => HISTORY)

describe('the To-do widget', () => {
  it('shows the task that is up next on the timer card, and Start timer starts it', async () => {
    const core = coreWith().handle(start, ({ id }) => ({ ...RUNNING, taskId: id ?? null }))
    show(core, createElement(Widget))
    expect(await screen.findByRole('heading', { name: 'Water the plants' })).toBeTruthy()
    // Every open task has its own timer button too.
    expect(screen.getByRole('button', { name: 'Start a timer on Sort the mail' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Start timer · 15 min' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.start')).toEqual([{ id: 't1' }])
    })
  })

  it('counts a running timer down, and says plainly how to stop it or finish the task', async () => {
    const core = coreWith({ running: RUNNING, next: ['t2'] }).handle(stop, ({ outcome }) => ({
      ended: { ...RUNNING, outcome },
      next: null,
    }))
    const { container } = show(core, createElement(Widget))
    expect((await screen.findByRole('timer')).textContent).toBe('15:00')
    await waitFor(() => {
      expect(container.querySelector('[data-until]')?.textContent).toBe('until 14:35')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Stop timer' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.stop')).toEqual([{ outcome: 'stopped' }])
    })
    await waitFor(() => {
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Task done' }).disabled).toBe(
        false,
      )
    })
    fireEvent.click(screen.getByRole('button', { name: 'Task done' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.stop')).toEqual([{ outcome: 'stopped' }, { outcome: 'done' }])
    })
  })

  it('counts an untimed block up from its start, with no more-time button', async () => {
    const started = NOW - 125_000
    const core = coreWith({
      running: { ...RUNNING, untimed: true, startedAt: iso(started) },
      next: ['t2'],
    })
    const { container } = show(core, createElement(Widget))
    expect((await screen.findByRole('timer')).textContent).toBe('02:05')
    expect(container.querySelector('[data-until]')?.textContent).toMatch(/^since \d\d:\d\d$/)
    expect(screen.queryByRole('button', { name: '+5 min' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Task done' })).toBeTruthy()
  })

  it('adds a task only once it has a category, picked from the dropdown or made new', async () => {
    const core = coreWith().handle(add, (input) => task('t9', input.title, 'area-home'))
    const { container } = show(core, createElement(Widget))
    const title = await screen.findByRole('textbox', { name: 'Task' })
    const addButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Add' })
    const category = screen.getByRole('combobox', { name: 'Category' })
    fireEvent.change(title, { target: { value: 'feed the fish' } })
    expect(addButton.disabled).toBe(true)
    expect(container.querySelector('[data-add-hint]')?.textContent).toBe(
      'Pick a category to add it.',
    )
    // The dropdown lists the categories there are, then "New category".
    expect([...category.querySelectorAll('option')].map((o) => o.textContent)).toEqual([
      'Category…',
      'Home',
      'Admin',
      '+ New category…',
    ])
    fireEvent.change(category, { target: { value: 'area-home' } })
    fireEvent.click(addButton)
    await waitFor(() => {
      expect(callsOf(core, 'todo.add')).toEqual([{ title: 'feed the fish', area: 'area-home' }])
    })
    expect((title as HTMLInputElement).value).toBe('')

    fireEvent.change(category, { target: { value: '+new' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'New category name' }), {
      target: { value: 'Garden' },
    })
    fireEvent.change(title, { target: { value: 'water the tomatoes' } })
    fireEvent.click(addButton)
    await waitFor(() => {
      expect(callsOf(core, 'todo.add')[1]).toEqual({ title: 'water the tomatoes', area: 'Garden' })
    })
  })

  it('drops a task from its row, and shows the numbers of what was done', async () => {
    const core = coreWith().handle(remove, () => ({ removed: true }))
    const { container } = show(core, createElement(Widget))
    fireEvent.click(await screen.findByRole('button', { name: 'More for Sort the mail' }))
    fireEvent.click(screen.getByRole('button', { name: 'Drop' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.remove')).toEqual([{ id: 't2' }])
    })
    await waitFor(() => {
      expect(container.querySelector('[data-strip]')?.textContent).toContain('2 done today')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Numbers ›' }))
    const tiles = container.querySelector('[data-panels]')?.textContent ?? ''
    expect(tiles).toContain('Done all time31')
    expect(container.querySelector('[data-tally="area-home"]')?.textContent).toContain('Home')
  })

  it('shows two of the list review findings under the numbers, and mutes one as Not useful', async () => {
    const line = (kind: Finding['kind'], text: string): Finding => ({
      kind,
      text,
      areaId: null,
      taskId: null,
      value: 1,
    })
    const core = coreWith()
      .handle(review, () => ({
        at: iso(NOW),
        day: DAY,
        doneDays: 30,
        droppedDays: 60,
        findings: [
          line('split', 'Home holds 13 open tasks, a lot to scan.'),
          line('merge', 'Admin holds one task.'),
          line('mostDone', 'Most of what you finished lately was Home.'),
        ],
        byArea: [],
      }))
      .handle(muteFinding, ({ kind }) => ({
        ...boardOf().settings,
        muted: [{ kind, until: '2026-04-01' }],
      }))
    const { container } = show(core, createElement(Widget))
    await screen.findByText('Home holds 13 open tasks, a lot to scan.')
    const cards = () =>
      [...container.querySelectorAll('[data-review] [data-finding]')].map((c) =>
        c.getAttribute('data-finding'),
      )
    expect(cards()).toEqual(['split', 'merge'])
    const [first] = screen.getAllByRole('button', { name: 'Not useful' })
    if (first === undefined) throw new Error('no Not useful button')
    fireEvent.click(first)
    await waitFor(() => {
      expect(callsOf(core, 'todo.muteFinding')).toEqual([{ kind: 'split' }])
    })
  })

  it('lays the page out in three columns, the timer with its ring', async () => {
    const core = coreWith({ running: RUNNING, next: ['t2'] })
    const { container } = show(core, createElement(Widget), true)
    await screen.findByRole('timer')
    expect(container.querySelector('[data-cols="3"]')).not.toBeNull()
    for (const col of ['timer', 'list', 'patterns'])
      expect(container.querySelector(`[data-col="${col}"]`)).not.toBeNull()
    // The shopping list sits in the second column, under the tasks.
    expect(container.querySelector('[data-col="list"] [data-shopping]')).not.toBeNull()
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
