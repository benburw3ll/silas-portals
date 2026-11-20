// The board and the rotation's picks, assembled from the rows: today's lanes, the next tasks, the
// running block and today's trail. The glance hook reads it too, so it stays a few small queries.
import type { PluginContext } from '@silas/sdk'
import type { Board, Settings } from '../contract.ts'
import { topFinding } from './patterns.ts'
import { ANYWHERE, autoLanes, blockMinutesFor, pickNext } from './rotation.ts'
import { getSettings } from './settings.ts'
import {
  allAreas,
  boardTasks,
  dayRow,
  lastDayBefore,
  ownerLanes,
  rotationTask,
  runningRow,
  sessionsOn,
  toArea,
  toSession,
  toTask,
  type AreaRow,
  type DayRow,
  type SessionRow,
  type TaskRow,
} from './store.ts'
import { minutesBetween } from './time.ts'

export interface RotationState {
  today: string
  areas: AreaRow[]
  /** Open tasks and the ones done today. */
  tasks: TaskRow[]
  lanes: string[]
  lanesBy: 'owner' | 'auto'
  /** The rotation's picks, best first: task ids. */
  picks: string[]
  running: SessionRow | undefined
  todaySessions: SessionRow[]
  day: DayRow | undefined
  settings: Settings
}

/**
 * Everything the rotation weighs today, and its picks: none once the day is closed out, unless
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
  const known = new Set(areas.map((a) => a.id))
  const open = tasks.filter((t) => t.status === 'open').map(rotationTask)

  const picked = (ownerLanes(day) ?? []).filter((id) => known.has(id))
  const lanes =
    picked.length > 0 ? picked : autoLanes(areas, open, await lastDayBefore(ctx, today), today)

  // When each lane's last work block today ended (the running one counts as now).
  const lastToday = new Map<string, string>()
  const now = ctx.now().toISOString()
  let justWorked: string | null = null
  for (const s of todaySessions) {
    if (s.kind !== 'work') continue
    const lane = s.areaId ?? ANYWHERE
    const end = s.endedAt ?? now
    if ((lastToday.get(lane) ?? '') < end) lastToday.set(lane, end)
    justWorked = lane
  }
  if (running?.kind === 'work') justWorked = running.areaId ?? ANYWHERE

  const closed = day?.closedAt != null && opts.reopening !== true
  const picks = closed
    ? []
    : pickNext({
        tasks: open,
        lanes,
        today,
        lastToday,
        justWorked,
        exclude: new Set(running?.taskId == null ? [] : [running.taskId]),
      })
  return {
    today,
    areas,
    tasks,
    lanes,
    lanesBy: picked.length > 0 ? 'owner' : 'auto',
    picks,
    running,
    todaySessions,
    day,
    settings,
  }
}

/** The rotation's first pick as a task row, if any. */
export async function firstPick(
  ctx: PluginContext,
  opts: { reopening?: boolean } = {},
): Promise<TaskRow | undefined> {
  return pickedRows(await rotationState(ctx, opts))[0]
}

/** The picks as task rows. */
export const pickedRows = (state: RotationState): TaskRow[] =>
  state.picks.flatMap((id) => state.tasks.filter((t) => t.id === id))

/** A task's block length, from its own, its area's or the owner's default. */
export function blockOf(
  task: Pick<TaskRow, 'minutes' | 'areaId'>,
  areas: readonly AreaRow[],
  settings: Settings,
): number {
  const area = areas.find((a) => a.id === task.areaId)
  return blockMinutesFor(task.minutes, area?.minutes, settings.blockMinutes)
}

/** A block's minutes so far: to its end, or to now while it runs. */
export const blockMinutes = (s: SessionRow, now: Date): number =>
  minutesBetween(s.startedAt, s.endedAt ?? now)

export async function loadBoard(
  ctx: PluginContext,
  opts: { finding: boolean } = { finding: true },
): Promise<Board> {
  const state = await rotationState(ctx)
  const now = ctx.now()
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
  const done = state.tasks.filter((t) => t.status === 'done').length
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
    tasks: state.tasks.map((t) => toTask(t, state.today)),
    running: state.running === undefined ? null : toSession(state.running),
    next: state.picks,
    lanes: state.lanes,
    lanesBy: state.lanesBy,
    today: {
      blocks,
      done,
      focusMinutes: work.reduce((n, b) => n + b.minutes, 0),
      closed: state.day?.closedAt != null,
      full: state.settings.dayCap !== null && work.length >= state.settings.dayCap,
    },
    finding,
    settings: state.settings,
  }
}
