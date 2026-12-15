import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'
import { z } from 'zod'

export const manifest = defineManifest({
  id: 'meal',
  name: 'Meal',
  version: '0.1.0',
  description:
    "A coach's meal plan as a list of foods, the daily checklist, supplement and medication pins, and adherence.",
  apiVersion: SDK_API_VERSION,
  // Wide: the list beside the week, two columns from a 900 px window.
  sizes: { compact: { width: 380 }, wide: { width: 920, height: 800 }, tile: 1 },
  // The orb's dish and the day's next check (#388): plugins/meal/glance.ts builds it. The Fail
  // days tile is a card (ADR-0032) the owner picks for a slot; it fills none by default.
  scene: {
    glyph: 'dish',
    glance: [
      { id: 'next', label: 'Next check', shape: 'due', empty: 'Add your plan in Meal' },
      { id: 'fails', label: 'Fail days', shape: 'card' },
    ],
  },
  keywords: [
    'food',
    'eat',
    'ate',
    'eaten',
    'breakfast',
    'lunch',
    'dinner',
    'snack',
    'diet',
    'supplement',
    'medication',
    'meds',
    'pill',
    'checklist',
    'gym',
    'train',
    'trained',
    'training',
    'workout',
    'lifted',
    'rest day',
    'fail day',
    'cheat day',
    'off plan',
    'extra food',
    'extras',
    'snacked',
    'cheat meal',
    'junk food',
  ],
  // Weight's history and WHOOP's days, for each day's weigh-in and its recovery, strain and sleep
  // on the calendar (the owner's asks, 2026-11-26), through core only; when either portal is off
  // the calendar shows none of its numbers.
  uses: ['weight.history', 'whoop.days'],
  // The portal master (ADR-0025): a reminder time with no goal set and its nudge (#782), and the
  // training question's two times and its nudge, all shipped off; reads are auto and writes ask,
  // until the owner says otherwise.
  // One question when a portal used most days goes quiet (#513).
  master: defineMaster({
    // The data catalog (#106): the plan, its ticks and the days' records are food, supplements
    // and training: all health. The metrics and the moment are the shared timeline's copy of the
    // ended days (#105), by the meal day's date.
    knows: {
      data: [
        {
          name: 'meal.items_due',
          kind: 'metric',
          about: 'Foods and pins due on an ended meal day, optional foods left out',
          unit: 'count',
          granularity: 'day',
          class: 'health',
          readBy: [],
        },
        {
          name: 'meal.items_done',
          kind: 'metric',
          about: 'Of the foods and pins due on an ended meal day, how many were ticked',
          unit: 'count',
          granularity: 'day',
          class: 'health',
          readBy: [],
          notice: { label: 'foods ticked', role: 'both', better: 'higher', of: 'meal.items_due' },
        },
        {
          name: 'meal.perfect',
          kind: 'metric',
          about: 'Whether an ended meal day was perfect: 1 or 0',
          unit: 'count',
          granularity: 'day',
          class: 'health',
          readBy: [],
        },
        {
          name: 'meal.fail_day',
          kind: 'metric',
          about: 'Whether the meal day was counted as a fail day, off the plan: 1 or 0',
          unit: 'count',
          granularity: 'day',
          class: 'health',
          readBy: [],
          notice: { label: 'fail days', role: 'lever', better: 'lower', flag: true },
        },
        {
          name: 'meal.day_ended',
          kind: 'event',
          about: 'A meal day ended, at the time it was ended; no value',
          unit: 'count',
          granularity: 'moment',
          class: 'health',
          readBy: [],
        },
        {
          name: 'meal_plan_versions',
          kind: 'table',
          about:
            'Every meal plan the owner has had: foods, folders, supplements and training split',
          granularity: 'moment',
          class: 'health',
          readBy: [
            'meal.today',
            'meal.plan',
            'meal.check',
            'meal.change_plan',
            'meal.dashboard',
            'meal.today_check',
          ],
        },
        {
          name: 'meal_state',
          kind: 'table',
          about: 'The week and meal day in progress, the split chips and what was trained today',
          granularity: 'latest',
          class: 'health',
          readBy: [
            'meal.today',
            'meal.train',
            'meal.end_day',
            'meal.undo_end_day',
            'meal.clear_week',
            'meal.dashboard',
            'meal.today_check',
          ],
        },
        {
          name: 'meal_checks',
          kind: 'table',
          about: "The week's ticks, one per food and day, with the time of each",
          granularity: 'day',
          class: 'health',
          readBy: [
            'meal.today',
            'meal.check',
            'meal.clear_week',
            'meal.dashboard',
            'meal.today_check',
          ],
        },
        {
          name: 'meal_history',
          kind: 'table',
          about: 'One record per ended meal day: what was ticked, the training, perfect or failed',
          granularity: 'day',
          class: 'health',
          readBy: [
            'meal.history',
            'meal.end_day',
            'meal.undo_end_day',
            'meal.ask',
            'meal.recent',
            'meal.today_check',
          ],
        },
        {
          name: 'meal_perfect',
          kind: 'table',
          about: 'The perfect days the streak counts',
          granularity: 'day',
          class: 'health',
          readBy: ['meal.history', 'meal.dashboard', 'meal.recent'],
        },
        {
          name: 'meal_fail_days',
          kind: 'table',
          about: 'The days the owner counted as off the plan',
          granularity: 'day',
          class: 'health',
          readBy: ['meal.fail_day', 'meal.fail_days', 'meal.recent'],
        },
        {
          name: 'meal_extras',
          kind: 'table',
          about: 'The extra food and cheat meals the owner logged: what, when, why and calories',
          granularity: 'moment',
          class: 'health',
          readBy: [
            'meal.extras',
            'meal.today',
            'meal.add_extra',
            'meal.remove_extra',
            'meal.mark_cheat',
            'meal.recent',
            'meal.today_check',
          ],
        },
        {
          name: 'meal_training',
          kind: 'table',
          about: "A past day's training put right on a day with no record",
          granularity: 'day',
          class: 'health',
          readBy: ['meal.train', 'meal.recent'],
        },
      ],
    },
    wants: z.object({
      remindAt: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
        .nullable()
        .default(null)
        .describe('Say what is still unticked at'),
      remindOptional: z.boolean().default(false).describe('Include optional foods in the reminder'),
      trainingAt: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
        .nullable()
        .default(null)
        .describe("Ask what you trained at, when it isn't logged"),
      trainingAskAfter: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
        .nullable()
        .default(null)
        .describe("From this time, food you log in chat asks if training isn't logged"),
      // Food off the plan on this weekday is the cheat meal: recorded, and never a fail day.
      cheatDay: z
        .enum(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])
        .nullable()
        .default(null)
        .describe('Cheat meal day'),
    }),
    nudges: [
      // The text comes from the portal at send time (knows.nudgeText, #780): the foods and pins
      // still unticked on the run's day; `text` is its fallback. Once at the time set, again 90
      // minutes later while something is still unticked, and the run ends at 120.
      {
        name: 'meal.unticked',
        title: 'Still unticked',
        description:
          "Texts what is still unticked on the day's plan at the time you set; nothing on a complete or ended day.",
        text: "Something on today's plan is still unticked. /meal shows what is left; /check <food> ticks it.",
        startAt: { want: 'remindAt' },
        resolveOn: { topic: 'meal.checked', want: 'remindAt' },
        ladder: [
          { kind: 'message', afterMinutes: 0 },
          { kind: 'message', afterMinutes: 90 },
        ],
        window: 120,
      },
      // The day's training (the owner's ask, 2026-11-22): one message at the time set while
      // nothing is logged for the day; the reply goes to Silas, which logs it with meal.train.
      // The text lists the split's days at send time (knows.nudgeText).
      {
        name: 'meal.training',
        title: 'Training not logged',
        description:
          "Asks which split day you trained, or Rest, at the time you set, when the day's training isn't logged.",
        text: 'Did you train today? Tell me which split day, or Rest, and I will log it.',
        startAt: { want: 'trainingAt' },
        resolveOn: { topic: 'meal.trained', want: 'trainingAt' },
        ladder: [{ kind: 'message', afterMinutes: 0 }],
        window: 120,
      },
    ],
    // Its outcomes count (#146): acted, snoozed, dismissed, ignored or dodged, by day and hour.
    learns: { memory: false, outcomes: ['meal.unticked', 'meal.training'], quiet: true },
  }),
})
