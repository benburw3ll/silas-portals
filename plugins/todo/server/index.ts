// To-do on the server: an ADHD-friendly list with colour-coded areas, every open task on a day or
// in the Backlog (ADR-0055), a timer on any of them, a room's photo kept with its room and turned
// into a list worked out with Silas (ADR-0057), and patterns.
// - store.ts keeps the rows, rotation.ts orders what is next on today's list, board.ts assembles
//   the board and the days, timers.ts runs the blocks and the todo.tick job, alerts.ts says when
//   time is up, telegram.ts is /todo and the photo claim. Carry-over is a view: no job writes it.
// - photo.ts, insights.ts, patterns.ts and notes.ts are the AI and the patterns: Claude is called
//   only from the widget's buttons and a photo sent to the bot, never from a Silas tool (#138).
//   room-photos.ts keeps a room's photos (ctx.blobs) and suggestions.ts the list made of one,
//   which Silas changes and adds with tools that call no AI.
// - review.ts looks the list over (no AI): todo.review for Silas and the body, and the weekly line.
// - shopping.ts is the shopping list (#980): things to buy, in their own table, never tasks;
//   prices.ts reads each line's cheapest price from Deals (#983).
// - daily-list.ts is the Daily list (#1473): things done every day, ticked once a Daily day (it
//   turns at 04:00), in their own tables, never tasks; its goalMet answers the todo.daily nudge,
//   whose goals (the owner's light rules) are its items (#1475).
// Everything comes from ctx; logs carry ids and counts, never titles or notes.
import {
  ActionError,
  defineJob,
  defineListener,
  definePlugin,
  FREE_LINE_VIEW,
  implement,
  READY,
  type GlanceHook,
  type PluginContext,
  uuidv7,
} from '@silas/sdk'
import { eq } from 'drizzle-orm'
import {
  add,
  added,
  addMany,
  areas,
  askInsights,
  board,
  closeDay,
  daily,
  dailyDone,
  dailyDue,
  dailyItems,
  dailyRemove,
  dailySet,
  dailyTick,
  days,
  done,
  extend,
  forget,
  fromPhoto,
  lookAtRoomPhoto,
  history,
  insights,
  itemBought,
  MAX_BLOCK_MINUTES,
  MAX_SPLIT_STEPS,
  muteFinding,
  next,
  notes,
  patterns,
  pause,
  plan,
  remember,
  resume,
  remove,
  placeRoomPhoto,
  removeArea,
  removeRoomPhoto,
  renameRoom,
  reopen,
  review,
  roomPhoto,
  roomPhotos,
  rooms,
  setArea,
  setRooms,
  setSettings,
  settle,
  shopAdd,
  shopBought,
  shopLookUp,
  shopping,
  shopPrices,
  shopRemove,
  shrink,
  shrinkDraft,
  type SplitStep,
  skip,
  start,
  stop,
  suggestion,
  suggestionAdd,
  suggestionEdit,
  takeBreak,
  taskChoices,
  taskDone,
  taskDue,
  timerEnded,
  timerStarted,
  timeUp,
  todayCounts,
  update,
  updated,
} from '../contract.ts'
import { lineGlance, nowGlance, NOW_VIEW } from '../glance.ts'
import { manifest } from '../manifest.ts'
import { nextUpAlert, timeUpAlert } from './alerts.ts'
import { loadBoard, loadDays, loadRooms, pickedRows, rotationState, stateView } from './board.ts'
import { taskChoiceList, taskDueNow, todayNumbers } from './checks.ts'
import { dailyLine } from './daily.ts'
import {
  dailyChoices,
  dailyDueNow,
  dailyGoalMet,
  dailyList,
  dailyTitles,
  isDailyTitle,
  removeDaily,
  setDaily,
  tickDaily,
} from './daily-list.ts'
import {
  dailyRemoveWords,
  dailySetWords,
  dailyTickWords,
  forgetWords,
  removeAreaWords,
  renameRoomWords,
  setAreaWords,
  settleWords,
  shopBoughtWords,
  shopRemoveWords,
} from './describe.ts'
import {
  cueQuietRoom,
  nudgeText,
  renameRoom as saveRoomName,
  setRooms as saveRooms,
} from './rooms.ts'
import { loadHistory } from './history.ts'
import { askForInsights, latestInsights, shrinkSteps } from './insights.ts'
import { addNote, listNotes, removeNote } from './notes.ts'
import { findPatterns } from './patterns.ts'
import { lookUpPrices, shopPrices as priceTheList } from './prices.ts'
import { photoToList } from './photo.ts'
import { listPhotos, lookAtPhoto, photoBytes, placePhoto, removePhoto } from './room-photos.ts'
import { listReviewAlert, reviewList, weeklyReview } from './review.ts'
import { tasks } from './schema.ts'
import { muteKind, updateSettings } from './settings.ts'
import {
  addShopItems,
  openShopCount,
  removeShopItem,
  setBought,
  shoppingList,
  toShopItem,
} from './shopping.ts'
import {
  addedAlready,
  addSuggestion,
  editSuggestion,
  markSuggestionAdded,
  readSuggestion,
} from './suggestions.ts'
import {
  addTask,
  addTasks,
  allAreas,
  allRooms,
  areaList,
  changed,
  changeTask,
  deleteArea,
  dropTask,
  mustTask,
  notOpen,
  openTaskByTitle,
  planTask,
  reopenTask,
  repeats,
  roomIdIn,
  runningRow,
  setArea as saveArea,
  settleCarried,
  skipTask,
  taskById,
  taskView,
  toSession,
  toTask,
  type TaskRow,
} from './store.ts'
import { todoCommand } from './telegram.ts'
import { backfill, catchUp } from './timeline.ts'
import {
  closeDay as closeTheDay,
  endSession,
  extendBlock,
  finishTask,
  pauseBlock,
  resumeBlock,
  startBlock,
  stopBlock,
  takeBreak as breakNow,
  tick,
} from './timers.ts'

/** Tasks added from a widget's or Silas's action (the bot's and a photo's say so). */
const ACTION_SOURCE = 'widget'

/**
 * The shared timeline's quiet days (#105, timeline.ts), from the same 30-second job: once an owner
 * day (and after a restart) the tracked days are brought up to today, so a day with nothing
 * finished reads 0. A failed catch-up is tried again at the next tick; it never stops the timer.
 */
let caughtUpOn: string | null = null
async function tickAndKeep(ctx: PluginContext): Promise<void> {
  await tick(ctx)
  const today = ctx.dayOf(ctx.now())
  if (caughtUpOn !== today && (await catchUp(ctx))) caughtUpOn = today
}

const glance: GlanceHook = async (viewId, ctx) => {
  if (viewId === NOW_VIEW) return nowGlance(await loadBoard(ctx, { finding: false }), ctx.now())
  if (viewId !== FREE_LINE_VIEW) return null
  // The line (#1042, #1315): what is on now or next, else what was done today and what waits in
  // the Backlog, else the open count.
  return lineGlance(await loadBoard(ctx, { finding: false }), ctx.now())
}

/**
 * What a call that names a task by its id would change, in one line: the task's title (#992), so
 * a call that waits for the owner's OK reads as the task and not as an id. Null when the call
 * names no id or the task is gone: the input is then all there is to show.
 */
const byTitle = {
  describe: async ({ id }: { id?: string | undefined }, ctx: PluginContext) =>
    id === undefined ? null : ((await taskById(ctx, id))?.title ?? null),
}

export default definePlugin({
  manifest,
  // Nothing to connect: an empty home is ready (#206).
  status: () => READY,
  knows: {
    dailyLine,
    nudgeText,
    // core's todo.daily nudge asks whether the item its goal is keyed on is done that day (#1475).
    goalMet: dailyGoalMet,
  },
  // The shared timeline (#105, timeline.ts): each tracked day's count of things finished.
  timeline: { backfill },
  glance,
  actions: [
    // Reads
    implement(board, async (_input, ctx) => await loadBoard(ctx)),
    implement(next, async (_input, ctx) => {
      const state = await rotationState(ctx)
      const view = stateView(state)
      return {
        running: state.running === undefined ? null : toSession(state.running),
        next: pickedRows(state).map((t) => toTask(t, view)),
      }
    }),
    implement(days, async (input, ctx) => await loadDays(ctx, input)),
    implement(areas, async (_input, ctx) => await areaList(ctx)),
    implement(patterns, async ({ days }, ctx) => await findPatterns(ctx, days)),
    implement(history, async ({ limit, status }, ctx) => await loadHistory(ctx, limit, status)),
    implement(review, async (_input, ctx) => await reviewList(ctx)),
    implement(notes, async (_input, ctx) => await listNotes(ctx)),
    implement(insights, async (_input, ctx) => await latestInsights(ctx)),
    implement(shopping, async (_input, ctx) => await shoppingList(ctx)),
    implement(shopPrices, async (_input, ctx) => await priceTheList(ctx)),

    // What an automation may ask about now (#1416): the choices and the two checks
    implement(taskChoices, async (_input, ctx) => await taskChoiceList(ctx)),
    implement(taskDue, async ({ task }, ctx) => await taskDueNow(ctx, task)),
    implement(todayCounts, async (_input, ctx) => await todayNumbers(ctx)),

    // Tasks
    // A title an open task already has adds nothing: that task comes back, marked (#1095).
    implement(add, async (input, ctx) => {
      const { task, already } = await addTask(ctx, input, ACTION_SOURCE)
      return { ...toTask(task, await taskView(ctx)), already }
    }),
    implement(addMany, async ({ tasks: list, day, room, suggestion }, ctx) => {
      const out = await addTasks(
        ctx,
        list.map((t) => ({
          ...t,
          ...(day === undefined ? {} : { day }),
          ...(room === undefined ? {} : { room }),
        })),
        suggestion === undefined ? ACTION_SOURCE : 'photo',
      )
      if (suggestion !== undefined) await markSuggestionAdded(ctx, suggestion)
      const view = await taskView(ctx)
      return {
        added: out.added.map((r) => toTask(r, view)),
        already: out.already.map((r) => toTask(r, view)),
      }
    }),
    implement(
      update,
      async ({ id, ...patch }, ctx) =>
        toTask(await changeTask(ctx, id, patch), await taskView(ctx)),
      byTitle,
    ),
    implement(
      done,
      async ({ id, title }, ctx) => {
        const { task, repeat } = await finishTask(ctx, await taskIdOf(ctx, id, title))
        const view = await taskView(ctx)
        return { task: toTask(task, view), repeat: repeat === null ? null : toTask(repeat, view) }
      },
      byTitle,
    ),
    implement(
      reopen,
      async ({ id }, ctx) => toTask(await reopenTask(ctx, id), await taskView(ctx)),
      byTitle,
    ),
    // Also answers by its old name, todo.snooze: an old `until` is not read, so it means tomorrow.
    implement(
      plan,
      async ({ id, day }, ctx) => toTask(await planTask(ctx, id, day), await taskView(ctx)),
      byTitle,
    ),
    implement(
      settle,
      async ({ choice, ids }, ctx) => ({ settled: await settleCarried(ctx, choice, ids) }),
      settleWords,
    ),
    implement(
      skip,
      async ({ id }, ctx) => {
        const task = await skipTask(ctx, id)
        const state = await rotationState(ctx)
        const view = stateView(state)
        const pick = pickedRows(state).find((t) => t.id !== id)
        return {
          task: toTask(task, view),
          next: pick === undefined ? null : toTask(pick, view),
        }
      },
      byTitle,
    ),
    implement(
      remove,
      async ({ id }, ctx) => {
        // Its block, if it runs, just stops. The task is kept as dropped (store.ts).
        const running = await runningRow(ctx)
        if (running?.taskId === id) await endSession(ctx, running, 'stopped')
        return { removed: await dropTask(ctx, id) }
      },
      byTitle,
    ),

    // The shopping list: never tasks
    implement(shopAdd, async ({ items: list, via }, ctx) => ({
      added: (await addShopItems(ctx, list, via ?? 'silas')).map(toShopItem),
    })),
    implement(
      shopBought,
      async ({ bought, ...ref }, ctx) => ({
        ...toShopItem(await setBought(ctx, ref, bought)),
        left: await openShopCount(ctx),
      }),
      shopBoughtWords,
    ),
    implement(
      shopRemove,
      async (ref, ctx) => ({
        removed: await removeShopItem(ctx, ref),
        left: await openShopCount(ctx),
      }),
      shopRemoveWords,
    ),
    implement(shopLookUp, async (_input, ctx) => await lookUpPrices(ctx)),

    // The Daily list (#1473): never tasks
    implement(daily, async (_input, ctx) => await dailyList(ctx)),
    implement(
      dailyTick,
      async ({ item, done: ticked }, ctx) => await tickDaily(ctx, item, ticked),
      dailyTickWords,
    ),
    implement(
      dailySet,
      async ({ item, title }, ctx) => await setDaily(ctx, item, title),
      dailySetWords,
    ),
    implement(dailyRemove, async ({ item }, ctx) => await removeDaily(ctx, item), dailyRemoveWords),
    implement(dailyItems, async (_input, ctx) => await dailyChoices(ctx)),
    implement(dailyDue, async ({ item }, ctx) => await dailyDueNow(ctx, item)),

    // Areas
    implement(setArea, async (input, ctx) => await saveArea(ctx, input), setAreaWords),
    implement(
      removeArea,
      async ({ area }, ctx) => ({ removed: await deleteArea(ctx, area) }),
      removeAreaWords,
    ),

    // Rooms (ADR-0055, point 8): the owner's list, set once
    implement(rooms, async (input, ctx) => await loadRooms(ctx, input)),
    implement(setRooms, async ({ rooms: names }, ctx) => ({ rooms: await saveRooms(ctx, names) })),
    implement(
      renameRoom,
      async ({ room, name }, ctx) => await saveRoomName(ctx, room, name),
      renameRoomWords,
    ),

    // A room's photos and the list made of one (ADR-0057): none of these calls Claude
    implement(suggestion, async ({ id }, ctx) => ({ suggestion: await readSuggestion(ctx, id) })),
    implement(suggestionEdit, async (input, ctx) => await editSuggestion(ctx, input)),
    implement(suggestionAdd, async (input, ctx) => {
      const out = await addSuggestion(ctx, input)
      // A second call adds nothing, and says so.
      if (out.again) throw addedAlready()
      const view = await taskView(ctx)
      return {
        added: out.added.map((r) => toTask(r, view)),
        already: out.already.map((r) => toTask(r, view)),
      }
    }),
    implement(roomPhotos, async (input, ctx) => await listPhotos(ctx, input)),
    // One kept photo back in front of Silas (ADR-0098): data only, so #138 holds.
    implement(lookAtRoomPhoto, async (input, ctx) => await lookAtPhoto(ctx, input)),
    implement(roomPhoto, async ({ id }, ctx) => await photoBytes(ctx, id)),
    implement(placeRoomPhoto, async ({ id, room }, ctx) => await placePhoto(ctx, id, room)),
    implement(removeRoomPhoto, async ({ id }, ctx) => ({ removed: await removePhoto(ctx, id) })),

    // Timers and the day
    implement(
      start,
      async (input, ctx) => toSession(await startBlock(ctx, { ...input, source: ACTION_SOURCE })),
      byTitle,
    ),
    implement(takeBreak, async ({ minutes }, ctx) => toSession(await breakNow(ctx, minutes))),
    implement(stop, async ({ outcome }, ctx) => {
      const { ended, next: pick } = await stopBlock(ctx, outcome)
      return {
        ended: ended === null ? null : toSession(ended),
        next: pick === undefined ? null : toTask(pick, await taskView(ctx)),
      }
    }),
    implement(pause, async (_input, ctx) => toSession(await pauseBlock(ctx))),
    implement(resume, async (_input, ctx) => toSession(await resumeBlock(ctx))),
    implement(extend, async ({ minutes }, ctx) => toSession(await extendBlock(ctx, minutes))),
    implement(closeDay, async (_input, ctx) => await closeTheDay(ctx)),
    implement(muteFinding, async ({ kind }, ctx) => {
      const saved = await muteKind(ctx, kind)
      changed(ctx)
      return saved
    }),
    implement(setSettings, async (patch, ctx) => {
      const saved = await updateSettings(ctx, patch)
      changed(ctx)
      return saved
    }),

    // Memory
    implement(remember, async ({ text }, ctx) => await addNote(ctx, text, 'silas')),
    implement(forget, async ({ id }, ctx) => ({ removed: await removeNote(ctx, id) }), forgetWords),

    // The widget's AI buttons (tool: false)
    // The photo is kept first, in the room picked (a name not a room is refused, never made),
    // whatever Claude does; a refusal from the AI call then goes through to the widget.
    implement(fromPhoto, async ({ image, question, room }, ctx) => {
      const roomId = room === undefined ? null : roomIdIn(await allRooms(ctx), room)
      const out = await photoToList(ctx, {
        data: Buffer.from(image, 'base64'),
        question,
        source: 'widget',
        roomId,
      })
      if (out.advice !== null) return out.advice
      throw out.error instanceof Error ? out.error : new Error('the photo list failed')
    }),
    implement(shrinkDraft, async ({ id }, ctx) => ({ steps: await draftSteps(ctx, id) })),
    implement(shrink, async ({ id, steps }, ctx) => await shrinkTask(ctx, id, steps)),
    implement(askInsights, async (_input, ctx) => await askForInsights(ctx)),
  ],
  events: [updated, added, taskDone, timerStarted, timeUp, timerEnded, itemBought, dailyDone],
  alerts: [timeUpAlert, nextUpAlert, listReviewAlert],
  listeners: [
    defineListener({
      topic: 'deals.huntDone',
      description:
        "Reads the shopping list's prices again when a Deals look-up ends: it only sends todo.updated.",
      run: (_event, ctx) => {
        changed(ctx)
      },
    }),
  ],
  jobs: [
    defineJob({
      name: 'todo.tick',
      description:
        "Every 30 seconds: says when a running timer's time is up, checks in ten minutes past it, and ends a block left running past twice its plan. Once a day it also writes the quiet days' done count (0) on the shared timeline.",
      schedule: '*/30 * * * * *',
      // A missed tick is caught by the next: the rows say what is due.
      catchUp: false,
      quiet: true,
      run: tickAndKeep,
    }),
    defineJob({
      name: 'todo.weeklyReview',
      description:
        'Sunday at 18:00: sends the one or two things that stand out about the list, as the alert todo.listReview. Does nothing while that alert is off, or when nothing stands out.',
      schedule: '0 18 * * 0',
      run: weeklyReview,
    }),
    defineJob({
      name: 'todo.quietRooms',
      description:
        "Daily at 10:00: starts the nudge todo.quietRoom (it ships off) for the quietest room with nothing done in it for the owner's roomQuietDays: one room a day at most, each room once until a task is done in it. No AI.",
      schedule: '0 10 * * *',
      run: cueQuietRoom,
    }),
  ],
  commands: [todoCommand],
  // A message naming one of the owner's areas, rooms or Daily items gets To-do's tools (#140):
  // "did Item A" ticks a Daily item (#1473).
  terms: async (ctx) => [
    ...(await allAreas(ctx)).map((a) => a.name),
    ...(await allRooms(ctx)).map((r) => r.name),
    ...(await dailyTitles(ctx)),
  ],
  migrations: new URL('../migrations/', import.meta.url),
})

/** A task named by its id, or by the title of an open task. */
async function taskIdOf(
  ctx: PluginContext,
  id: string | undefined,
  title: string | undefined,
): Promise<string> {
  if (id !== undefined) return id
  if (title === undefined) {
    throw new ActionError('bad_request', 'Say which task: its id or its title.', 400)
  }
  const row = await openTaskByTitle(ctx, title)
  if (row === undefined && (await isDailyTitle(ctx, title))) {
    throw new ActionError(
      'daily_item',
      `"${title.trim()}" is on the Daily list, not a task: tick it with todo_dailyTick.`,
      409,
    )
  }
  if (row === undefined) {
    throw new ActionError('not_found', `No open task called "${title.trim()}".`, 404)
  }
  return row.id
}

// Per core process: the tasks being drafted or split now, so a second press while Claude is asked
// neither spends a second call nor adds the steps twice.
const shrinking = new Set<string>()

/** Runs `work` for task `id` unless a draft or split of it is running already. */
async function oneAtATime<T>(id: string, work: () => Promise<T>): Promise<T> {
  if (shrinking.has(id)) throw new ActionError('busy', 'Already splitting that task.', 409)
  shrinking.add(id)
  try {
    return await work()
  } finally {
    shrinking.delete(id)
  }
}

/**
 * The task Shrink may split: an open one-off. A repeating chore is refused, before Claude is asked:
 * its steps don't repeat, so the chore would never come back.
 */
async function shrinkable(ctx: PluginContext, id: string): Promise<TaskRow> {
  const task = await mustTask(ctx, id)
  if (task.status !== 'open') throw notOpen()
  if (repeats(task)) {
    throw new ActionError(
      'repeats',
      'Shrink a one-off task; a repeating chore keeps its repeat.',
      409,
    )
  }
  return task
}

/** Claude's small steps for an open task, for the owner's review. Writes nothing. */
async function askSteps(ctx: PluginContext, task: TaskRow): Promise<SplitStep[]> {
  const areaName = (await allAreas(ctx)).find((a) => a.id === task.areaId)?.name ?? null
  return await shrinkSteps(ctx, toTask(task, await taskView(ctx)), areaName)
}

const draftSteps = (ctx: PluginContext, id: string): Promise<SplitStep[]> =>
  oneAtATime(id, async () => await askSteps(ctx, await shrinkable(ctx, id)))

/**
 * "Shrink it", on an open one-off task: the owner's steps from the review, or Claude's (asked
 * first, so a refusal writes nothing), added in the task's area and on its day (or in the
 * Backlog) in its place, and the original deleted, in one batch. A task done or dropped while
 * Claude was asked is left as it is.
 */
const shrinkTask = (ctx: PluginContext, id: string, given?: readonly SplitStep[]) =>
  oneAtATime(id, async () => await splitTask(ctx, id, given))

async function splitTask(ctx: PluginContext, id: string, given?: readonly SplitStep[]) {
  let task = await shrinkable(ctx, id)
  const view = await taskView(ctx)
  const steps = given ?? (await askSteps(ctx, task))
  if (steps.length === 0) throw new ActionError('no_steps', 'No smaller steps came back.', 503)
  if (given === undefined) task = await shrinkable(ctx, id)
  const now = ctx.now().getTime()
  const rows: TaskRow[] = steps.slice(0, MAX_SPLIT_STEPS).map((s, i) => {
    const at = new Date(now + i).toISOString()
    const stepId = uuidv7()
    return {
      id: stepId,
      title: s.title.trim().slice(0, 120),
      areaId: task.areaId,
      minutes: Math.min(Math.max(Math.round(s.minutes), 1), MAX_BLOCK_MINUTES),
      note: '',
      repeatDays: null,
      repeatOn: null,
      choreId: stepId,
      day: task.day,
      roomId: task.roomId,
      status: 'open',
      notNowOn: null,
      source: 'widget',
      createdAt: at,
      updatedAt: at,
      doneAt: null,
      droppedAt: null,
    }
  })
  await ctx.db.batch([
    ctx.db.delete(tasks).where(eq(tasks.id, task.id)),
    ...rows.map((r) => ctx.db.insert(tasks).values(r)),
  ])
  const at = ctx.now().toISOString()
  for (const r of rows) ctx.emit(added, { taskId: r.id, areaId: r.areaId, at })
  ctx.log.info({ task: task.id, steps: rows.length }, 'task shrunk')
  changed(ctx)
  return { steps: rows.map((r) => toTask(r, view)), removed: task.id }
}
