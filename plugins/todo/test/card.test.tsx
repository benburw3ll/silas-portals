// @vitest-environment jsdom
// To-do's console card (ADR-0032, #1315), the `card` glance view: what was done today of what is
// planned, with a thin line filled by it, and what is on now, else the Backlog task that has
// waited longest, else next, with how many wait in the Backlog. Time's up is the one amber state.
// Synthetic data only.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { cleanup, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { board, Board, type Session, type Task } from '../contract.ts'
import { lineGlance, nowGlance } from '../glance.ts'
import { manifest } from '../manifest.ts'
import { cardNow, dailyWords, doneShare } from '../ui/card.tsx'
import { cards } from '../ui/index.tsx'

const DAY = '2026-03-02'

const COUNTS = {
  backlog: 7,
  backlogDoneWeek: 3,
  todayDone: 1,
  todayPlanned: 4,
  oldestBacklogDays: 12,
}

function boardOf(
  counts: z.input<typeof Board>['counts'],
  over: Partial<z.input<typeof Board>> = {},
): z.input<typeof Board> {
  return {
    at: '2026-03-02T14:20:00.000Z',
    day: DAY,
    areas: [],
    tasks: [],
    rooms: [],
    running: null,
    next: [],
    today: { blocks: [], done: 0, focusMinutes: 0, closed: false, full: false },
    finding: null,
    counts,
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

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

function showCard(
  counts: z.input<typeof Board>['counts'],
  over: Partial<z.input<typeof Board>> = {},
) {
  const core = new MockCore().handle(board, () => boardOf(counts, over))
  client = core.client({ plugin: 'todo' })
  return render(createElement(CoreProvider, { client, children: createElement(cards.card) }))
}

/** Each pane's lines, in order. */
const panes = (card: HTMLElement) =>
  [...card.querySelectorAll<HTMLElement>('[data-pane]')].map((p) => ({
    pane: p.dataset.pane,
    text: [...p.children].map((c) => c.textContent).filter((t) => t !== ''),
  }))

const NEXT: Task = {
  id: 't1',
  title: 'Example task',
  areaId: null,
  roomId: null,
  minutes: null,
  note: '',
  repeatDays: null,
  repeatOn: null,
  choreId: 't1',
  day: DAY,
  carried: false,
  blockMinutes: 25,
  status: 'open',
  notNowToday: false,
  source: 'widget',
  createdAt: '2026-03-01T09:00:00.000Z',
  doneAt: null,
  droppedAt: null,
}
/** A 15-minute block that began at the board's time. */
const RUNNING: Session = {
  id: 'block-1',
  kind: 'work',
  taskId: 't1',
  areaId: null,
  title: 'Example task',
  startedAt: '2026-03-02T14:20:00.000Z',
  plannedMinutes: 15,
  endsAt: '2026-03-02T14:35:00.000Z',
  endedAt: null,
  outcome: null,
  timeUpAt: null,
  untimed: false,
  pausedAt: null,
}

/** Backlog tasks: the one made first has waited longest; a done one waits no more. */
const OLDEST: Task = {
  ...NEXT,
  id: 't7',
  title: 'Oldest example',
  day: null,
  createdAt: '2026-02-18T09:00:00.000Z',
}
const NEWER: Task = {
  ...OLDEST,
  id: 't3',
  title: 'Newer example',
  createdAt: '2026-02-25T09:00:00.000Z',
}
const DONE_EARLIER: Task = {
  ...OLDEST,
  id: 't0',
  title: 'Done example',
  status: 'done',
  createdAt: '2026-01-05T09:00:00.000Z',
  doneAt: '2026-03-02T10:00:00.000Z',
}

describe("To-do's console card", () => {
  it('names the Backlog task that has waited longest, with how long, as the line and now views do', async () => {
    showCard(COUNTS, { tasks: [NEXT, NEWER, OLDEST, DONE_EARLIER], next: ['t1'] })
    const card = await screen.findByRole('group', { name: 'To-do at a glance' })
    expect(panes(card)).toEqual([
      { pane: 'done', text: ['1 of 4', 'done today'] },
      { pane: 'now', text: ['Oldest example', 'waiting 12 days · 7 in the Backlog'] },
    ])
    // On its first day; the console's line and its `now` view say the same.
    const first = Board.parse(
      boardOf({ ...COUNTS, oldestBacklogDays: 0 }, { tasks: [NEXT, OLDEST], next: ['t1'] }),
    )
    const now = Date.parse('2026-03-02T14:25:00.000Z')
    expect(cardNow(first, now)).toEqual({
      title: 'Oldest example',
      detail: 'waiting since today',
      waits: false,
    })
    expect(lineGlance(first, new Date(now))).toEqual({
      value: 'Oldest example',
      state: 'waiting since today',
      tone: 'neutral',
    })
    expect(nowGlance(first, new Date(now))).toEqual({
      title: 'Oldest example',
      at: null,
      state: 'waiting since today',
    })
    // A running timer still wins while it runs.
    const running = { ...first, running: RUNNING }
    expect(cardNow(running, now)).toEqual({
      title: 'Example task',
      detail: '10:00 left',
      waits: false,
    })
    expect(lineGlance(running, new Date(now))?.value).toBe('Example task')
    expect(nowGlance(running, new Date(now)).title).toBe('Example task')
  })

  it('shows what is done today of what is planned, and with an empty Backlog the next task with its length', async () => {
    showCard(COUNTS, { tasks: [NEXT, DONE_EARLIER], next: ['t1'] })
    const card = await screen.findByRole('group', { name: 'To-do at a glance' })
    expect(panes(card)).toEqual([
      { pane: 'done', text: ['1 of 4', 'done today'] },
      { pane: 'now', text: ['Example task', 'next · 25 min · 7 in the Backlog'] },
    ])
    // The thin line is filled by done of planned; the whole sentence is on hover.
    expect(card.querySelector<HTMLElement>('[data-share]')?.style.width).toBe('25%')
    expect(screen.getByTitle('1 of 4 done today')).toBeTruthy()
  })

  it('counts a running block down, and says time is up in amber, never red', () => {
    const b = Board.parse(boardOf(COUNTS, { tasks: [NEXT], next: ['t1'], running: RUNNING }))
    const at = (min: number) => Date.parse('2026-03-02T14:20:00.000Z') + min * 60_000
    expect(cardNow(b, at(5))).toEqual({ title: 'Example task', detail: '10:00 left', waits: false })
    expect(cardNow(b, at(16))).toEqual({ title: 'Example task', detail: "time's up", waits: true })
    const paused = { ...b, running: { ...RUNNING, pausedAt: '2026-03-02T14:25:00.000Z' } }
    expect(cardNow(paused, at(30)).detail).toBe('paused')
  })

  it('says today is clear once its list is done, and that nothing is on today with none', async () => {
    const clear = { ...COUNTS, backlog: 0, todayDone: 2, todayPlanned: 2 }
    showCard(clear)
    const card = await screen.findByRole('group', { name: 'To-do at a glance' })
    expect(panes(card)).toEqual([
      { pane: 'done', text: ['2 of 2', 'done today'] },
      { pane: 'now', text: ['All clear for today'] },
    ])
    expect(doneShare(clear)).toBe(1)
    const none = { ...COUNTS, backlog: 0, todayDone: 0, todayPlanned: 0 }
    expect(cardNow(Board.parse(boardOf(none)), 0).title).toBe('Nothing on today')
    expect(doneShare(none)).toBe(0)
    // A closed day reads as closed, ahead of the Backlog's pick (#1437).
    const closed = Board.parse(
      boardOf(COUNTS, {
        tasks: [NEXT, OLDEST],
        next: ['t1'],
        today: { blocks: [], done: 0, focusMinutes: 0, closed: true, full: false },
      }),
    )
    expect(cardNow(closed, 0)).toEqual({ title: 'Done for today', detail: '', waits: false })
  })

  it('says how many Daily items are done while the list has any (#1474)', () => {
    const parsed = Board.parse(boardOf(COUNTS))
    expect(dailyWords(parsed)).toBeNull()
    // The board's daily, as the To-do server sends it (O48).
    const daily = {
      day: DAY,
      items: [
        { id: 'a', title: 'Item A', done: true },
        { id: 'b', title: 'Item B', done: true },
        { id: 'c', title: 'Item C', done: false },
      ],
    }
    const withDaily = { ...parsed, daily }
    expect(dailyWords(withDaily)).toBe('2 of 3 daily')
    const none = { ...parsed, daily: { day: DAY, items: [] } }
    expect(dailyWords(none)).toBeNull()
  })

  it('is the first view To-do declares, by the name the hub shows', () => {
    expect(manifest.scene?.glance?.[0]).toEqual({ id: 'card', label: 'Overview', shape: 'card' })
  })
})
