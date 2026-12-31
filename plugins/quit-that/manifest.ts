import { defineManifest, defineMaster, SDK_API_VERSION, type MasterNudge } from '@silas/sdk'

/**
 * The cue before a habit's usual hours (#514), started by the quit-that.cues job with the key
 * "<habit id>/<hour>" and resolved by a check-in on that habit. A master's nudge has one ladder,
 * so each ladder the habit's settings offer is its own nudge, both shipped off. The text names no
 * habit.
 */
const before = {
  description: "A cue a quarter of an hour before a habit's usual hours, ended by a check-in.",
  text: 'Your usual time is coming up. A check-in first?',
  resolveOn: { topic: 'quit-that.checkedIn', key: 'habitId' },
  window: 60,
} satisfies Partial<MasterNudge>

/** Every action that reads the sober counters' tables. */
const SOBER_ACTIONS = [
  'quit-that.sober',
  'quit-that.soberBoard',
  'quit-that.startSober',
  'quit-that.setSoberDate',
  'quit-that.resetSober',
  'quit-that.answerSober',
  'quit-that.undoSoberReset',
  'quit-that.renameSober',
  'quit-that.archiveSober',
]

export const manifest = defineManifest({
  id: 'quit-that',
  name: 'Quit That',
  version: '0.1.0',
  description:
    'Habits to quit or cut down on: check in before each one, with a step-down daily limit and the benefits of waiting.',
  apiVersion: SDK_API_VERSION,
  // Wide: the graphs board, 900 px.
  sizes: { compact: { width: 380 }, wide: { width: 940, height: 800 }, tile: 1 },
  // The console tile: the sober counter's card (its clock, the next milestone, its numbers, and
  // the day after a reset its question), and a line of the portal's own that says the same.
  scene: {
    glyph: 'chain',
    glance: [
      { id: 'sober', label: 'Sober counter', shape: 'card' },
      { id: 'line', label: 'At a glance', shape: 'line' },
    ],
  },
  keywords: [
    'habit',
    'quit',
    'craving',
    'urge',
    'cut down',
    'check in',
    'sober',
    'sobriety',
    'relapse',
    'relapsed',
    'slipped',
  ],
  // The portal master (ADR-0025): no goals; the cue before the usual hours as two nudges that ship
  // off (#514); reads are auto and writes ask, until the owner says otherwise, so
  // quit-that.startCheckIn needs the owner's Auto for a one-press check-in.
  master: defineMaster({
    // The data catalog (#106): the habits being quit, what they are had as, every use and urge,
    // and the research behind the benefits of waiting are habits: all health.
    knows: {
      data: [
        {
          name: 'quit_that_habits',
          kind: 'table',
          about:
            'Habits being quit or cut down: name, step-down plan, limits, waking day and benefits',
          granularity: 'latest',
          class: 'health',
          readBy: [
            'quit-that.habits',
            'quit-that.checkIn',
            'quit-that.log',
            'quit-that.history',
            'quit-that.addHabit',
            'quit-that.updateHabit',
            'quit-that.habitChoices',
            'quit-that.series',
            'quit-that.dashboard',
            'quit-that.today',
          ],
        },
        {
          name: 'quit_that_entries',
          kind: 'table',
          about: 'Each use had or urge waited out, with its time, day, amount, product and size',
          granularity: 'moment',
          class: 'health',
          readBy: [
            'quit-that.products',
            'quit-that.updateProduct',
            'quit-that.catalog',
            'quit-that.restoreProduct',
            'quit-that.habits',
            'quit-that.checkIn',
            'quit-that.log',
            'quit-that.history',
            'quit-that.undo',
            'quit-that.series',
            'quit-that.freshTake',
            'quit-that.dashboard',
            'quit-that.today',
          ],
        },
        {
          name: 'quit_that_products',
          kind: 'table',
          about:
            'What each habit is had as: products with their sizes, dose or potency, effects notes and where a figure came from',
          granularity: 'latest',
          class: 'health',
          readBy: [
            'quit-that.products',
            'quit-that.addProduct',
            'quit-that.updateProduct',
            'quit-that.archiveProduct',
            'quit-that.catalog',
            'quit-that.restoreProduct',
            'quit-that.habits',
            'quit-that.checkIn',
            'quit-that.log',
            'quit-that.history',
            'quit-that.addHabit',
            'quit-that.updateHabit',
            'quit-that.series',
            'quit-that.dashboard',
          ],
        },
        {
          name: 'quit_that_lookups',
          kind: 'table',
          about:
            "Doses waiting for the owner's OK: a new size scaled or a product looked up, with its source",
          granularity: 'moment',
          class: 'health',
          readBy: [
            'quit-that.logDose',
            'quit-that.settleDose',
            'quit-that.habits',
            'quit-that.dashboard',
          ],
        },
        {
          name: 'quit_that_evidence',
          kind: 'table',
          about:
            'Researched findings on the benefits of waiting, each with its source and review state',
          granularity: 'latest',
          class: 'health',
          readBy: ['quit-that.checkIn', 'quit-that.evidence', 'quit-that.dashboard'],
        },
        {
          name: 'quit_that_sober_counters',
          kind: 'table',
          about: 'The sober counters: what each is called and the order they show in',
          granularity: 'latest',
          class: 'health',
          readBy: SOBER_ACTIONS,
        },
        {
          name: 'quit_that_sober_streaks',
          kind: 'table',
          about:
            'Every sober streak: its sober date, the reset that ended it, and whether the day-after question is answered',
          granularity: 'moment',
          class: 'health',
          readBy: SOBER_ACTIONS,
        },
        // The shared timeline (#105, ADR-0086): numbers per habit, by its id, never its name.
        {
          name: 'quit-that.uses',
          kind: 'metric',
          about: "A habit's uses each day it is tracked, 0 on a quiet day, by the habit's id",
          unit: 'count',
          granularity: 'day',
          class: 'health',
          readBy: [],
          notice: { label: 'uses', role: 'both', better: 'lower' },
        },
        {
          name: 'quit-that.waits',
          kind: 'metric',
          about:
            "Urges waited out each day a habit is tracked, 0 on a quiet day, by the habit's id",
          unit: 'count',
          granularity: 'day',
          class: 'health',
          readBy: [],
        },
        {
          name: 'quit-that.limit',
          kind: 'metric',
          about: "The step-down plan's daily limit of uses, on each tracked day it gives one",
          unit: 'count',
          granularity: 'day',
          class: 'health',
          readBy: [],
        },
        {
          name: 'quit-that.dose',
          kind: 'metric',
          about:
            "The day's logged dose of a habit counted in a mass unit, 0 on a quiet day, by its id",
          unit: 'kg',
          granularity: 'day',
          class: 'health',
          readBy: [],
        },
        {
          name: 'quit-that.had',
          kind: 'event',
          about: "A use had, at its time, by the habit's id",
          unit: 'count',
          granularity: 'moment',
          class: 'health',
          readBy: [],
        },
        {
          name: 'quit-that.waited',
          kind: 'event',
          about: "An urge waited out, at its time, by the habit's id",
          unit: 'count',
          granularity: 'moment',
          class: 'health',
          readBy: [],
        },
      ],
    },
    nudges: [
      {
        name: 'quit-that.before',
        title: 'Before the usual time',
        ...before,
        ladder: [{ kind: 'message', afterMinutes: 0 }],
      },
      {
        name: 'quit-that.beforeCue',
        title: 'Before the usual time, with a light',
        ...before,
        ladder: [
          { kind: 'cue', afterMinutes: 0, strength: 'short' },
          { kind: 'message', afterMinutes: 10 },
        ],
      },
    ],
    // Their outcomes count (#146): acted, snoozed, dismissed, ignored or dodged, by day and hour.
    // And a portal used most days that goes quiet gets one question (#513).
    learns: { memory: false, outcomes: ['quit-that.before', 'quit-that.beforeCue'], quiet: true },
  }),
})
