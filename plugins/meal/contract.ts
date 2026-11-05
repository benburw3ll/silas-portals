// Meal's public contract: what its widget, the assistant and HTTP callers see. No server code
// here, so the widget imports it too. The six tools keep v0.1's names (meal_today … meal_ask) and
// result shapes, so the assistant reads them as before.
import { defineAction, defineEvent } from '@widgetbutler/sdk'
import { z } from 'zod'

export const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const
export const Day = z.enum(DAYS)
export type Day = z.output<typeof Day>

/** The group v0.1 shows pinned items (supplements, medication) under. */
export const PINS = 'Pins'

/** A plan as v0.1 keeps it in data\meal-plan.json: texts, no ids. */
export const LegacyPlan = z.object({
  split: z.array(z.string()),
  groups: z.array(z.object({ name: z.string(), items: z.array(z.string()) })),
  pins: z.array(
    z.object({
      name: z.string(),
      days: z.array(z.string()).optional(),
      everyDays: z.number().optional(),
      start: z.string().optional(),
    }),
  ),
})
export type LegacyPlan = z.output<typeof LegacyPlan>

const Result = z.object({ ok: z.boolean(), result: z.string() })

export const today = defineAction({
  name: 'meal.today',
  description:
    'Coach\'s meal plan: the checklist for the meal day in progress, every food, supplement and medication item with done or not done. Use for "what have I eaten", "what\'s left today", "did I take my meds".',
  input: z.object({}),
  output: z.object({
    ok: z.boolean(),
    day: Day,
    date: z.iso.date(),
    groups: z.array(
      z.object({
        group: z.string(),
        items: z.array(z.object({ id: z.string(), item: z.string(), done: z.boolean() })),
      }),
    ),
  }),
})

export const plan = defineAction({
  name: 'meal.plan',
  description:
    'Meal plan: the whole plan (meal groups with foods and amounts, training split, pinned items such as supplements and medication with their schedule).',
  input: z.object({}),
  output: z.object({ ok: z.boolean(), plan: LegacyPlan }),
})

export const check = defineAction({
  name: 'meal.check',
  description:
    'Meal plan: tick off an item on the meal day in progress ("ate my rice", "had the chicken"). Pass a distinctive part of the item name as it appears in meal_today.',
  input: z.object({ item: z.string().min(1).max(200).describe('Part of the item name') }),
  output: Result,
  mutates: true,
})

export const editPlan = defineAction({
  name: 'meal.edit_plan',
  description:
    'Meal plan: change the meal plan itself with a plain-language edit ("swap chicken for turkey in meal 3"). Uses AI.',
  input: z.object({ change: z.string().min(1).max(1000).describe('The change to make') }),
  output: Result,
  mutates: true,
  timeoutMs: 180_000,
})

export const endDay = defineAction({
  name: 'meal.end_day',
  description:
    'Meal plan: end the meal day in progress and log it, moving to the next day. Only when the owner asks to end or close out the day.',
  input: z.object({}),
  output: Result,
  mutates: true,
})

export const ask = defineAction({
  name: 'meal.ask',
  description:
    "Meal plan AI: analysis of diet adherence over past days (streaks, what gets missed, consistency, trends). Uses AI. For today's checklist use meal_today instead.",
  input: z.object({ question: z.string().min(1).max(1000).describe('The question, in full') }),
  output: z.object({ ok: z.boolean(), answer: z.string() }),
  timeoutMs: 120_000,
})

export const Parity = z.object({
  state: z.enum(['match', 'differs', 'missing']),
  /** Which of v0.1's files differ: "plan", "tracker" or "history". Never values. */
  parts: z.array(z.string()),
  checkedAt: z.iso.datetime(),
})

export const Cell = z.object({
  day: Day,
  /** Whether the item is on that day's list (pins have schedules; foods are every day). */
  due: z.boolean(),
  done: z.boolean(),
})

export const Row = z.object({
  id: z.string(),
  text: z.string(),
  optional: z.boolean(),
  cells: z.array(Cell),
})

export const Dashboard = z.object({
  /** The Monday the week in progress starts on. */
  week: z.iso.date(),
  /** The meal day in progress (it only moves on End day). */
  cur: Day,
  /** Its date. */
  date: z.iso.date(),
  streak: z.number(),
  split: z.array(z.object({ name: z.string(), on: z.boolean() })),
  groups: z.array(z.object({ name: z.string(), pins: z.boolean(), rows: z.array(Row) })),
  /** Logged days so far, for the Ask panel. */
  loggedDays: z.number(),
  editing: z.boolean(),
  mode: z.enum(['shadow', 'write']),
  parity: Parity.nullable(),
  updatedAt: z.iso.datetime(),
})
export type Dashboard = z.output<typeof Dashboard>

export const dashboard = defineAction({
  name: 'meal.dashboard',
  description: 'Everything the meal widget shows: the week grid, the split, the streak.',
  input: z.object({}),
  output: Dashboard,
  tool: false,
})

export const toggle = defineAction({
  name: 'meal.toggle',
  description: 'Ticks or unticks one item on one day of the week in progress, from the widget.',
  input: z.object({ day: Day, id: z.string().min(1).max(200), done: z.boolean() }),
  output: Dashboard,
  mutates: true,
  tool: false,
})

export const split = defineAction({
  name: 'meal.split',
  description: 'Switches one training split chip, or clears them all, from the widget.',
  input: z.object({
    name: z.string().min(1).max(200).optional(),
    reset: z.boolean().default(false),
  }),
  output: Dashboard,
  mutates: true,
  tool: false,
})

export const move = defineAction({
  name: 'meal.move',
  description: 'Moves a food to another meal, from the widget; its ticks go with it.',
  input: z.object({ id: z.string().min(1).max(200), to: z.string().min(1).max(200) }),
  output: Dashboard,
  mutates: true,
  tool: false,
})

export const importPdf = defineAction({
  name: 'meal.import_pdf',
  description: "Reads a new plan from the coach's PDF with AI, from the widget.",
  input: z.object({
    /** The PDF, base64 without a data: prefix; at most 10 MB. */
    pdf: z.base64().max(Math.ceil((10 * 1024 * 1024) / 3) * 4),
  }),
  output: Dashboard,
  mutates: true,
  tool: false,
  timeoutMs: 240_000,
})

export const updated = defineEvent({
  topic: 'meal.updated',
  description: 'Sent when the plan or the week changes.',
  payload: z.object({ at: z.iso.datetime() }),
})
