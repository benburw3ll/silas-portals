// Physique's public contract: what its widget, the assistant and HTTP callers see. No server code
// here, so the widget imports it too. Names are public: once released, renaming an action or
// event needs an alias. Weights are in the owner's unit (the profile's units.weight).
import { ChatPhotos, defineAction, defineEvent } from '@silas/sdk'
import { z } from 'zod'

/** v0.1's six score categories, in its order. */
export const CATEGORIES = [
  'Shoulders/arms',
  'Chest',
  'Back width',
  'Midsection',
  'Grooming',
  'Overall',
] as const

/** Each image sent to Claude is at most this many pixels on its long side, as in v0.1. */
export const AI_IMAGE_EDGE = 1024
/** What "Judge me" sends at most: the check-in's first photos, then the newest references. */
export const MAX_JUDGE_PHOTOS = 6
export const MAX_JUDGE_REFERENCES = 3

/** Minutes the owner has to answer an appearance check when the want is unset (#686). */
export const APPEARANCE_ANSWER_MINUTES = 30

const Unit = z.enum(['kg', 'lb'])

/** A photo day's weight: Weight's weigh-in of that day or the newest of the week before. */
export const WeighInAt = z.object({
  /** The day it was weighed, the owner's: the photo's day or one before it. */
  date: z.string(),
  /** In the owner's unit. */
  weight: z.number(),
})

/** v0.1's checkins.json entry, as the assistant read it through physique_checkins. */
export const CheckinSummary = z.looseObject({
  date: z.string(),
  photos: z.number().int().describe('How many photos; the photos themselves are never sent.'),
  views: z
    .array(z.string())
    .optional()
    .describe(
      'Which way each labelled photo faces, in the order shown: front, back or side. A photo with no label yet is left out.',
    ),
  weighIn: WeighInAt.nullable()
    .optional()
    .describe(
      "The weight on the photos' day from the Weight portal (that day's weigh-in, else the newest of the 7 days before), in the owner's unit; null with none.",
    ),
})

export const checkins = defineAction({
  name: 'physique.checkins',
  description:
    'Physique widget: progress check-ins (date, weight, notes, status, scores). Use for physique, body composition or check-in questions.',
  input: z.object({
    limit: z.number().optional().describe('How many recent check-ins, default 5'),
  }),
  output: z.object({
    ok: z.literal(true),
    total: z.number().int(),
    checkins: z.array(CheckinSummary),
  }),
})

/**
 * Which way a check-in photo faces: the front, the back or a side of the body; "other" for a photo
 * that is none of them (a close-up, no person), which also says it was looked at.
 */
export const PHOTO_SIDES = ['front', 'back', 'side', 'other'] as const
export const PhotoSide = z.enum(PHOTO_SIDES)
export type PhotoSideT = z.output<typeof PhotoSide>

/** A photo's blobs: the widget shows the smallest one there is. */
export const Photo = z.object({
  /** v0.1's file name, such as "20261031-120000-1.jpg". */
  name: z.string(),
  original: z.string(),
  view: z.string().nullable(),
  thumb: z.string().nullable(),
  /** Which way it faces, once labelled; null until then, and on images that aren't check-in photos. */
  side: PhotoSide.nullable().default(null),
})

export const Advice = z.object({
  physique_notes: z.array(z.string()),
  priorities: z.array(z.string()),
  vs_inspiration: z.array(z.string()),
  grooming: z.array(z.string()),
  fashion: z.array(z.string()),
  refs_used: z.number().int(),
  ref_note: z.string().nullable(),
})

/**
 * What an entry is (#682): the week's check-in, or a candid photo on another day. An entry saved
 * before kinds reads as a check-in. The random appearance check keeps its own table.
 */
export const CHECKIN_KINDS = ['checkin', 'candid'] as const
export const Kind = z.enum(CHECKIN_KINDS)
export type KindT = z.output<typeof Kind>

export const Checkin = z.object({
  /** Its place in the list, oldest first: what the widget selects and judges by. */
  index: z.number().int(),
  kind: Kind.default('checkin'),
  date: z.string(),
  weight: z.number().nullable(),
  /**
   * The weight for its photos: Weight's weigh-in of its day, else the newest in the 7 days
   * before, else the weight saved with it (dated its day); null with none of them.
   */
  weighIn: WeighInAt.nullable().default(null),
  note: z.string(),
  status: z.string(),
  /** By category, 0–10; null until judged. */
  scores: z.record(z.string(), z.number()).nullable(),
  focus: z.array(z.string()).nullable(),
  photos: z.array(Photo),
  advice: Advice.nullable(),
  judgedAt: z.string().nullable(),
  model: z.string().nullable(),
})

export const Inspiration = z.object({
  id: z.string(),
  label: z.string(),
  note: z.string(),
  addedAt: z.string().nullable(),
  photo: Photo,
})

/** A last-time item of an appearance check, with what the photo showed (#687). */
export const AppearancePrevious = z.object({
  item: z.string(),
  state: z.enum(['done', 'not_done', 'cant_tell']),
  /** What the new photo showed, in the judge's words; none on a check judged before remarks. */
  remark: z.string().optional(),
})

/** The newest appearance check past its ask (#688): never a drawn one, never its moment. */
export const AppearanceLatest = z.object({
  id: z.number().int(),
  /** The Monday that starts its week. */
  weekOf: z.iso.date(),
  state: z.enum(['asked', 'answered', 'missed', 'not_asked']),
  askedAt: z.string().nullable(),
  answeredAt: z.string().nullable(),
  photo: Photo.nullable(),
  /**
   * hair, facial_hair, skin, clothes_fit and overall, 1–10; null until judged. A check judged
   * while posture was scored keeps that key.
   */
  scores: z.record(z.string(), z.number()).nullable(),
  notes: z.array(z.string()),
  doNext: z.array(z.string()),
  previous: z.array(AppearancePrevious),
  judgedAt: z.string().nullable(),
})

export const Appearance = z.object({
  /** The check is switched on, and its hours make a window. */
  on: z.boolean(),
  windowSet: z.boolean(),
  /**
   * What the judge has learned about the owner's look and what suits them, as of the newest
   * judged check: short lines, none before the first check that kept them.
   */
  learned: z.array(z.string()).default([]),
  latest: AppearanceLatest.nullable(),
  /** The last 8 weeks past their ask, newest first. */
  history: z.array(
    z.object({
      id: z.number().int(),
      weekOf: z.iso.date(),
      state: z.enum(['asked', 'answered', 'missed', 'not_asked']),
      askedAt: z.string().nullable(),
      overall: z.number().nullable(),
    }),
  ),
})

export const Dashboard = z.object({
  unit: Unit,
  appearance: Appearance,
  checkins: z.array(Checkin),
  /** The kind a check-in saved now takes when none is chosen: by the check-in day (#682). */
  todayKind: Kind.default('checkin'),
  /** The focus list shown before any judgement (v0.1's default, or the owner's). */
  defaultFocus: z.array(z.string()),
  inspiration: z.array(Inspiration),
  compare: z.boolean(),
  prompt: z.string(),
  defaultPrompt: z.string(),
})

export const dashboard = defineAction({
  name: 'physique.dashboard',
  description: "The Physique widget's data: check-ins, scores, advice, inspiration and settings.",
  input: z.object({}),
  output: Dashboard,
  tool: false,
})

export const photo = defineAction({
  name: 'physique.photo',
  description: 'One of the plugin’s photos, as base64, for the widget to show.',
  input: z.object({ id: z.string().regex(/^[0-9a-f]{64}$/) }),
  output: z.object({ type: z.string(), data: z.base64() }),
  tool: false,
})

/** A photo the widget adds: the original, and the smaller copies it made with a canvas. */
const Upload = z.object({
  original: z.base64(),
  /** At most AI_IMAGE_EDGE pixels on the long side, as JPEG: what Claude is sent. */
  view: z.base64().optional(),
  thumb: z.base64().optional(),
  /** The file's name on the owner's computer, kept as v0.1's "original". */
  fileName: z.string().max(200).optional(),
})

export const addCheckin = defineAction({
  name: 'physique.addCheckin',
  description:
    'Saves a check-in: photos, a weight in the owner’s unit, or both, and a note. Its kind is a check-in or a candid photo; with none given, the check-in day picks it.',
  input: z.object({
    weight: z.number().optional(),
    note: z.string().max(2000).default(''),
    photos: z.array(Upload).max(12).default([]),
    kind: Kind.optional(),
  }),
  output: z.object({ index: z.number().int(), photos: z.number().int(), kind: Kind }),
  mutates: true,
  tool: false,
  timeoutMs: 60_000,
})

export const addInspiration = defineAction({
  name: 'physique.addInspiration',
  description: 'Adds images to the inspiration board, with an optional label and note.',
  input: z.object({
    label: z.string().max(200).default(''),
    note: z.string().max(2000).default(''),
    images: z.array(Upload).min(1).max(12),
  }),
  output: z.object({ added: z.number().int() }),
  mutates: true,
  tool: false,
  timeoutMs: 60_000,
})

export const archiveInspiration = defineAction({
  name: 'physique.archiveInspiration',
  risk: 'delete',
  description: 'Moves an inspiration image to the archive (it is never deleted).',
  input: z.object({ id: z.string() }),
  output: z.object({ archived: z.boolean() }),
  mutates: true,
  tool: false,
})

export const setCompare = defineAction({
  name: 'physique.setCompare',
  description: 'Whether "Judge me" also sends the newest inspiration images to compare against.',
  input: z.object({ on: z.boolean() }),
  output: z.object({ compare: z.boolean() }),
  mutates: true,
  tool: false,
})

export const setPrompt = defineAction({
  name: 'physique.setPrompt',
  description: 'Saves the prompt "Judge me" sends.',
  input: z.object({ prompt: z.string().min(1).max(8000) }),
  output: z.object({ saved: z.boolean() }),
  mutates: true,
  tool: false,
})

export const judge = defineAction({
  name: 'physique.judge',
  description:
    "Sends a check-in's photos (and, with Compare on, the newest inspiration images) to Claude for scores and advice.",
  input: z.object({ index: z.number().int().min(0) }),
  output: z.object({
    model: z.string(),
    refsUsed: z.number().int(),
    refNote: z.string().nullable(),
    usd: z.number(),
  }),
  mutates: true,
  tool: false,
  timeoutMs: 200_000,
})

export const setPhotoSide = defineAction({
  name: 'physique.setPhotoSide',
  description:
    'Sets which way a check-in photo faces (front, back, side or other), when the label it was given is wrong.',
  input: z.object({ name: z.string().min(1).max(200), side: PhotoSide }),
  output: z.object({ saved: z.boolean() }),
  mutates: true,
  tool: false,
})

export const setAppearancePrompt = defineAction({
  name: 'physique.setAppearancePrompt',
  description:
    'Saves the prompt the appearance check is judged with (#687); null goes back to the built-in one.',
  input: z.object({ prompt: z.string().min(1).max(8000).nullable() }),
  output: z.object({ saved: z.boolean() }),
  mutates: true,
  tool: false,
})

export const judgeAppearance = defineAction({
  name: 'physique.judgeAppearance',
  description:
    "Judges an answered appearance check's photo again: grooming and appearance, what to do next, and last time's items.",
  input: z.object({ id: z.number().int().min(1) }),
  output: z.object({
    overall: z.number().int().min(1).max(10),
    doNext: z.number().int().min(0),
    model: z.string(),
    usd: z.number(),
  }),
  mutates: true,
  tool: false,
  timeoutMs: 200_000,
})

/** A YouTube search page for a how-to, built from the judge's few words; never a guessed video. */
export const youtubeSearch = (words: string): string | null => {
  const q = words
    .replace(/[^\p{L}\p{N} -]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .trim()
  return q === ''
    ? null
    : `https://www.youtube.com/results?search_query=${q.split(' ').map(encodeURIComponent).join('+')}`
}

/** A "do next" item of an appearance check, with its how-to search when the judge gave one. */
export const AppearanceStep = z.object({
  item: z.string(),
  /** A YouTube search page (https://www.youtube.com/results?…), or null. */
  youtube: z.string().nullable(),
})

/** How many judged appearance checks the tool answers by default, and at most. */
export const APPEARANCE_CHECKS_DEFAULT = 3
export const APPEARANCE_CHECKS_MAX = 8

export const appearanceChecks = defineAction({
  name: 'physique.appearanceChecks',
  description:
    'Physique: the judged appearance checks (a candid photo judged on hair, facial hair, skin and clothes fit), newest first: the scores, what the judge saw in the photo (notes), what to do next with a YouTube how-to search, and how last time’s items went with what the photo showed; and what the judge has learned so far about the owner’s look and what suits them (learned). Never the photo. Use for questions about an appearance check, its scores or advice, grooming, shaving, hair, clothes fit or what suits the owner.',
  input: z.object({
    limit: z
      .number()
      .int()
      .optional()
      .describe(
        `How many recent checks, default ${String(APPEARANCE_CHECKS_DEFAULT)}, at most ${String(APPEARANCE_CHECKS_MAX)}`,
      ),
  }),
  output: z.object({
    ok: z.literal(true),
    /** The weekly check is switched on. */
    on: z.boolean(),
    /** What the judge has learned about the owner's look, as of the newest of these checks. */
    learned: z.array(z.string()).default([]),
    checks: z.array(
      z.object({
        /** The Monday that starts its week. */
        weekOf: z.iso.date(),
        /** The owner's day the photo came in. */
        answeredOn: z.iso.date().nullable(),
        /** hair, facial_hair, skin, clothes_fit and overall, 1–10 (posture too on older checks). */
        scores: z.record(z.string(), z.number()),
        notes: z.array(z.string()),
        doNext: z.array(AppearanceStep),
        previous: z.array(AppearancePrevious),
      }),
    ),
  }),
})

/** How many weeks back the "before" of a before and after is, unless asked otherwise. */
export const BEFORE_AFTER_WEEKS = 4

/** Why there is no before and after: nothing to show, nothing earlier, or photos that aren't JPEGs. */
export const BEFORE_AFTER_REASONS = ['no-photos', 'no-earlier', 'unreadable'] as const
export type BeforeAfterReason = (typeof BEFORE_AFTER_REASONS)[number]

const BeforeAfterSide = z.object({
  /** The check-in's place in the list, as the widget's. */
  index: z.number().int(),
  date: z.string(),
})

export const beforeAfter = defineAction({
  name: 'physique.beforeAfter',
  description:
    'Physique: sends the owner a before-and-after picture of their progress photos: a check-in’s photos, each stitched side by side with the photo of the same view (front beside front, back beside back) from the check-in about 4 weeks earlier, before on the left and after on the right, each with its day. Use when the owner asks for a before and after, a side by side, a comparison photo or how they looked 4 weeks ago. chatPhotos go to the owner’s chat as they are: say which days they show, and don’t describe them. No AI looks at the photos.',
  input: z.object({
    date: z.iso
      .date()
      .optional()
      .describe(
        'The day (YYYY-MM-DD) of the check-in shown as the after, or the newest one before that day when it has none; the newest check-in with photos when left out',
      ),
    weeks: z
      .number()
      .int()
      .min(1)
      .max(104)
      .optional()
      .describe('How many weeks before it the before photo is from, default 4'),
    photo: z
      .number()
      .int()
      .min(1)
      .max(12)
      .optional()
      .describe(
        'Only this picture, counted from 1: the photos with a match of the same view first (front, back, side), then those beside a stand-in; every matched photo, up to five, when left out. An answer without photo lists each picture’s view in views',
      ),
    index: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'The after check-in by its place in the widget’s list instead of its day; only the widget knows it',
      ),
  }),
  output: z.object({
    ok: z.literal(true),
    found: z.boolean(),
    /** Why not, when not found. */
    reason: z.enum(BEFORE_AFTER_REASONS).nullable(),
    before: BeforeAfterSide.nullable(),
    after: BeforeAfterSide.nullable(),
    /** Days from the before to the after. */
    days: z.number().int().nullable(),
    /**
     * How many of the check-in's photos have a partner in the earlier one: the same view when both
     * are labelled, else the same place; five at most, 0 when not found.
     */
    places: z.number().int(),
    /** One picture per photo with a partner, up to five; null when not found. */
    chatPhotos: ChatPhotos.nullable(),
    /** Each picture's view (front, back or side), in chatPhotos' order; null for one with no label. */
    views: z.array(PhotoSide.nullable()).default([]),
  }),
})

export const updated = defineEvent({
  topic: 'physique.updated',
  description: 'Sent when check-ins, inspiration or settings change. It carries no content.',
  payload: z.object({ at: z.iso.datetime() }),
})

export const checkedIn = defineEvent({
  topic: 'physique.checkedIn',
  description:
    'Sent once per check-in, when it is created: its index, how many photos it has and whether it has a weight. A door photo that joins an existing check-in, and a candid photo, send physique.updated only. Carries no weight, note or photo.',
  payload: z.object({
    /** Its index, as physique.checkins and physique.judge take it. */
    index: z.number().int().min(0),
    day: z.iso.date(),
    photos: z.number().int().min(0),
    withWeight: z.boolean(),
    at: z.iso.datetime(),
  }),
  retain: false,
})

/** An appearance check's states (#686): drawn is never shown before it fires. */
export const APPEARANCE_STATES = ['drawn', 'asked', 'answered', 'missed', 'not_asked'] as const
export type AppearanceState = (typeof APPEARANCE_STATES)[number]

export const appearanceChecked = defineEvent({
  topic: 'physique.appearanceChecked',
  description:
    'Sent when a weekly appearance check is asked, answered, missed or not asked: its week (the Monday that starts it), attempt, state and times. Carries no score, note or photo, and never the moment before it is asked.',
  payload: z.object({
    /** The Monday that starts the check's week, in the owner's zone. */
    weekOf: z.iso.date(),
    attempt: z.number().int().min(1).max(2),
    state: z.enum(['asked', 'answered', 'missed', 'not_asked']),
    askedAt: z.iso.datetime().nullable(),
    answeredAt: z.iso.datetime().nullable(),
    at: z.iso.datetime(),
  }),
  retain: false,
})

// Body change over time (#942): the weeks, in numbers, read from the check-ins and the
// Weight portal's history, and Claude's weekly read of this week's photos against earlier ones.

/** The spans a change is measured over, in weeks back from the newest week with data. */
export const PROGRESS_SPANS = [1, 4, 12] as const

/** One week (Monday to Sunday in the owner's zone) of body numbers. */
export const ProgressWeek = z.object({
  /** The Monday that starts the week, in the owner's zone. */
  weekOf: z.iso.date(),
  /** The week's average weight in the owner's unit: the Weight portal's weigh-ins, else the check-ins' weights; null with none. */
  weight: z.number().nullable(),
  /** How many weights that average is made of. */
  weighIns: z.number().int(),
  /** The week's newest judged check-in's scores by category (CATEGORIES), 0–10; null when none was judged. */
  scores: z.record(z.string(), z.number()).nullable(),
  /** The week's newest check-in, by its index; null with none. */
  checkin: z.number().int().nullable(),
  /** Photos in the week's check-ins. */
  photos: z.number().int(),
})
export type ProgressWeekT = z.infer<typeof ProgressWeek>

/** A change from `from` (the Monday `weeks` back) to the newest week with data; null where either end has none. */
export const ProgressChange = z.object({
  weeks: z.number().int(),
  from: z.iso.date(),
  /** Weight change in the owner's unit. */
  weight: z.number().nullable(),
  /** That change per week. */
  weightPerWeek: z.number().nullable(),
  /** Score change by category. */
  scores: z.record(z.string(), z.number()).nullable(),
})
export type ProgressChangeT = z.infer<typeof ProgressChange>

export const PROGRESS_TRENDS = ['better', 'worse', 'same', 'unclear'] as const

/** Claude's read of what changed: this week's photos against earlier check-ins', with the numbers. */
export const ProgressRead = z.object({
  weekOf: z.iso.date(),
  /** One short plain paragraph: what changed and how sure it is. */
  summary: z.string(),
  /** By body region (the CATEGORIES but Grooming and Overall): the trend and one short note. */
  regions: z.array(
    z.object({ region: z.string(), trend: z.enum(PROGRESS_TRENDS), note: z.string() }),
  ),
  /** How the photos fit the weight trend (losing fat, gaining, recomposition); null without a weight trend. */
  withWeight: z.string().nullable(),
  confidence: z.enum(['low', 'medium', 'high']),
  /** One to three things to focus on next. */
  next: z.array(z.string()),
  /** The dates of the check-ins whose photos were compared, newest first. */
  compared: z.array(z.iso.date()),
  judgedAt: z.iso.datetime(),
  model: z.string(),
})
export type ProgressReadT = z.infer<typeof ProgressRead>

export const Progress = z.object({
  unit: Unit,
  /** Newest first, every week from the first check-in or weigh-in in range, empty weeks included. */
  weeks: z.array(ProgressWeek),
  /** One per PROGRESS_SPANS entry that has an earlier week, then one since the first week. */
  changes: z.array(ProgressChange),
  /**
   * One deterministic line of the trend in scores, under 140 characters, with no weight in it (the
   * Weight portal has its own); "" before the first judged check-in.
   */
  line: z.string(),
  /** The newest read; null before the first. */
  read: ProgressRead.nullable(),
  /** Earlier reads, newest first, at most 12. */
  reads: z.array(ProgressRead),
  /** Whether the weekly read runs by itself (on unless the owner switched it off). */
  auto: z.boolean(),
})
export type ProgressT = z.infer<typeof Progress>

export const progress = defineAction({
  name: 'physique.progress',
  description:
    'Physique: how the body is changing over time, week by week: average weight, check-in scores, changes over 1, 4 and 12 weeks, and the weekly read of the progress photos. Use for questions about body change, progress, physique or weight trends.',
  input: z.object({
    weeks: z.number().int().min(1).max(104).optional().describe('How many weeks back, default 12'),
  }),
  output: Progress,
})

export const readProgress = defineAction({
  name: 'physique.readProgress',
  description:
    "Sends a week's newest check-in photos with earlier check-ins' photos, the weight trend and the scores to Claude for a read of what changed.",
  input: z.object({ weekOf: z.iso.date().optional() }),
  output: z.object({
    read: ProgressRead.nullable(),
    /** Why nothing was read: no photos that week, no earlier check-in with photos. */
    reason: z.enum(['no-photos', 'no-earlier']).nullable(),
    usd: z.number(),
  }),
  mutates: true,
  tool: false,
  timeoutMs: 200_000,
})

export const setProgressAuto = defineAction({
  name: 'physique.setProgressAuto',
  description: 'Whether the weekly read of body change runs by itself.',
  input: z.object({ on: z.boolean() }),
  output: z.object({ auto: z.boolean() }),
  mutates: true,
  tool: false,
})

export const progressRead = defineEvent({
  topic: 'physique.progressRead',
  description:
    'Sent when a weekly read of body change is saved: its week and when. Carries no score, note or photo.',
  payload: z.object({ weekOf: z.iso.date(), at: z.iso.datetime() }),
  retain: false,
})
