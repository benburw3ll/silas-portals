// @vitest-environment jsdom
// The To-do widget against a mock core (#1096, #1095, ADR-0055): at the pane's width, today's list and
// the Backlog side by side, each row with its length, and the arrows that step one day at a time;
// a Backlog task's one-press start; a row's moves; a task ticked today staying ticked; the carried
// group's Keep all and Backlog all; the timer strip; the folds; the add line's quick line; the
// narrow body and the page's three columns. The console card is card.test.tsx. Synthetic data only.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { WidgetPageContext } from '@silas/ui'
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { createElement, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import {
  add,
  board,
  days,
  done,
  history,
  pause,
  plan,
  remove,
  reopen,
  resume,
  settle,
  shrink,
  shrinkDraft,
  skip,
  start,
  stop,
  update,
  type Board,
  type History,
  type Session,
  type Task,
} from '../contract.ts'
import { addInput } from '../ui/add.tsx'
import Widget from '../ui/index.tsx'
import { useSettledLength } from '../ui/wheel.tsx'

const DAY = '2026-03-02'
const TOMORROW = '2026-03-03'
const YESTERDAY = '2026-03-01'
const NOW = Date.parse('2026-03-02T14:20:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()

const AREAS: z.input<typeof Board>['areas'] = [
  { id: 'area-a', name: 'Example Area', color: 'jade', sort: 0, minutes: null, open: 2 },
  { id: 'area-b', name: 'Second Area', color: 'blue', sort: 1, minutes: 10, open: 1 },
]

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
    createdAt: iso(NOW - 86_400_000),
    doneAt: null,
    droppedAt: null,
    ...over,
  }
}

const TASKS: Task[] = [
  task('t1', 'Example task'),
  task('t2', 'Second example', { areaId: 'area-b', blockMinutes: 10 }),
  task('t3', 'Backlog example', { day: null, blockMinutes: 25 }),
  task('t4', 'Carried example', { day: '2026-02-27', carried: true }),
  task('t5', 'Ticked example', { status: 'done', doneAt: iso(NOW - 3_600_000) }),
]

const RUNNING: Session = {
  id: 'block-1',
  kind: 'work',
  taskId: 't1',
  areaId: 'area-a',
  title: 'Example task',
  startedAt: iso(NOW),
  plannedMinutes: 15,
  endsAt: '2026-03-02T14:35:00.000Z',
  endedAt: null,
  outcome: null,
  timeUpAt: null,
  untimed: false,
  pausedAt: null,
}

function boardOf(over: Partial<z.input<typeof Board>> = {}): z.input<typeof Board> {
  return {
    at: iso(NOW),
    day: DAY,
    areas: AREAS,
    tasks: TASKS,
    rooms: [],
    running: null,
    next: ['t1', 't2'],
    today: { blocks: [], done: 1, focusMinutes: 0, closed: false, full: false },
    finding: null,
    counts: {
      backlog: 1,
      backlogDoneWeek: 0,
      todayDone: 1,
      todayPlanned: 4,
      oldestBacklogDays: 1,
    },
    settings: {
      blockMinutes: 15,
      breakMinutes: 5,
      chime: false,
      dayCap: 8,
      roomQuietDays: 14,
      muted: [],
    },
    ...over,
  }
}

const HISTORY: History = {
  at: iso(NOW),
  day: DAY,
  totals: { open: 4, doneToday: 1, doneWeek: 5, doneAll: 31, droppedAll: 4 },
  byArea: [{ areaId: 'area-a', open: 2, done: 20, dropped: 1 }],
  tasks: [],
}

/** What todo.days answers for one day: a task planned for tomorrow, one done yesterday. */
function dayOf(from: string | undefined) {
  const day = from ?? DAY
  const tasks =
    day === TOMORROW
      ? [task('t6', 'Tomorrow example', { day: TOMORROW, blockMinutes: 45 })]
      : day === YESTERDAY
        ? [
            task('t7', 'Yesterday example', {
              day: YESTERDAY,
              status: 'done',
              doneAt: iso(NOW - 86_400_000),
            }),
          ]
        : []
  return { today: DAY, days: [{ day, tasks }], backlog: [] }
}

/**
 * A body this wide: jsdom has no ResizeObserver, so the stand-in reports the width once, or an
 * element's own where `of` gives one.
 */
function atWidth(width: number, of?: (el: Element) => number | undefined) {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      readonly #run: (entries: { contentRect: { width: number } }[]) => void
      constructor(run: (entries: { contentRect: { width: number } }[]) => void) {
        this.#run = run
      }
      observe(el: Element) {
        queueMicrotask(() => {
          this.#run([{ contentRect: { width: of?.(el) ?? width } }])
        })
      }
      disconnect = vi.fn()
      unobserve = vi.fn()
    },
  )
}

/** The console's pane less the frame's padding. */
const PANE = 616

let client: CoreClient | undefined
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  // jsdom lays nothing out, so it has no scrollIntoView: the pointed row calls it.
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => {
  cleanup()
  client?.close()
  vi.useRealTimers()
  vi.unstubAllGlobals()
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

/** A mock core that answers the board, the history and the days. */
const coreWith = (over: Partial<z.input<typeof Board>> = {}) =>
  new MockCore()
    .handle(board, () => boardOf(over))
    .handle(history, () => HISTORY)
    .handle(days, ({ from }) => dayOf(from))

/** The value, or the test fails here. */
function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('missing')
  return value
}

const rowOf = (container: HTMLElement, id: string) => {
  const row = container.querySelector<HTMLElement>(`[data-task="${id}"]`)
  if (row === null) throw new Error(`no row ${id}`)
  return row
}
const dayTitle = (container: HTMLElement) =>
  container.querySelector('[data-day-title]')?.textContent ?? ''

describe('the To-do widget at the pane width', () => {
  it("shows today's list and the Backlog, with no start on any row, and steps one day at a time", async () => {
    atWidth(PANE)
    const core = coreWith()
    const { container } = show(core, createElement(Widget))
    await screen.findByText('Example task')
    await waitFor(() => {
      expect(container.querySelector('[data-cols="2"]')).not.toBeNull()
    })
    const dayCol = container.querySelector<HTMLElement>('[data-col="day"]')
    const backlogCol = container.querySelector<HTMLElement>('[data-col="backlog"]')
    if (dayCol === null || backlogCol === null) throw new Error('no columns')
    expect(dayTitle(container)).toMatch(/^Today/)
    // Only the next pick carries a start of its own, with its length (#1437); the other rows,
    // on today or in the Backlog, start from their moves. Nothing from the Backlog is on today.
    expect(within(dayCol).getByText('Second example')).toBeTruthy()
    expect(within(backlogCol).getByText('Backlog example')).toBeTruthy()
    expect(container.querySelector('[data-task]')).not.toBeNull()
    expect(screen.queryByRole('button', { name: /^Start timer/ })).toBeNull()
    expect(screen.getAllByRole('button', { name: /^Start / }).map((b) => b.textContent)).toEqual([
      'Start · 15 min',
    ])
    expect(within(rowOf(container, 't1')).getByRole('button', { name: /^Start / })).toBeTruthy()
    expect(within(dayCol).queryByText('Backlog example')).toBeNull()

    // The next day, read from todo.days, then back past today to the day before.
    fireEvent.click(screen.getByRole('button', { name: 'Next day' }))
    expect(dayTitle(container)).toMatch(/^Tomorrow/)
    await screen.findByText('Tomorrow example')
    expect(screen.queryByText('Example task')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Previous day' }))
    expect(dayTitle(container)).toMatch(/^Today/)
    fireEvent.click(screen.getByRole('button', { name: 'Previous day' }))
    expect(dayTitle(container)).toMatch(/^Yesterday/)
    await screen.findByText('Yesterday example')
    expect(callsOf(core, 'todo.days')).toEqual([
      { from: TOMORROW, days: 1 },
      { from: YESTERDAY, days: 1 },
    ])
    // The way back to today; the Backlog stayed put throughout.
    fireEvent.click(screen.getByRole('button', { name: 'Back to today' }))
    expect(dayTitle(container)).toMatch(/^Today/)
    expect(screen.queryByRole('button', { name: 'Back to today' })).toBeNull()
    expect(await screen.findByText('Example task')).toBeTruthy()
    expect(within(backlogCol).getByText('Backlog example')).toBeTruthy()
  })

  it('names the weekday on every day the arrows step to', async () => {
    // DAY is a Monday. Today, tomorrow and yesterday keep their word and gain the weekday; any
    // other day leads with it. The date's own order is the screen's, so only the words are fixed.
    const core = coreWith()
    const { container } = show(core, createElement(Widget))
    await screen.findByText('Example task')
    expect(dayTitle(container)).toMatch(/^Today · Mon, /)
    fireEvent.click(screen.getByRole('button', { name: 'Next day' }))
    expect(dayTitle(container)).toMatch(/^Tomorrow · Tue, /)
    fireEvent.click(screen.getByRole('button', { name: 'Next day' }))
    expect(dayTitle(container)).toMatch(/^Wednesday · \S/)
    expect(dayTitle(container)).not.toMatch(/Wed,/)
    fireEvent.click(screen.getByRole('button', { name: 'Back to today' }))
    fireEvent.click(screen.getByRole('button', { name: 'Previous day' }))
    expect(dayTitle(container)).toMatch(/^Yesterday · Sun, /)
  })

  it('says how a chore repeats under its row: the weekdays, or nothing for a one-off', async () => {
    atWidth(PANE)
    const weekly = task('t6', 'Weekly example', { repeatOn: ['mon', 'thu'] })
    const { container } = show(coreWith({ tasks: [...TASKS, weekly] }), createElement(Widget))
    fireEvent.click(await screen.findByRole('button', { name: 'More for Weekly example' }))
    expect(rowOf(container, 't6').querySelector('[data-repeat]')?.textContent).toBe(
      'every Mon, Thu',
    )
    fireEvent.click(screen.getByRole('button', { name: 'More for Second example' }))
    expect(rowOf(container, 't2').querySelector('[data-repeat]')).toBeNull()
  })

  it("turns a Backlog task's timer wheel to set its length, and starts it from there", async () => {
    atWidth(PANE)
    const backlogTask = must(TASKS[2])
    const core = coreWith()
      .handle(update, ({ minutes }) => ({ ...backlogTask, blockMinutes: minutes ?? 15 }))
      .handle(start, ({ id }) => ({ ...RUNNING, taskId: id ?? null }))
    const { container } = show(core, createElement(Widget))
    fireEvent.click(await screen.findByRole('button', { name: 'More for Backlog example' }))
    const row = within(rowOf(container, 't3'))
    const wheel = row.getByRole('listbox', { name: 'Timer length, minutes' })
    const picked = () => within(wheel).getByRole('option', { selected: true }).textContent
    // 5 to 120 in fives, the task's 25 marked as the pick.
    expect(within(wheel).getAllByRole('option')).toHaveLength(24)
    expect(picked()).toBe('25')
    // The keys turn it a row at a time, or to either end; a click picks a row.
    fireEvent.keyDown(wheel, { key: 'ArrowDown' })
    expect(picked()).toBe('30')
    fireEvent.keyDown(wheel, { key: 'End' })
    expect(picked()).toBe('120')
    fireEvent.keyDown(wheel, { key: 'Home' })
    expect(picked()).toBe('5')
    fireEvent.keyDown(wheel, { key: 'ArrowUp' })
    expect(picked()).toBe('5')
    // A mouse wheel's notch is one row.
    fireEvent.wheel(wheel, { deltaY: 100 })
    expect(picked()).toBe('10')
    fireEvent.click(within(wheel).getByRole('option', { name: '45' }))
    expect(picked()).toBe('45')
    // Saved once the wheel rests, as one change of length, not one a row.
    await waitFor(() => {
      expect(callsOf(core, 'todo.update')).toEqual([{ id: 't3', minutes: 45 }])
    })
    // Start runs its timer at the pick.
    fireEvent.click(row.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.start')).toEqual([{ id: 't3', minutes: 45 }])
    })
  })

  it('renames, changes the length, moves to another day or the Backlog, and drops from a row', async () => {
    atWidth(PANE)
    const second = must(TASKS[1])
    const core = coreWith()
      .handle(update, (input) => ({
        ...second,
        ...(input.title === undefined ? {} : { title: input.title }),
      }))
      .handle(plan, ({ day }) => ({ ...second, day: day ?? null }))
      .handle(skip, () => ({ task: second, next: null }))
      .handle(shrinkDraft, () => ({ steps: [{ title: 'Example step', minutes: 5 }] }))
      .handle(shrink, () => ({ steps: [], removed: 't2' }))
      .handle(remove, () => ({ removed: true }))
    const { container } = show(core, createElement(Widget))
    const more = async () => {
      const button = await screen.findByRole('button', { name: 'More for Second example' })
      if (button.getAttribute('aria-expanded') !== 'true') fireEvent.click(button)
      return within(rowOf(container, 't2'))
    }

    let row = await more()
    // Today's row offers no "Today": it is there already.
    expect(row.queryByRole('button', { name: 'Today' })).toBeNull()
    // The timer wheel sets the length as the old chips did: one row, one change.
    const wheel = row.getByRole('listbox', { name: 'Timer length, minutes' })
    fireEvent.click(within(wheel).getByRole('option', { name: '25' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.update')).toEqual([{ id: 't2', minutes: 25 }])
    })
    fireEvent.click(row.getByRole('button', { name: 'Tomorrow' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.plan')).toEqual([{ id: 't2', day: TOMORROW }])
    })
    row = await more()
    // A year being typed: Chromium's field holds "0002-03-10" after its first digit. Not sent.
    fireEvent.change(row.getByLabelText('Move Second example to a day'), {
      target: { value: '0002-03-10' },
    })
    expect(callsOf(core, 'todo.plan')).toHaveLength(1)
    fireEvent.change(row.getByLabelText('Move Second example to a day'), {
      target: { value: '2026-03-10' },
    })
    await waitFor(() => {
      expect(callsOf(core, 'todo.plan')[1]).toEqual({ id: 't2', day: '2026-03-10' })
    })
    row = await more()
    // The Backlog move has a fill of its own; the day moves beside it stay bare.
    const toBacklog = row.getByRole('button', { name: 'Backlog' })
    expect(toBacklog.style.background).toBe('var(--wb-control-bg)')
    expect(row.getByRole('button', { name: 'Tomorrow' }).style.background).toBe('transparent')
    fireEvent.click(toBacklog)
    await waitFor(() => {
      expect(callsOf(core, 'todo.plan')[2]).toEqual({ id: 't2', day: null })
    })
    row = await more()
    fireEvent.click(row.getByRole('button', { name: 'Not now' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.skip')).toEqual([{ id: 't2' }])
    })
    row = await more()
    // Shrink it asks for steps and shows them for review; Cancel splits nothing.
    fireEvent.click(row.getByRole('button', { name: 'Shrink it' }))
    const review = await screen.findByRole('dialog', { name: 'Split “Second example”' })
    expect(callsOf(core, 'todo.shrinkDraft')).toEqual([{ id: 't2' }])
    fireEvent.click(within(review).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(callsOf(core, 'todo.shrink')).toEqual([])
    row = await more()
    fireEvent.click(row.getByRole('button', { name: 'Drop' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.remove')).toEqual([{ id: 't2' }])
    })
    row = await more()
    fireEvent.click(row.getByRole('button', { name: 'Rename' }))
    const name = within(rowOf(container, 't2')).getByRole('textbox', {
      name: 'New name for Second example',
    })
    fireEvent.change(name, { target: { value: 'Renamed example' } })
    fireEvent.keyDown(name, { key: 'Enter' })
    await waitFor(() => {
      expect(callsOf(core, 'todo.update')[1]).toEqual({ id: 't2', title: 'Renamed example' })
    })
  })

  it("splits a task only once the owner confirms Claude's steps, as the owner changed them", async () => {
    atWidth(PANE)
    const core = coreWith()
      .handle(shrinkDraft, () => ({
        steps: [
          { title: 'Example first step', minutes: 5 },
          { title: 'Example made-up step', minutes: 10 },
        ],
      }))
      .handle(shrink, () => ({ steps: [], removed: 't2' }))
    const { container } = show(core, createElement(Widget))
    fireEvent.click(await screen.findByRole('button', { name: 'More for Second example' }))
    fireEvent.click(within(rowOf(container, 't2')).getByRole('button', { name: 'Shrink it' }))
    const review = await screen.findByRole('dialog', { name: 'Split “Second example”' })
    // Change the first, remove the second, add one of the owner's own.
    fireEvent.change(within(review).getByRole('textbox', { name: 'Step 1' }), {
      target: { value: 'Example changed step' },
    })
    fireEvent.change(within(review).getByRole('spinbutton', { name: 'Minutes for step 1' }), {
      target: { value: '15' },
    })
    fireEvent.click(within(review).getByRole('button', { name: 'Remove step 2' }))
    fireEvent.click(within(review).getByRole('button', { name: '+ Add a step' }))
    fireEvent.change(within(review).getByRole('textbox', { name: 'Step 2' }), {
      target: { value: 'Example own step' },
    })
    expect(callsOf(core, 'todo.shrink')).toEqual([])
    fireEvent.click(within(review).getByRole('button', { name: 'Confirm split' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.shrink')).toEqual([
        {
          id: 't2',
          steps: [
            { title: 'Example changed step', minutes: 15 },
            { title: 'Example own step', minutes: 10 },
          ],
        },
      ])
    })
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
  })

  it('keeps the split review open while "Splitting…": Escape and a press outside close nothing (WG-19)', async () => {
    atWidth(PANE)
    let answer: () => void = () => undefined
    const core = coreWith()
      .handle(shrinkDraft, () => ({ steps: [{ title: 'Example step', minutes: 5 }] }))
      .handle(
        shrink,
        () =>
          new Promise<z.input<typeof shrink.output>>((resolve) => {
            answer = () => {
              resolve({ steps: [], removed: 't2' })
            }
          }),
      )
    const { container } = show(core, createElement(Widget))
    fireEvent.click(await screen.findByRole('button', { name: 'More for Second example' }))
    fireEvent.click(within(rowOf(container, 't2')).getByRole('button', { name: 'Shrink it' }))
    const review = await screen.findByRole('dialog', { name: 'Split “Second example”' })
    fireEvent.click(within(review).getByRole('button', { name: 'Confirm split' }))
    await within(review).findByRole('button', { name: 'Splitting…' })
    fireEvent.keyDown(window, { key: 'Escape' })
    const scrim = must(container.ownerDocument.querySelector('[data-split-review]') ?? undefined)
    fireEvent.pointerDown(scrim)
    expect(screen.getByRole('dialog', { name: 'Split “Second example”' })).toBeTruthy()
    answer()
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
  })

  it("puts a Backlog row's labels over its moves in the pane's column, beside them where a line fits", async () => {
    // The pane's Backlog column is about 277 px; jsdom lays nothing out, so the stand-in says so
    // and gives the rest the pane's width.
    atWidth(PANE, (el) => (el.closest('[data-col="backlog"]') === null ? undefined : 277))
    const { container } = show(coreWith(), createElement(Widget))
    const movesOf = async (id: string, title: string) => {
      fireEvent.click(await screen.findByRole('button', { name: `More for ${title}` }))
      return must(rowOf(container, id).querySelector<HTMLElement>('[data-task-more]') ?? undefined)
    }
    const narrow = await movesOf('t3', 'Backlog example')
    const wide = await movesOf('t2', 'Second example')
    await waitFor(() => {
      expect(wide.dataset.moves).toBe('beside')
    })
    // Over: each label on its own line and the moves from the tick box, so nothing wraps under it.
    expect(narrow.dataset.moves).toBe('over')
    expect(narrow.style.paddingLeft).toBe('9px')
    const group = within(narrow).getByRole('group', { name: 'Move Backlog example' })
    expect(group.style.display).toBe('grid')
    expect(group.firstElementChild?.textContent).toBe('Move to')
    expect(within(group).getByRole('button', { name: 'Tomorrow' }).parentElement).toBe(
      group.lastElementChild,
    )
    // Beside, where the widest line fits: indented to the title, as before.
    expect(wide.style.paddingLeft).toBe('39px')
    expect(within(wide).getByRole('group', { name: 'Move Second example' }).style.display).toBe(
      'flex',
    )
  })

  it("keeps a task ticked today on today's list, ticked, and unticking it reopens it", async () => {
    atWidth(PANE)
    let tasks = TASKS.slice(0, 2)
    const set = (id: string, status: Task['status']) => {
      tasks = tasks.map((t) =>
        t.id === id ? { ...t, status, doneAt: status === 'done' ? iso(NOW) : null } : t,
      )
      return must(tasks.find((t) => t.id === id))
    }
    const core = new MockCore()
      .handle(board, () =>
        boardOf({ tasks, next: tasks.filter((t) => t.status === 'open').map((t) => t.id) }),
      )
      .handle(history, () => HISTORY)
      .handle(done, ({ id }) => ({ task: set(id ?? '', 'done'), repeat: null }))
      .handle(reopen, ({ id }) => set(id, 'open'))
    const { container } = show(core, createElement(Widget))
    const tick = await screen.findByRole('checkbox', { name: 'Done: Example task' })
    expect(tick.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(tick)
    await waitFor(() => {
      expect(
        screen.getByRole('checkbox', { name: 'Done: Example task' }).getAttribute('aria-checked'),
      ).toBe('true')
    })
    // Still on today's list, ticked.
    expect(container.querySelector('[data-col="day"] [data-task="t1"]')).not.toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Done: Example task' }))
    await waitFor(() => {
      expect(
        screen.getByRole('checkbox', { name: 'Done: Example task' }).getAttribute('aria-checked'),
      ).toBe('false')
    })
    expect(callsOf(core, 'todo.done')).toEqual([{ id: 't1' }])
    expect(callsOf(core, 'todo.reopen')).toEqual([{ id: 't1' }])
  })

  it('settles the carried tasks in one group with Keep all and Backlog all', async () => {
    atWidth(PANE)
    const core = coreWith().handle(settle, () => ({ settled: 1 }))
    const { container } = show(core, createElement(Widget))
    const group = await screen.findByRole('region', { name: 'From earlier days' })
    // Muted rows inside one group, after today's own.
    expect(within(group).getByText('Carried example')).toBeTruthy()
    expect(container.querySelectorAll('[data-carried] [data-task]')).toHaveLength(1)
    fireEvent.click(within(group).getByRole('button', { name: 'Keep all' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.settle')).toEqual([{ choice: 'keep', ids: ['t4'] }])
    })
    fireEvent.click(within(group).getByRole('button', { name: 'Backlog all' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.settle')[1]).toEqual({ choice: 'backlog', ids: ['t4'] })
    })
  })
})

describe('the timer strip', () => {
  it('counts a running timer down, stops it or marks it done, and the blue is its Done', async () => {
    const core = coreWith({ running: RUNNING, next: ['t2'] }).handle(stop, ({ outcome }) => ({
      ended: { ...RUNNING, outcome },
      next: null,
    }))
    const { container } = show(core, createElement(Widget))
    expect((await screen.findByRole('timer')).textContent).toBe('15:00')
    await waitFor(() => {
      expect(container.querySelector('[data-until]')?.textContent).toBe('until 14:35')
    })
    // While a block runs, its own row says so.
    expect(within(rowOf(container, 't1')).getByText('on the timer')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stop here' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.stop')).toEqual([{ outcome: 'stopped' }])
    })
    await waitFor(() => {
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Done' }).disabled).toBe(false)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.stop')).toEqual([{ outcome: 'stopped' }, { outcome: 'done' }])
    })
  })

  it('shows each open row’s length, starts the next pick in one press, and offers it after Done (#1437)', async () => {
    const core = coreWith()
      .handle(start, () => RUNNING)
      .handle(stop, ({ outcome }) => ({ ended: { ...RUNNING, outcome }, next: null }))
    const { container } = show(core, createElement(Widget))
    await screen.findByText('Example task')
    // Every open row on today says how long it is; a done one and a Backlog row don't.
    const length = (id: string) =>
      rowOf(container, id).querySelector('[data-length]')?.textContent ?? null
    expect([length('t1'), length('t2'), length('t4'), length('t5'), length('t3')]).toEqual([
      '15 min',
      '10 min',
      '15 min',
      null,
      null,
    ])
    fireEvent.click(screen.getByRole('button', { name: 'Start Example task, 15 min' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.start')).toEqual([{ id: 't1', minutes: 15 }])
    })
    cleanup()
    client?.close()

    // After Done the strip names the next pick with its own Start; nothing starts by itself.
    let running: Session | null = RUNNING
    const after = new MockCore()
      .handle(board, () => boardOf({ running, next: ['t2'] }))
      .handle(history, () => HISTORY)
      .handle(days, ({ from }) => dayOf(from))
      .handle(start, () => RUNNING)
      .handle(stop, ({ outcome }) => {
        running = null
        return { ended: { ...RUNNING, outcome }, next: null }
      })
    show(after, createElement(Widget))
    await screen.findByRole('timer')
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    const said = await screen.findByRole('status')
    await waitFor(() => {
      expect(said.textContent).toBe('Done. One less. Next: Second example')
    })
    expect(callsOf(after, 'todo.start')).toEqual([])
    const bar = screen.getByRole('region', { name: 'Timer' })
    fireEvent.click(within(bar).getByRole('button', { name: 'Start Second example, 10 min' }))
    await waitFor(() => {
      expect(callsOf(after, 'todo.start')).toEqual([{ id: 't2', minutes: 10 }])
    })
  })

  it('pauses a running timer with one press', async () => {
    const core = coreWith({ running: RUNNING, next: ['t2'] }).handle(pause, () => ({
      ...RUNNING,
      pausedAt: iso(NOW),
    }))
    show(core, createElement(Widget))
    fireEvent.click(await screen.findByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.pause')).toEqual([{}])
    })
  })

  it('stands a paused clock still, and Resume carries it on', async () => {
    // Paused five minutes ago with ten left, and its end has since gone by.
    const paused = {
      ...RUNNING,
      startedAt: iso(NOW - 25 * 60_000),
      endsAt: iso(NOW - 10 * 60_000),
      pausedAt: iso(NOW - 20 * 60_000),
    }
    const core = coreWith({ running: paused, next: ['t2'] }).handle(resume, () => RUNNING)
    const { container } = show(core, createElement(Widget))
    expect((await screen.findByRole('timer')).textContent).toBe('10:00')
    expect(container.querySelector('[data-until]')?.textContent).toBe('paused')
    expect(container.querySelector('[data-timer="paused"]')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.resume')).toEqual([{}])
    })
  })

  it('pauses a break too, with no Done', async () => {
    const brk = { ...RUNNING, kind: 'break' as const, taskId: null, areaId: null, title: 'Break' }
    const core = coreWith({ running: brk, next: ['t2'] }).handle(pause, () => ({
      ...brk,
      pausedAt: iso(NOW),
    }))
    show(core, createElement(Widget))
    fireEvent.click(await screen.findByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.pause')).toEqual([{}])
    })
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull()
    expect(screen.getByRole('button', { name: 'End break' })).toBeTruthy()
  })

  it("turns amber, never red, once time's up", async () => {
    const core = coreWith({
      running: { ...RUNNING, startedAt: iso(NOW - 20 * 60_000), endsAt: iso(NOW - 3 * 60_000) },
    })
    const { container } = show(core, createElement(Widget))
    expect((await screen.findByRole('timer')).textContent).toBe('+03:00')
    expect(container.querySelector('[data-timer="over"]')).not.toBeNull()
    expect(container.innerHTML).not.toMatch(/tone-bad|ff453a/)
  })

  it('counts an untimed block up from its start, with no more-time button', async () => {
    const started = NOW - 125_000
    const core = coreWith({
      running: { ...RUNNING, untimed: true, startedAt: iso(started) },
      next: ['t2'],
    })
    const { container } = show(core, createElement(Widget))
    expect((await screen.findByRole('timer')).textContent).toBe('02:05')
    // No "since 14:18": a pause moves the start on, so the time would be wrong after one (WG-22).
    expect(container.querySelector('[data-until]')?.textContent).toBe('counting up')
    expect(screen.queryByRole('button', { name: '+5 min' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy()
  })

  it('shows no strip while nothing runs', async () => {
    const core = coreWith()
    show(core, createElement(Widget))
    await screen.findByText('Example task')
    expect(screen.queryByRole('region', { name: 'Timer' })).toBeNull()
  })
})

describe('the rest of the body', () => {
  it('keeps everything else folded, one press away, and shows the numbers in their fold', async () => {
    const core = coreWith()
    const { container } = show(core, createElement(Widget))
    await screen.findByText('Example task')
    const folds = [...container.querySelectorAll('[data-folds] > [data-fold]')].map((f) =>
      f.getAttribute('data-fold'),
    )
    // The categories are the strip over the lists (#1313), the rooms a view of their own and a
    // photo a step beside the add line; the numbers are the last fold (#1312).
    expect(folds).toEqual(['Shopping', 'Done and dropped', 'Numbers'])
    expect(container.querySelector('[data-numbers]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Numbers' }))
    await waitFor(() => {
      expect(container.querySelector('[data-panels]')?.textContent).toContain('All time31')
    })
    expect(container.querySelector('[data-tally="area-a"]')?.textContent).toContain('Example Area')
  })

  it('stacks the narrow body in one column: add line, the day, then the Backlog', async () => {
    const core = coreWith()
    const { container } = show(core, createElement(Widget))
    await screen.findByText('Example task')
    const only = container.querySelector('[data-col="only"]')
    if (only === null) throw new Error('no single column')
    const order = [...only.children].map(
      (el) =>
        (el.getAttribute('aria-label') ?? '') +
        (el.hasAttribute('data-day') ? 'day' : '') +
        (el.hasAttribute('data-folds') ? 'folds' : ''),
    )
    expect(order).toEqual(['Add a task', 'Categories', 'day', 'Backlog', 'folds'])
  })

  it('opens the full page as the week, the timer strip still on top (week.test.tsx has the rest)', async () => {
    const core = coreWith({ running: RUNNING, next: ['t2'] })
    const { container } = show(core, createElement(Widget), true)
    await screen.findByRole('timer')
    expect(container.querySelector('[data-cols="week"]')).not.toBeNull()
    expect(container.querySelectorAll('[data-week-day]')).toHaveLength(7)
    expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy()
  })
})

describe('the add line', () => {
  /** A mock core whose todo.add answers a new task, or the open one when `already` is set. */
  const addingCore = (already = false) =>
    coreWith().handle(add, (input) =>
      already
        ? { ...must(TASKS[0]), already: true }
        : {
            ...task('t9', input.title, { day: input.day === undefined ? DAY : input.day }),
            already: false,
          },
    )
  const type = async (line: string) => {
    const field = await screen.findByRole('textbox', { name: 'Add a task' })
    fireEvent.change(field, { target: { value: line } })
    fireEvent.submit(field)
    return field as HTMLInputElement
  }

  it('reads the quick line: a length and a category in one add, and no category sends none', async () => {
    const core = addingCore()
    show(core, createElement(Widget))
    const field = await type('Example task 25m #Example Area')
    await waitFor(() => {
      expect(callsOf(core, 'todo.add')).toEqual([
        { title: 'Example task', minutes: 25, area: 'Example Area' },
      ])
    })
    // The field clears at once, and nothing is asked first.
    expect(field.value).toBe('')
    await type('Another example')
    await waitFor(() => {
      expect(callsOf(core, 'todo.add')[1]).toEqual({ title: 'Another example' })
    })
    expect(callsOf(core, 'todo.add')).toHaveLength(2)
  })

  it('adds nothing for a title already open, says so and points at its row', async () => {
    const core = addingCore(true)
    const { container } = show(core, createElement(Widget))
    await screen.findByText('Example task')
    const rows = container.querySelectorAll('[data-task]').length
    await type('Example task')
    const said = await screen.findByText('"Example task" is already on the list, on today.')
    expect(said).toBeTruthy()
    await waitFor(() => {
      expect(rowOf(container, 't1').hasAttribute('data-pointed')).toBe(true)
    })
    expect(container.querySelectorAll('[data-task]')).toHaveLength(rows)
    expect(callsOf(core, 'todo.add')).toEqual([{ title: 'Example task' }])
  })

  it("reads a category whose name the one-word tag can't hold (WG-9)", () => {
    const areas = ['Area & More', "Kid's Room", '3D Prints'].map((name) => ({ name }))
    const b = { day: DAY, areas: areas as Board['areas'] }
    expect(addInput('Example task #Area & More', b, DAY)).toEqual({
      title: 'Example task',
      area: 'Area & More',
    })
    expect(addInput("Example task #kid's room 25m", b, DAY)).toEqual({
      title: 'Example task',
      minutes: 25,
      area: "Kid's Room",
    })
    expect(addInput('Example task #3D Prints tomorrow', b, DAY)).toEqual({
      title: 'Example task',
      area: '3D Prints',
      day: TOMORROW,
    })
    // One category a line: a second "#word" stays in the title, wherever the known one is.
    const home = { day: DAY, areas: [{ name: 'Home' }] as Board['areas'] }
    expect(addInput('Ask #Someone about #Home', home, DAY)).toEqual({
      title: 'Ask #Someone about',
      area: 'Home',
    })
    expect(addInput('#home ask #Someone', home, DAY)).toEqual({
      title: 'ask #Someone',
      area: 'Home',
    })
    // Words joined by " & " are one name, a new category even when its first word is known;
    // the length before it still counts.
    expect(addInput('Example task 20m #Home & Garden', home, DAY)).toEqual({
      title: 'Example task',
      minutes: 20,
      area: 'Home & Garden',
    })
  })

  it('puts a task on the day its last word names, else on the day in view', async () => {
    const core = addingCore()
    show(core, createElement(Widget))
    await type('Example task tomorrow')
    await waitFor(() => {
      expect(callsOf(core, 'todo.add')).toEqual([{ title: 'Example task', day: TOMORROW }])
    })
    // Not in view: the line says where it went.
    await screen.findByText('Added on tomorrow.')
    await type('Another example backlog')
    await waitFor(() => {
      expect(callsOf(core, 'todo.add')[1]).toEqual({ title: 'Another example', day: null })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Next day' }))
    await type('Third example')
    await waitFor(() => {
      expect(callsOf(core, 'todo.add')[2]).toEqual({ title: 'Third example', day: TOMORROW })
    })
  })
})

describe('dragging a row (#1311)', () => {
  const MOUSE = { clientX: 80, clientY: 80, pointerType: 'mouse' }
  const press = (on: Element, pointerType = 'mouse') => {
    fireEvent.pointerDown(on, { button: 0, clientX: 10, clientY: 10, pointerType })
  }
  /** A press on `from`, a move to `to` and a release there. */
  const drag = (from: Element, to: Element) => {
    press(from)
    fireEvent.pointerMove(to, MOUSE)
    fireEvent.pointerUp(to, MOUSE)
  }
  const titleOf = (container: HTMLElement, id: string) =>
    must(rowOf(container, id).querySelector('[title]') ?? undefined)
  const zone = (container: HTMLElement, selector: string) =>
    must(container.querySelector(selector) ?? undefined)
  const moving = () =>
    coreWith().handle(plan, ({ id, day }) => task(id, 'Moved example', { day: day ?? null }))

  it('plans a Backlog row for today when dropped on the day, and a row of today for the Backlog', async () => {
    atWidth(PANE)
    const core = moving()
    const { container } = show(core, createElement(Widget))
    await screen.findByText('Backlog example')
    drag(titleOf(container, 't3'), zone(container, '[data-day]'))
    drag(titleOf(container, 't1'), zone(container, '[data-backlog]'))
    await waitFor(() => {
      expect(callsOf(core, 'todo.plan')).toEqual([
        { id: 't3', day: DAY },
        { id: 't1', day: null },
      ])
    })
  })

  it('changes nothing on a press with no move, a drop where the task is, Escape, a done row or a touch', async () => {
    atWidth(PANE)
    const core = moving()
    const { container } = show(core, createElement(Widget))
    await screen.findByText('Backlog example')
    const backlog = zone(container, '[data-backlog]')
    const first = titleOf(container, 't1')
    // A press and a release in place is a click, not a drag.
    press(first)
    fireEvent.pointerUp(first, { clientX: 10, clientY: 10, pointerType: 'mouse' })
    // Dropped on the day it is already on.
    drag(first, zone(container, '[data-day]'))
    // Held over the Backlog, which lights, then let go of with Escape.
    press(first)
    fireEvent.pointerMove(backlog, MOUSE)
    expect(container.querySelector('[data-drag-label]')?.textContent).toBe('Example task')
    expect(rowOf(container, 't1').hasAttribute('data-lifted')).toBe(true)
    expect((backlog as HTMLElement).style.outline).not.toBe('')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(container.querySelector('[data-drag-label]')).toBeNull()
    fireEvent.pointerUp(backlog, MOUSE)
    // A done row never lifts, and a touch scrolls.
    drag(titleOf(container, 't5'), backlog)
    press(first, 'touch')
    fireEvent.pointerMove(backlog, { ...MOUSE, pointerType: 'touch' })
    fireEvent.pointerUp(backlog, { ...MOUSE, pointerType: 'touch' })
    expect(callsOf(core, 'todo.plan')).toEqual([])
  })
})

describe("today's tally and the categories strip (#1312, #1313)", () => {
  it("shows what was done today in today's header with the last seven days, and on no other day", async () => {
    atWidth(PANE)
    const { container } = show(coreWith(), createElement(Widget))
    await screen.findByText('Example task')
    const tally = () => container.querySelector('[data-done-tally]')
    await waitFor(() => {
      expect(tally()?.textContent).toBe('1done today5 this week')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Next day' }))
    await screen.findByText('Tomorrow example')
    expect(tally()).toBeNull()
  })

  it('narrows the lists to one category from its chip and back, with the editor one press away', async () => {
    atWidth(PANE)
    const { container } = show(coreWith(), createElement(Widget))
    await screen.findByText('Example task')
    const strip = within(screen.getByRole('region', { name: 'Categories' }))
    expect(strip.getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Example Area2',
      'Second Area1',
      'Edit',
    ])
    const chip = strip.getByRole('button', { name: /Second Area/ })
    fireEvent.click(chip)
    expect(chip.getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByText('Example task')).toBeNull()
    expect(screen.queryByText('Backlog example')).toBeNull()
    expect(screen.getByText('Second example')).toBeTruthy()
    fireEvent.click(chip)
    expect(screen.getByText('Example task')).toBeTruthy()
    // The editor is under the strip, one press away, and closes again.
    expect(container.querySelector('[data-category-editor]')).toBeNull()
    fireEvent.click(strip.getByRole('button', { name: 'Edit' }))
    expect(strip.getByRole('textbox', { name: 'New category name' })).toBeTruthy()
    expect(strip.getByRole('combobox', { name: 'Timer length for Second Area' })).toBeTruthy()
    fireEvent.click(strip.getByRole('button', { name: 'Done' }))
    expect(container.querySelector('[data-category-editor]')).toBeNull()
  })
})

describe('the timer wheel’s pick', () => {
  it('follows a length set elsewhere once its own turn is saved, and keeps a turn that waits', () => {
    vi.useFakeTimers()
    const save = vi.fn()
    const { result, rerender } = renderHook(({ own }) => useSettledLength(own, save), {
      initialProps: { own: 25 },
    })
    act(() => {
      result.current.turn(40)
    })
    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(save).toHaveBeenCalledWith(40)
    // The board comes back with the saved 40, then Silas sets 60 from elsewhere.
    rerender({ own: 40 })
    rerender({ own: 60 })
    expect(result.current.pick).toBe(60)
    // A turn not saved yet stays the pick while the board changes under it.
    act(() => {
      result.current.turn(45)
    })
    rerender({ own: 70 })
    expect(result.current.pick).toBe(45)
  })

  it('keeps the length just sent when a late read from an earlier save lands first', () => {
    vi.useFakeTimers()
    const save = vi.fn()
    const { result, rerender } = renderHook(({ own }) => useSettledLength(own, save), {
      initialProps: { own: 25 },
    })
    // Two turns saved one after the other, before the board has read either back.
    for (const minutes of [30, 40]) {
      act(() => {
        result.current.turn(minutes)
      })
      act(() => {
        vi.advanceTimersByTime(400)
      })
    }
    expect(save.mock.calls).toEqual([[30], [40]])
    // The first save's read lands late: the pick stays on the 40 just sent.
    rerender({ own: 30 })
    expect(result.current.pick).toBe(40)
    rerender({ own: 40 })
    expect(result.current.pick).toBe(40)
    // After that, a length set elsewhere shows again.
    rerender({ own: 60 })
    expect(result.current.pick).toBe(60)
  })
})
