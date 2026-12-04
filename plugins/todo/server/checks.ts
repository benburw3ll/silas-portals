// What an automation may ask To-do about now (ADR-0088, #1416): the open tasks as choices by their
// chore id, whether one task is due today, and today's list in numbers. Reads only, from To-do's
// own table, with no AI; a task it doesn't know is an answer, never an error. Logs hold nothing
// here: these run on a rule's every check.
import type { PluginContext } from '@silas/sdk'
import { and, eq, gte, isNull, or } from 'drizzle-orm'
import { MAX_TASK_CHOICES } from '../contract.ts'
import { isCarried, onToday } from './rotation.ts'
import { tasks } from './schema.ts'
import { boardTasks, choreOf, openTasks, repeats, type TaskRow } from './store.ts'
import { addDays } from './time.ts'

/** Repeating chores first, then by the day planned (the Backlog last); else as they were. */
function choiceOrder(a: TaskRow, b: TaskRow): number {
  const chore = Number(repeats(b)) - Number(repeats(a))
  if (chore !== 0) return chore
  if (a.day === b.day) return 0
  if (a.day === null) return 1
  if (b.day === null) return -1
  return a.day < b.day ? -1 : 1
}

/** todo.tasks: one choice per open task, by chore id, so a chore's copies are one choice. */
export async function taskChoiceList(
  ctx: PluginContext,
): Promise<{ choices: { id: string; label: string }[] }> {
  // Oldest first, and the sort keeps that order within a tier.
  const open = [...(await openTasks(ctx))].sort(choiceOrder)
  const seen = new Set<string>()
  const choices: { id: string; label: string }[] = []
  for (const t of open) {
    const id = choreOf(t)
    if (seen.has(id)) continue
    seen.add(id)
    choices.push({ id, label: t.title })
    if (choices.length >= MAX_TASK_CHOICES) break
  }
  return { choices }
}

/**
 * todo.taskDue: one chore's open copies and its copies done since yesterday in UTC (a day in any
 * zone starts within a day of its UTC midnight). A row from before chore ids answers by its id.
 */
export async function taskDueNow(
  ctx: PluginContext,
  chore: string,
): Promise<{ known: boolean; due: boolean; doneToday: boolean }> {
  const today = ctx.dayOf()
  const rows = await ctx.db
    .select()
    .from(tasks)
    .where(
      and(
        or(eq(tasks.choreId, chore), and(isNull(tasks.choreId), eq(tasks.id, chore))),
        or(eq(tasks.status, 'open'), gte(tasks.doneAt, `${addDays(today, -1)}T00:00:00.000Z`)),
      ),
    )
  const open = rows.filter((r) => r.status === 'open')
  const doneToday = rows.some(
    (r) => r.status === 'done' && r.doneAt !== null && ctx.dayOf(new Date(r.doneAt)) === today,
  )
  return {
    known: open.length > 0 || doneToday,
    due: open.some((r) => onToday(r, today)),
    doneToday,
  }
}

/** todo.today: the open tasks on today's list, the carried among them, and the done today. */
export async function todayNumbers(
  ctx: PluginContext,
): Promise<{ open: number; done: number; carried: number }> {
  const today = ctx.dayOf()
  let open = 0
  let carried = 0
  let done = 0
  for (const t of await boardTasks(ctx, today)) {
    if (t.status === 'done') done++
    else if (onToday(t, today)) {
      open++
      if (isCarried(t, today)) carried++
    }
  }
  return { open, done, carried }
}
