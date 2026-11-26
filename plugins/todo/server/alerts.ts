// To-do's alerts (ADR-0015). Both start on: the owner started the timer, so its end is news they
// asked for. Like every alert, each goes at any hour (ADR-0066).
// - todo.timeUp: a block's time is up (key: the block's id), or ten minutes past it (key:
//   "<id>/over"); Done, +5 min, Stop here. A break's says so, with Start next and Done for today.
// - todo.nextUp: after Done or Stop here on a time-up (key: the ended block's id); Start, a break,
//   or Done for today.
// The presses run with `defer` (timers.ts): core holds its alert queue while a press is answered.
import {
  ActionError,
  defineAlert,
  type AlertAnswer,
  type AlertButton,
  type AlertDef,
  type AlertMessage,
  type AlertPress,
  type PluginContext,
} from '@silas/sdk'
import { blockOf, firstPick } from './board.ts'
import { getSettings } from './settings.ts'
import {
  allAreas,
  completeTask,
  runningRow,
  sessionById,
  type SessionRow,
  type TaskRow,
} from './store.ts'
import { clock, minutesBetween } from './time.ts'
import {
  alertCalls,
  closeDay,
  extendBlock,
  OVER_MINUTES,
  startBlock,
  stopBlock,
  takeBreak,
} from './timers.ts'
import { dot, nextWords, pausedWords, startedText } from './words.ts'

/** What "+5 min" adds. */
export const MORE_MINUTES = 5

const WORK_BUTTONS: AlertButton[][] = [
  [
    { text: 'Done', id: 'done' },
    { text: `+${String(MORE_MINUTES)} min`, id: 'more' },
    { text: 'Stop here', id: 'stop' },
  ],
]
const BREAK_BUTTONS: AlertButton[][] = [
  [
    { text: 'Start next', id: 'start' },
    { text: 'Done for today', id: 'close' },
  ],
]

const GONE: AlertAnswer = { text: 'That timer already ended.', resolve: true }
const DEFER = { defer: true }

export const timeUpAlert: AlertDef = defineAlert({
  name: 'todo.timeUp',
  title: "Time's up",
  description:
    'Sent when a timer the owner started runs out, and once more ten minutes past it, with Done, +5 min and Stop here.',
  defaultOn: true,
  onButton: (press, ctx) => onTimeUp(press, ctx),
})

export const nextUpAlert: AlertDef = defineAlert({
  name: 'todo.nextUp',
  title: 'Next up',
  description:
    'Sent after Done or Stop here on a time-up: start the next task, take a break, or call it a day.',
  defaultOn: true,
  onButton: (press, ctx) => onNextUp(press, ctx),
})

/** The time-up: a work block's, or a break's with the next pick in words. */
export async function timeUpMessage(ctx: PluginContext, row: SessionRow): Promise<AlertMessage> {
  if (row.kind === 'break') {
    const next = await firstPick(ctx)
    const line = next === undefined ? '' : ` Next: **${next.title}**.`
    return { text: `☕ Break's over.${line}`, buttons: BREAK_BUTTONS }
  }
  const n = String(minutesBetween(row.startedAt, row.endsAt))
  return {
    text: `⏰ Time's up on **${row.title}** (${n} min). Done, five more, or stop here?`,
    buttons: WORK_BUTTONS,
  }
}

/** The one check-in ten minutes past the plan. */
export function overMessage(row: SessionRow): AlertMessage {
  return {
    text: `Still on **${row.title}**? ${String(OVER_MINUTES)} min past the plan, which is fine.`,
    buttons: WORK_BUTTONS,
  }
}

/** Raises todo.nextUp for an ended block, once the press is answered. */
async function nextUp(ctx: PluginContext, endedId: string, next: TaskRow | undefined) {
  if (next === undefined) return
  const settings = await getSettings(ctx)
  const areas = await allAreas(ctx)
  const color = areas.find((a) => a.id === next.areaId)?.color
  const minutes = String(blockOf(next, areas, settings))
  const message: AlertMessage = {
    text: `**Next up:** ${dot(color)} ${next.title}, ${minutes} min. Start, a break, or call it a day?`,
    buttons: [
      [
        { text: 'Start', id: 'start' },
        { text: `Break ${String(settings.breakMinutes)} min`, id: 'break' },
      ],
      [{ text: 'Done for today', id: 'close' }],
    ],
  }
  await alertCalls(ctx, DEFER, async () => ctx.alerts.raise(nextUpAlert, endedId, message))
}

async function startNext(ctx: PluginContext): Promise<AlertAnswer> {
  try {
    const row = await startBlock(ctx, { source: 'telegram' }, DEFER)
    return { text: startedText(row, ctx.owner().timeZone), resolve: true }
  } catch (err) {
    if (err instanceof ActionError && err.code === 'nothing_queued') {
      return { text: 'Nothing is left on today. Rest counts too.', resolve: true }
    }
    throw err
  }
}

async function close(ctx: PluginContext): Promise<AlertAnswer> {
  const { line } = await closeDay(ctx, DEFER)
  return { text: `🌙 Done for today. ${line} Rest counts too.`, resolve: true }
}

async function onTimeUp({ key, button }: AlertPress, ctx: PluginContext): Promise<AlertAnswer> {
  const row = await sessionById(ctx, key.split('/')[0] ?? key)
  if (row === undefined) return GONE
  if (row.endedAt !== null) {
    // The block closed itself (ran long) before the press: Done still marks its task done.
    if (button !== 'done' || row.kind !== 'work' || row.taskId === null) return GONE
    try {
      await completeTask(ctx, row.taskId)
    } catch (err) {
      if (err instanceof ActionError) return GONE
      throw err
    }
    return { text: `✅ Done: **${row.title}**.`, resolve: true }
  }
  switch (button) {
    case 'done':
    case 'stop': {
      const { ended, next } = await stopBlock(ctx, button === 'done' ? 'done' : 'stopped', DEFER)
      if (ended === null) return GONE
      if (ended.kind === 'work') await nextUp(ctx, ended.id, next)
      const head =
        button === 'done'
          ? `✅ Done: **${row.title}**.`
          : `Stopped **${row.title}**. Good place to pause.`
      return { text: `${head} ${nextWords(next)}`, resolve: true }
    }
    case 'more': {
      // Resolved, so the next time-up for this block sends again.
      const s = await extendBlock(ctx, MORE_MINUTES, DEFER)
      const then =
        s.pausedAt === null
          ? `I'll ping at ${clock(s.endsAt, ctx.owner().timeZone)}.`
          : 'It is still paused.'
      return {
        text: `+${String(MORE_MINUTES)} min on **${row.title}**. ${then}`,
        resolve: true,
      }
    }
    case 'start':
      return await startNext(ctx)
    case 'close':
      return await close(ctx)
    default:
      return { text: 'That button no longer works.', resolve: true }
  }
}

async function onNextUp({ button }: AlertPress, ctx: PluginContext): Promise<AlertAnswer> {
  const running = await runningRow(ctx)
  if (running !== undefined) {
    const tz = ctx.owner().timeZone
    const when =
      running.pausedAt !== null
        ? pausedWords(running)
        : running.untimed !== 0
          ? `since ${clock(running.startedAt, tz)}`
          : `until ${clock(running.endsAt, tz)}`
    return { text: `Already on **${running.title}**, ${when}.`, resolve: true }
  }
  switch (button) {
    case 'start':
      return await startNext(ctx)
    case 'break': {
      const row = await takeBreak(ctx, undefined, DEFER)
      return { text: startedText(row, ctx.owner().timeZone), resolve: true }
    }
    case 'close':
      return await close(ctx)
    default:
      return { text: 'That button no longer works.', resolve: true }
  }
}
