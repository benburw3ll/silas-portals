// The board, the days and what is next, assembled from the rows (ADR-0055): today's list (planned
// for today, then carried, then done today), the days to come, the Backlog, the running block and
// today's trail. The glance hook reads it too, so it stays a few small queries.
import type { PluginContext } from '@silas/sdk'
import { MAX_DAYS_READ, type Board, type Days, type RoomList, type Settings } from '../contract.ts'
import { boardCounts } from './counts.ts'
import { boardDaily } from './daily-list.ts'
import { topFinding } from './patterns.ts'
import { roomList } from './rooms.ts'
import { ANYWHERE, blockMinutesFor, isCarried, onToday, pickNext } from './rotation.ts'
import { getSettings } from './settings.ts'
import {
  allAreas,
  boardTasks,
  dayRow,
  doneBetween,
  findRoomIn,
  runningRow,
  sessionsOn,
  toArea,
  toSession,
  toTask,
  unknownRoom,
  viewOf,
  type AreaRow,
  type DayRow,
  type SessionRow,
  type TaskRow,
  type TaskView,
} from './store.ts'
import { addDays, minutesBetween } from './time.ts'

export interface RotationState {
  today: string
  areas: AreaRow[]
  /** Every open task and the ones done today. */
  tasks: TaskRow[]
  /** What next from today's list, best first: task ids, at most three. */
  picks: string[]
  /** The whole of today's open list in "what next" order: the running task first, then the order. */
  order: string[]
  running: SessionRow | undefined
  todaySessions: SessionRow[]
  day: DayRow | undefined
  settings: Settings
}

/**
 * Everything "what next" weighs today, and its picks: none once the day is closed out, unless
 * `reopening` (a block about to start opens the day again).
 */
export async function rotationState(
  ctx: PluginContext,
  opts: { reopening?: boolean } = {},
): Promise<RotationState> {
  const today = ctx.dayOf()
  const areas = await allAreas(ctx)
  const tasks = await boardTasks(ctx, today)
  const running = await runningRow(ctx)
  const todaySessions = await sessionsOn(ctx, today)
  const day = await dayRow(ctx, today)
  const settings = await getSettings(ctx)

  // When each area's last work block today ended (the running one counts as now).
  const lastToday = new Map<string, string>()
  const now = ctx.now().toISOString()
  let justWorked: string | null = null
  for (const s of todaySessions) {
    if (s.kind !== 'work') continue
    const key = s.areaId ?? ANYWHERE
    const end = s.endedAt ?? now
    if ((lastToday.get(key) ?? '') < end) lastToday.set(key, end)
    justWorked = key
  }
  if (running?.kind === 'work') justWorked = running.areaId ?? ANYWHERE

  const input = {
    tasks,
    today,
    areas: areas.map((a) => a.id),
    lastToday,
    justWorked,
    exclude: new Set(running?.taskId == null ? [] : [running.taskId]),
  }
  const closed = day?.closedAt != null && opts.reopening !== true
  const picks = closed ? [] : pickNext(input)
  const runningTask = tasks.find((t) => t.id === running?.taskId && onToday(t, today))
  const order = [
    ...(runningTask === undefined ? [] : [runningTask.id]),
    ...pickNext({ ...input, limit: Infinity }),
  ]
  return { today, areas, tasks, picks, order, running, todaySessions, day, settings }
}

/** The first pick as a task row, if any. */
export async function firstPick(
  ctx: PluginContext,
  opts: { reopening?: boolean } = {},
): Promise<TaskRow | undefined> {
  return pickedRows(await rotationState(ctx, opts))[0]
}

/** The picks as task rows. */
export const pickedRows = (state: RotationState): TaskRow[] =>
  state.picks.flatMap((id) => state.tasks.filter((t) => t.id === id))

/** The shape view of a state: its day, areas and default block. */
export const stateView = (state: RotationState): TaskView =>
  viewOf(state.today, state.areas, state.settings)

const byCreated = (a: TaskRow, b: TaskRow) =>
  a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? -1 : 1
const byDay = (a: TaskRow, b: TaskRow) =>
  (a.day ?? '') === (b.day ?? '') ? byCreated(a, b) : (a.day ?? '') < (b.day ?? '') ? -1 : 1
const byDone = (a: TaskRow, b: TaskRow) =>
  (a.doneAt ?? '') === (b.doneAt ?? '')
    ? byCreated(a, b)
    : (a.doneAt ?? '') < (b.doneAt ?? '')
      ? -1
      : 1

/** The board's rows grouped as the owner reads them. */
export interface Grouped {
  /** Planned for today, open, in "what next" order (put off today last). */
  today: TaskRow[]
  /** Open and planned for an earlier day: oldest day first. */
  carried: TaskRow[]
  /** Open and planned for a day to come: by day. */
  ahead: TaskRow[]
  /** Open on no day: oldest first. */
  backlog: TaskRow[]
  /** Done today, latest last. */
  done: TaskRow[]
}

export function grouped(state: RotationState): Grouped {
  const { today } = state
  const rank = new Map(state.order.map((id, i) => [id, i]))
  const open = state.tasks.filter((t) => t.status === 'open')
  const at = (t: TaskRow) => rank.get(t.id) ?? Number.MAX_SAFE_INTEGER
  return {
    today: open.filter((t) => t.day === today).sort((a, b) => at(a) - at(b) || byCreated(a, b)),
    carried: open.filter((t) => isCarried(t, today)).sort(byDay),
    ahead: open.filter((t) => t.day !== null && t.day > today).sort(byDay),
    backlog: open.filter((t) => t.day === null).sort(byCreated),
    done: state.tasks.filter((t) => t.status === 'done').sort(byDone),
  }
}

/** Today's list as the owner reads it: open first (planned, then carried), then done today. */
export const todayList = (g: Grouped): TaskRow[] => [...g.today, ...g.carried, ...g.done]

/** A task's block length, from its own, its area's or the owner's default. */
export function blockOf(
  task: Pick<TaskRow, 'minutes' | 'areaId'>,
  areas: readonly AreaRow[],
  settings: Settings,
): number {
  const area = areas.find((a) => a.id === task.areaId)
  return blockMinutesFor(task.minutes, area?.minutes, settings.blockMinutes)
}

/** A block's minutes so far: to its end, or while it runs to where it was paused, else to now. */
export const blockMinutes = (s: SessionRow, now: Date): number =>
  minutesBetween(s.startedAt, s.endedAt ?? s.pausedAt ?? now)

export async function loadBoard(
  ctx: PluginContext,
  opts: { finding: boolean } = { finding: true },
): Promise<Board> {
  const state = await rotationState(ctx)
  const now = ctx.now()
  const view = stateView(state)
  const open = new Map<string, number>()
  for (const t of state.tasks) {
    if (t.status === 'open' && t.areaId !== null) open.set(t.areaId, (open.get(t.areaId) ?? 0) + 1)
  }
  const blocks: Board['today']['blocks'] = state.todaySessions.map((s) => ({
    id: s.id,
    kind: s.kind === 'break' ? 'break' : 'work',
    areaId: s.areaId,
    minutes: blockMinutes(s, now),
    outcome: (s.outcome ?? null) as Board['today']['blocks'][number]['outcome'],
  }))
  const work = blocks.filter((b) => b.kind === 'work')
  const g = grouped(state)
  let finding: Board['finding'] = null
  if (opts.finding) {
    try {
      finding = await topFinding(ctx, state.settings)
    } catch (err) {
      // Its name only: a database error's message carries the query's values.
      ctx.log.warn({ error: err instanceof Error ? err.name : 'unknown' }, 'finding failed')
    }
  }
  return {
    at: now.toISOString(),
    day: state.today,
    areas: state.areas.map((a) => toArea(a, open.get(a.id) ?? 0)),
    tasks: [...g.today, ...g.carried, ...g.ahead, ...g.backlog, ...g.done].map((t) =>
      toTask(t, view),
    ),
    rooms: (await roomList(ctx, state.settings.roomQuietDays)).rooms,
    running: state.running === undefined ? null : toSession(state.running),
    next: state.picks,
    today: {
      blocks,
      done: g.done.length,
      focusMinutes: work.reduce((n, b) => n + b.minutes, 0),
      closed: state.day?.closedAt != null,
      full: state.settings.dayCap !== null && work.length >= state.settings.dayCap,
    },
    finding,
    counts: await boardCounts(ctx, {
      today: state.today,
      backlog: g.backlog,
      todayList: todayList(g).length,
      doneToday: g.done.length,
    }),
    settings: state.settings,
    // Its own tables (#1473): nothing above reads them, so no item is a task, a pick or a count.
    daily: await boardDaily(ctx),
  }
}

/**
 * todo.rooms: each room in the owner's order with its numbers and its open tasks, in the board's
 * order (today's list first, then the days to come, then the Backlog); `room` answers one.
 */
export async function loadRooms(
  ctx: PluginContext,
  input: { room?: string | undefined },
): Promise<{ today: string; quietAfterDays: number; rooms: RoomList[] }> {
  const state = await rotationState(ctx)
  const { rows, rooms, quietAfter } = await roomList(ctx, state.settings.roomQuietDays)
  let wanted = rooms
  if (input.room !== undefined) {
    const row = findRoomIn(rows, input.room.trim())
    if (row === undefined) throw unknownRoom()
    wanted = rooms.filter((r) => r.id === row.id)
  }
  const g = grouped(state)
  const open = [...g.today, ...g.carried, ...g.ahead, ...g.backlog]
  const view = stateView(state)
  return {
    today: state.today,
    quietAfterDays: quietAfter,
    rooms: wanted.map((r) => ({
      ...r,
      tasks: open.filter((t) => t.roomId === r.id).map((t) => toTask(t, view)),
    })),
  }
}

/**
 * One day or several in a row, with the Backlog (todo.days). A day to come: the open tasks
 * planned for it. Today: those, the carried ones and the ones done today. A past day: the tasks
 * done on it (its unchecked ones show on today, carried, and nowhere else).
 */
export async function loadDays(
  ctx: PluginContext,
  input: { from?: string | undefined; days?: number | undefined },
): Promise<Days> {
  const state = await rotationState(ctx)
  const { today } = state
  const view = stateView(state)
  const g = grouped(state)
  const count = Math.min(Math.max(Math.round(input.days ?? 1), 1), MAX_DAYS_READ)
  const from = input.from ?? today
  const to = addDays(from, count - 1)
  const past =
    from < today ? await doneBetween(ctx, from, to < today ? to : addDays(today, -1)) : null
  const days: Days['days'] = []
  for (let i = 0; i < count; i++) {
    const day = addDays(from, i)
    const rows =
      day === today
        ? todayList(g)
        : day > today
          ? g.ahead.filter((t) => t.day === day)
          : (past?.get(day) ?? [])
    days.push({ day, tasks: rows.map((t) => toTask(t, view)) })
  }
  return { today, days, backlog: g.backlog.map((t) => toTask(t, view)) }
}
