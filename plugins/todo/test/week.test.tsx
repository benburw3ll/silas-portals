// @vitest-environment jsdom
// To-do's full page as the week (#1098), against a mock core that keeps one list and answers
// todo.board and todo.days from it: seven day columns with their tasks and today marked, the
// arrows a week at a time and back, a move to another day and to the Backlog shown in its new
// place only, a Backlog task started in one press, a day's own quick add, and the rest folded
// under the week. Synthetic data only.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockActionError, MockCore } from '@silas/sdk/testing'
import { addDays, WidgetPageContext } from '@silas/ui'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  add,
  board,
  days,
  plan,
  start,
  type Board,
  type Days,
  type Session,
  type Task,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import Widget from '../ui/index.tsx'
import { weekShape } from '../ui/week.tsx'

/** A Wednesday: its week runs from Monday the 2nd to Sunday the 8th. */
const DAY = '2026-03-04'
const MONDAY = '2026-03-02'
const NOW = Date.parse('2026-03-04T14:20:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()

function task(id: string, title: string, over: Partial<Task> = {}): Task {
  return {
    id,
    title,
    areaId: 'area-a',
    roomId: null,
    minutes: null,
    note: '',
    repeatDays: null,
    repeatOn: null,
    choreId: id,
    day: DAY,
    carried: false,
    blockMinutes: 15,
    status: 'open',
    notNowToday: false,
    source: 'widget',
    createdAt: iso(NOW - 7 * 86_400_000),
    doneAt: null,
    droppedAt: null,
    ...over,
  }
}

/** The list the mock keeps, changed by its moves. */
function startingList(): Task[] {
  return [
    task('t1', 'Example task'),
    task('t2', 'Thursday example', { day: '2026-03-05' }),
    task('t3', 'Backlog example', { day: null, blockMinutes: 25 }),
    task('t4', 'Monday example', {
      day: MONDAY,
      status: 'done',
      doneAt: '2026-03-02T10:00:00.000Z',
    }),
    task('t5', 'Next week example', { day: '2026-03-10' }),
    task('t6', 'Carried example', { day: '2026-02-27' }),
  ]
}

const doneOn = (t: Task) => (t.doneAt === null ? null : t.doneAt.slice(0, 10))
/** As the server reads it: carried is open and planned before today. */
const view = (t: Task): Task => ({
  ...t,
  carried: t.status === 'open' && t.day !== null && t.day < DAY,
})

function weekCore() {
  let list = startingList()
  const boardOf = (): Board => ({
    at: iso(NOW),
    day: DAY,
    areas: [
      { id: 'area-a', name: 'Example Area', color: 'jade', sort: 0, minutes: null, open: 4 },
      // A category with nothing in it, for the pressed chip's empty today.
      { id: 'area-b', name: 'Second Area', color: 'blue', sort: 1, minutes: null, open: 0 },
    ],
    tasks: list.filter((t) => t.status === 'open' || doneOn(t) === DAY).map(view),
    rooms: [],
    running: null,
    next: ['t1'],
    today: { blocks: [], done: 0, focusMinutes: 0, closed: false, full: false },
    finding: null,
    counts: {
      backlog: 1,
      backlogDoneWeek: 0,
      todayDone: 0,
      todayPlanned: 1,
      oldestBacklogDays: 0,
    },
    settings: {
      blockMinutes: 15,
      breakMinutes: 5,
      chime: false,
      dayCap: 8,
      roomQuietDays: 14,
      muted: [],
    },
    daily: { day: DAY, items: [] },
  })
  const dayList = (day: string): Task[] => {
    if (day < DAY) return list.filter((t) => t.status === 'done' && doneOn(t) === day).map(view)
    if (day > DAY) return list.filter((t) => t.status === 'open' && t.day === day).map(view)
    return boardOf().tasks.filter((t) => t.status === 'done' || (t.day !== null && t.day <= DAY))
  }
  const RUNNING: Session = {
    id: 'block-1',
    kind: 'work',
    taskId: 't3',
    areaId: 'area-a',
    title: 'Backlog example',
    startedAt: iso(NOW),
    plannedMinutes: 25,
    endsAt: iso(NOW + 25 * 60_000),
    endedAt: null,
    pausedAt: null,
    outcome: null,
    timeUpAt: null,
    untimed: false,
  }
  return new MockCore()
    .handle(board, boardOf)
    .handle(days, ({ from, days: n }): Days => {
      const first = from ?? DAY
      return {
        today: DAY,
        days: Array.from({ length: n }, (_, i) => {
          const day = addDays(first, i)
          return { day, tasks: dayList(day) }
        }),
        backlog: list.filter((t) => t.status === 'open' && t.day === null).map(view),
      }
    })
    .handle(plan, ({ id, day }) => {
      list = list.map((t) =>
        t.id === id ? { ...t, day: day === undefined ? '2026-03-05' : day } : t,
      )
      return view(list.find((t) => t.id === id) ?? task(id, 'Missing'))
    })
    .handle(start, ({ id }) => ({ ...RUNNING, taskId: id ?? null }))
    .handle(add, (input) => ({
      ...task('t9', input.title, { day: input.day === undefined ? DAY : input.day }),
      already: false,
    }))
}

let client: CoreClient | undefined
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  // jsdom lays nothing out, so it has no scrollIntoView: a pointed row calls it.
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => {
  cleanup()
  client?.close()
  vi.useRealTimers()
})

/** The widget on its full page. */
function showPage(core: MockCore) {
  client = core.client({ plugin: 'todo' })
  return render(
    createElement(CoreProvider, {
      client,
      children: createElement(
        WidgetPageContext.Provider,
        { value: { page: true, popIn: () => undefined } },
        createElement(Widget),
      ),
    }),
  )
}

const callsOf = (core: MockCore, action: string) =>
  core.calls.filter((c) => c.action === action).map((c) => c.input)

/** A day's column, or the test fails here. */
function dayCol(container: HTMLElement, day: string): HTMLElement {
  const col = container.querySelector<HTMLElement>(`[data-week-day="${day}"]`)
  if (col === null) throw new Error(`no column for ${day}`)
  return col
}
function backlogCol(container: HTMLElement): HTMLElement {
  const col = container.querySelector<HTMLElement>('[data-week-grid] [data-col="backlog"]')
  if (col === null) throw new Error('no Backlog column')
  return col
}
/** The days whose columns hold a task with this title. */
const daysHolding = (container: HTMLElement, title: string) =>
  [...container.querySelectorAll('[data-week-day]')]
    .filter((col) => within(col as HTMLElement).queryByText(title) !== null)
    .map((col) => col.getAttribute('data-week-day'))

describe("the week's shape at a width", () => {
  it('keeps seven days across while each has room, else rows of four or two, the Backlog under them when narrow', () => {
    expect(weekShape(0)).toEqual({ perRow: 7, beside: true })
    expect(weekShape(1868)).toEqual({ perRow: 7, beside: true })
    expect(weekShape(948)).toEqual({ perRow: 4, beside: true })
    expect(weekShape(708)).toEqual({ perRow: 4, beside: false })
    expect(weekShape(400)).toEqual({ perRow: 2, beside: false })
  })

  it('fits the seven days in one row, the Backlog beside them, at the manifest’s Wide (#1504)', () => {
    // The body is the window less the frame: its padding (2 x 20) and its border (2 x 1).
    const body = (manifest.sizes?.wide.width ?? 0) - 42
    expect(weekShape(body)).toEqual({ perRow: 7, beside: true })
  })
})

describe("To-do's full page, the week", () => {
  it('shows seven day columns with their tasks, today marked, and the Backlog beside them', async () => {
    const core = weekCore()
    const { container } = showPage(core)
    await screen.findByText('Thursday example')
    const cols = [...container.querySelectorAll('[data-week-day]')].map((c) =>
      c.getAttribute('data-week-day'),
    )
    expect(cols).toEqual(Array.from({ length: 7 }, (_, i) => addDays(MONDAY, i)))
    expect(callsOf(core, 'todo.days')).toEqual([{ from: MONDAY, days: 7 }])
    // Today, and only today, is marked.
    expect(
      [...container.querySelectorAll('[data-today]')].map((c) => c.getAttribute('data-week-day')),
    ).toEqual([DAY])
    expect(dayCol(container, DAY).querySelector('h3')?.textContent).toMatch(/^Today/)
    // Each day its own: done on a past day, today's own and carried, planned on a day to come.
    expect(within(dayCol(container, MONDAY)).getByText('Monday example')).toBeTruthy()
    const today = within(dayCol(container, DAY))
    expect(today.getByText('Example task')).toBeTruthy()
    expect(today.getByRole('region', { name: 'From earlier days' })).toBeTruthy()
    expect(today.getByText('Carried example')).toBeTruthy()
    expect(today.queryByRole('button', { name: /^Start timer/ })).toBeNull()
    expect(daysHolding(container, 'Thursday example')).toEqual(['2026-03-05'])
    expect(within(backlogCol(container)).getByText('Backlog example')).toBeTruthy()
    expect(screen.queryByText('Next week example')).toBeNull()
    // The rest is folded under the week, closed; the rooms are a view of their own.
    const folds = [...container.querySelectorAll('[data-folds] > [data-fold]')].map((f) =>
      f.getAttribute('data-fold'),
    )
    expect(folds).toEqual(['Shopping', 'Patterns and notes', 'Done and dropped', 'Numbers'])
    expect(container.querySelector('[data-numbers]')).toBeNull()
  })

  it("says today has nothing in a pressed chip's category, not that the bench is empty (WG-22)", async () => {
    const { container } = showPage(weekCore())
    await screen.findByText('Thursday example')
    const strip = within(screen.getByRole('region', { name: 'Categories' }))
    fireEvent.click(strip.getByRole('button', { name: /Second Area/ }))
    const today = within(dayCol(container, DAY))
    expect(today.getByText('Nothing in this category today.')).toBeTruthy()
    expect(today.queryByText('Nothing on the bench. Add one line to start.')).toBeNull()
  })

  it('steps a week back and forward, and comes back to this week', async () => {
    const core = weekCore()
    const { container } = showPage(core)
    await screen.findByText('Thursday example')
    const shownWeek = () => container.querySelector('[data-week]')?.getAttribute('data-week')
    expect(screen.queryByRole('button', { name: 'Back to this week' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Next week' }))
    expect(shownWeek()).toBe('2026-03-09')
    await waitFor(() => {
      expect(daysHolding(container, 'Next week example')).toEqual(['2026-03-10'])
    })
    expect(container.querySelector('[data-today]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Previous week' }))
    expect(shownWeek()).toBe(MONDAY)
    fireEvent.click(screen.getByRole('button', { name: 'Previous week' }))
    expect(shownWeek()).toBe('2026-02-23')
    fireEvent.click(screen.getByRole('button', { name: 'Back to this week' }))
    expect(shownWeek()).toBe(MONDAY)
    expect(screen.queryByRole('button', { name: 'Back to this week' })).toBeNull()
    expect(callsOf(core, 'todo.days')).toEqual([
      { from: MONDAY, days: 7 },
      { from: '2026-03-09', days: 7 },
      { from: '2026-02-23', days: 7 },
    ])
  })

  it('plans a row dragged onto a day to come or the Backlog, and a past day takes no drop (#1311)', async () => {
    const core = weekCore()
    const { container } = showPage(core)
    await screen.findByText('Thursday example')
    const at = { clientX: 80, clientY: 80, pointerType: 'mouse' }
    const drag = (title: string, to: Element) => {
      fireEvent.pointerDown(screen.getByText(title), { ...at, button: 0, clientX: 10, clientY: 10 })
      fireEvent.pointerMove(to, at)
      fireEvent.pointerUp(to, at)
    }
    // A day gone by is no drop target; today and the days to come are.
    expect(dayCol(container, MONDAY).hasAttribute('data-drop')).toBe(false)
    expect(dayCol(container, DAY).getAttribute('data-drop')).toBe(DAY)
    drag('Example task', dayCol(container, MONDAY))
    drag('Example task', dayCol(container, '2026-03-07'))
    await waitFor(() => {
      expect(daysHolding(container, 'Example task')).toEqual(['2026-03-07'])
    })
    const backlog = backlogCol(container).querySelector('[data-drop="backlog"]')
    if (backlog === null) throw new Error('the Backlog takes no drop')
    drag('Thursday example', backlog)
    await waitFor(() => {
      expect(within(backlogCol(container)).getByText('Thursday example')).toBeTruthy()
    })
    expect(callsOf(core, 'todo.plan')).toEqual([
      { id: 't1', day: '2026-03-07' },
      { id: 't2', day: null },
    ])
  })

  it('moves a task to another day, to the Backlog and out of it, shown only in its new place', async () => {
    const core = weekCore()
    const { container } = showPage(core)
    await screen.findByText('Thursday example')
    const more = (title: string) => {
      fireEvent.click(screen.getByRole('button', { name: `More for ${title}` }))
    }

    // Thursday to Saturday, picked from the row's moves.
    more('Thursday example')
    fireEvent.change(screen.getByLabelText('Move Thursday example to a day'), {
      target: { value: '2026-03-07' },
    })
    await waitFor(() => {
      expect(daysHolding(container, 'Thursday example')).toEqual(['2026-03-07'])
    })
    expect(within(backlogCol(container)).queryByText('Thursday example')).toBeNull()

    // Saturday to the Backlog.
    more('Thursday example')
    fireEvent.click(
      within(dayCol(container, '2026-03-07')).getByRole('button', { name: 'Backlog' }),
    )
    await waitFor(() => {
      expect(within(backlogCol(container)).getByText('Thursday example')).toBeTruthy()
    })
    expect(daysHolding(container, 'Thursday example')).toEqual([])

    // Out of the Backlog, onto today.
    more('Backlog example')
    fireEvent.click(within(backlogCol(container)).getByRole('button', { name: 'Today' }))
    await waitFor(() => {
      expect(daysHolding(container, 'Backlog example')).toEqual([DAY])
    })
    expect(within(backlogCol(container)).queryByText('Backlog example')).toBeNull()
    expect(callsOf(core, 'todo.plan')).toEqual([
      { id: 't2', day: '2026-03-07' },
      { id: 't2', day: null },
      { id: 't3', day: DAY },
    ])
  })

  it("starts a Backlog task from its moves' timer, at its own length", async () => {
    const core = weekCore()
    const { container } = showPage(core)
    await screen.findByText('Backlog example')
    const backlog = within(backlogCol(container))
    // No start on the row itself: it is in the row's moves.
    expect(backlog.queryByRole('button', { name: /^Start timer on/ })).toBeNull()
    fireEvent.click(backlog.getByRole('button', { name: 'More for Backlog example' }))
    fireEvent.click(backlog.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.start')).toEqual([{ id: 't3', minutes: 25 }])
    })
  })

  it("adds a task on a day from that day's own quick add, and never on a past day", async () => {
    const core = weekCore()
    const { container } = showPage(core)
    await screen.findByText('Thursday example')
    expect(
      within(dayCol(container, MONDAY)).queryByRole('button', { name: /^Add a task on/ }),
    ).toBeNull()
    fireEvent.click(
      within(dayCol(container, '2026-03-06')).getByRole('button', { name: /^Add a task on/ }),
    )
    const field = within(dayCol(container, '2026-03-06')).getByRole('textbox')
    fireEvent.change(field, { target: { value: 'Example plan 25m' } })
    fireEvent.submit(field)
    await waitFor(() => {
      expect(callsOf(core, 'todo.add')).toEqual([
        { title: 'Example plan', minutes: 25, day: '2026-03-06' },
      ])
    })
  })

  it('says a quick add failed beside "+ Add" when its field closed while it was saving', async () => {
    let fail: () => void = () => undefined
    const core = weekCore().handle(
      add,
      () =>
        new Promise<never>((_, no) => {
          fail = () => {
            no(new MockActionError('example_failed', 'Example add failed.'))
          }
        }),
    )
    const { container } = showPage(core)
    await screen.findByText('Thursday example')
    const col = within(dayCol(container, '2026-03-06'))
    fireEvent.click(col.getByRole('button', { name: /^Add a task on/ }))
    const field = col.getByRole('textbox')
    fireEvent.change(field, { target: { value: 'Example plan' } })
    fireEvent.submit(field)
    await waitFor(() => {
      expect(callsOf(core, 'todo.add')).toHaveLength(1)
    })
    // The owner clicks away while it saves: the emptied field closes.
    fireEvent.blur(field)
    expect(col.queryByRole('textbox')).toBeNull()
    fail()
    expect((await col.findByRole('alert')).textContent).toBe('Example add failed.')
    // "+ Add" opens it again with the line, and Escape puts it all away, the failure too.
    fireEvent.click(col.getByRole('button', { name: /^Add a task on/ }))
    expect(col.getByRole<HTMLInputElement>('textbox').value).toBe('Example plan')
    fireEvent.keyDown(col.getByRole('textbox'), { key: 'Escape' })
    await waitFor(() => {
      expect(col.queryByRole('alert')).toBeNull()
    })
    expect(col.getByRole('button', { name: /^Add a task on/ })).toBeTruthy()
  })
})
