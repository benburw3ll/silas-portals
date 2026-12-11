// Physique on the server (a port of v0.1's Physique widget). Check-ins and inspiration live in
// tables, in v0.1's own JSON shape, and every image in the plugin's blobs (ADR-0016) by a
// v0.1-style file name; the database and blobs are the only copy (ADR-0013). Only if the owner
// set export folders is Physique also written there in v0.1's layout.
// Photos go to Claude on the owner's own press, for an appearance check the owner switched on, for
// the weekly read, and once per check-in photo for its front, back or side label
// (server/side-detect.ts): no consent step, since the owner is the portal's only user (#756).
// Logs carry counts, states and costs, never notes, prompts, scores or photos.
import {
  ActionError,
  blobExtension,
  defineCommand,
  defineJob,
  definePlugin,
  IMAGE_BLOB_TYPES,
  implement,
  isImageBlobType,
  READY,
  type CommandReply,
  type GlanceHook,
  type PluginContext,
} from '@silas/sdk'
import { and, asc, desc, eq, isNotNull, lt } from 'drizzle-orm'
import type { z } from 'zod'
import {
  addCheckin,
  addInspiration,
  appearanceChecked,
  appearanceChecks,
  APPEARANCE_CHECKS_DEFAULT,
  APPEARANCE_CHECKS_MAX,
  AppearancePrevious,
  APPEARANCE_STATES,
  archiveInspiration,
  beforeAfter,
  CATEGORIES,
  checkedIn,
  checkins as checkinsAction,
  dashboard,
  judge,
  judgeAppearance,
  MAX_JUDGE_PHOTOS,
  MAX_JUDGE_REFERENCES,
  photo,
  progress as progressAction,
  progressRead,
  ProgressRead,
  readProgress,
  setAppearancePrompt,
  setCompare,
  setPhotoSide,
  setPrompt,
  setProgressAuto,
  updated,
  youtubeSearch,
  type AppearanceState,
  type Checkin,
  type Dashboard,
  type KindT,
  type ProgressReadT,
} from '../contract.ts'
import { apartWords } from '../format.ts'
import { manifest } from '../manifest.ts'
import {
  APPEARANCE,
  appearanceCheck,
  mondayOf,
  windowOf,
  type AppearanceRow,
} from './appearance.ts'
import {
  APPEARANCE_CATEGORIES,
  DEFAULT_APPEARANCE_PROMPT,
  judgeAppearance as judgeAppearancePhoto,
  type PreviousItem,
} from './appearance-judge.ts'
import { beforeAfterOf, newestWithPhotos, NO_BEFORE_AFTER, pairPhotoNames } from './before-after.ts'
import { dailyLine } from './daily.ts'
import { judgePhotos, MAX_SENT_BYTES, type JudgeReference, type JudgeResult } from './judge.ts'
import {
  ARCHIVE,
  CHECKINS_FILE,
  cleanName,
  DEFAULT_FOCUS,
  DEFAULT_PROMPT,
  INSPIRATION,
  INSPIRATION_FILE,
  kindOf,
  localIso,
  PHOTOS,
  photosOf,
  PROMPT_FILE,
  renderList,
  SETTINGS_FILE,
  stamp,
  type Entry,
} from './files.ts'
import {
  addDays,
  byDate,
  DEFAULT_PROGRESS_WEEKS,
  loadProgress,
  progressAuto,
  progressCheckins,
  readsOf,
  weekStart,
  weighInsForDays,
  type ProgressCheckin,
  type WeighInAt,
} from './progress.ts'
import { entryImages, loadImage } from './photos-load.ts'
import { readBodyChange } from './progress-read.ts'
import { appearance, checkins, files, inspiration, progressReads, settings } from './schema.ts'
import { labelSides, labelWaiting } from './side-detect.ts'
import { inPlace, sideOf, viewOf, type View } from './sides.ts'
import { backfill, keepDay } from './timeline.ts'

const SETTINGS_ROW = 1
const LB_PER_KG = 2.20462262
const MIN_LBS = 50
const MAX_LBS = 700

const round1 = (v: number) => Math.round(v * 10) / 10

const decode = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'))
/** Physique keeps photos only: blobs would also take an MP4. */
const IMAGES_ONLY = { types: IMAGE_BLOB_TYPES }

/** The caption keyword that makes a photo from a door a check-in (#211). */
export const PHOTO_KEYWORD = 'physique'

/** An entry's `via` when a door photo saved it (#677). Widget check-ins have no `via`. */
export const VIA_MESSAGE = 'message'

/**
 * A check-in's note with a later caption's note on a new line, unless the note already ends with
 * that line: an album's photos all carry the first photo's note (#677).
 */
export function joinedNote(note: string, added: string): string {
  const more = added.trim()
  if (more === '' || note === more || note.endsWith(`\n${more}`)) return note
  return note === '' ? more : `${note}\n${more}`
}

/**
 * The words that make a photo Physique's (#766, #682): "physique", "candid", "check in",
 * "check-in", "checkin".
 */
const CHECKIN_WORDS = /\b(?:physique|candid|check[\s-]?in)\b/i
const CANDID_WORD = /\bcandid\b/i
const CHECK_IN_WORD = /\bcheck[\s-]?in\b/i

/**
 * The kind a caption names (#682): "candid" is candid and "check in" a check-in, on any day,
 * "candid" first; null when it says only "physique", so the check-in day decides.
 */
export function captionKind(caption: string): KindT | null {
  if (CANDID_WORD.test(caption)) return 'candid'
  if (CHECK_IN_WORD.test(caption)) return 'checkin'
  return null
}

/** The check-in day's want values (#682), by the JavaScript weekday (0 is Sunday). */
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const

/**
 * The kind an entry saved on `day` (the owner's) takes when nothing names one (#682): a check-in
 * on the owner's check-in day and candid on any other; with no day set, a check-in, as before.
 */
export function kindOnDay(day: string, checkInDay: unknown): KindT {
  if (typeof checkInDay !== 'string') return 'checkin'
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay()
  return WEEKDAYS[weekday] === checkInDay ? 'checkin' : 'candid'
}

/** A question word at the caption's start or after a mark (#1120): "candid, what should I change". */
const QUESTION =
  /(?:^|[,.;:!—–-]\s*)(?:what|whats|how|why|which|should|could|would|can|do|does|did|is|are|am|any|thoughts|tips|advice|feedback|rate|tell)\b/i
/**
 * A question word right after the word that makes the photo Physique's: "candid what do you
 * think". Only these, so "physique is looking lean" stays a note.
 */
const KEYWORD_QUESTION =
  /\b(?:candid|physique|check[\s-]?in)\s+(?:what|whats|how|why|which|any|thoughts|tips|advice|feedback|rate)\b/i

/**
 * Whether a caption asks Silas something (#1120): a "?" anywhere, or a question word where a
 * question starts. A note ("check in after legs", "candid at lunch") asks nothing.
 */
export function asksSomething(caption: string): boolean {
  return caption.includes('?') || QUESTION.test(caption) || KEYWORD_QUESTION.test(caption)
}

/**
 * A photo's caption as a check-in's note, or null when the photo isn't one (#766). The owner says
 * so in words: a caption with "physique" or "check in" ("check-in", "checkin") in it, as "my weekly
 * check in" or "physique after the gym". The note is the words after a leading "physique", or else
 * the whole caption, on one line. Null with no caption (a bare photo is Photos', ADR-0041). A
 * question is saved when it names candid or check-in, and Silas answers it too (#1120: the reply's
 * `ask`); one that names neither ("how is my physique?") goes to Silas alone.
 */
export function checkinNote(caption: string): string | null {
  const trimmed = caption.trim()
  if (trimmed === '') return null
  if (asksSomething(trimmed) && captionKind(trimmed) === null) return null
  const words = trimmed.split(/\s+/)
  const [first = '', ...rest] = words
  // "/physique" too, as the command's own name.
  if (first.toLowerCase().replace(/^\//, '') === PHOTO_KEYWORD) return rest.join(' ')
  return CHECKIN_WORDS.test(trimmed) ? words.join(' ') : null
}

/** `/physique judge` or `/physique judge 3`: the argument that judges by message (#679). */
const JUDGE_ARG = /^judge(?:\s+(\d{1,6}))?$/i
/** `/physique look` shows the latest judged appearance check; `look again` judges it anew (#687). */
const LOOK_ARG = /^look(\s+again)?$/i
/** `/physique before`, `before after` or `before and after`: the before-and-after picture. */
const BEFORE_ARG = /^before(?:\s*(?:and\s+|&\s*)?after)?$/i
/** How often the scores are set onto a row that keeps changing before the judge gives up. */
const SAVE_ATTEMPTS = 3
/** A weekly read compares against a check-in at least this many days older: about a month back (#942). */
const EARLIER_DAYS = 21
const DECLINED = '⚠️ Claude declined to judge these photos. Nothing was saved.'
const JUDGING_NOW = 'This check-in is being judged now: its scores come with the first press.'
const NOTHING_TO_JUDGE = 'Nothing to judge yet: send a progress photo first.'

const ZWSP = String.fromCharCode(0x200b)
/**
 * Model text kept plain under core's Markdown (as Quit That's plainText()): every * is followed by
 * a zero-width space, so no two touch, and a backtick becomes '.
 */
const plainText = (s: string) => s.replace(/\*/g, `*${ZWSP}`).replace(/`/g, "'")

const NO_APPEARANCE = 'No appearance check with a photo yet.'

/** A column's JSON, or null when it is unset or unreadable. */
const parseJson = (s: string | null): unknown => {
  if (s === null) return null
  try {
    return JSON.parse(s) as unknown
  } catch {
    return null
  }
}

const PREVIOUS_MARKS: Record<string, string> = { done: '✅', not_done: '❌', cant_tell: '❔' }

/** A check's last-time items as kept on its row: each with its state and, when given, the remark. */
const previousOf = (row: Pick<AppearanceRow, 'previous'>): PreviousItem[] => {
  const list = parseJson(row.previous)
  return Array.isArray(list)
    ? (list as unknown[]).flatMap((p) => {
        const parsed = AppearancePrevious.safeParse(p)
        if (!parsed.success) return []
        const { item, state, remark } = parsed.data
        return [{ item, state, ...(remark === undefined ? {} : { remark }) }]
      })
    : []
}

/** A column's JSON list of lines; empty when it is unset or not a list. */
const linesOf = (s: string | null): string[] => {
  const list = parseJson(s)
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []
}

/** How many judged checks back the judge is told of: last time's and the ones before it. */
export const APPEARANCE_HISTORY = 6

/**
 * A judged appearance check as Telegram Markdown (#687): the overall out of 10, the categories on
 * one line, "Do next" with each item's YouTube how-to search when the judge gave one, and, when
 * there were items last time, "Last time" with each one's state and what the photo showed. Never
 * logged.
 */
export function appearanceText(
  row: Pick<AppearanceRow, 'scores' | 'doNext' | 'previous'> &
    Partial<Pick<AppearanceRow, 'watch'>>,
): string {
  const scores = (parseJson(row.scores) ?? {}) as Record<string, unknown>
  const num = (k: string) => (typeof scores[k] === 'number' ? String(scores[k]) : '--')
  const doNext = parseJson(row.doNext)
  const previous = previousOf(row)
  const lines = [
    `Appearance check: **${num('overall')}/10**`,
    APPEARANCE_CATEGORIES.map(([k, label]) => `${label} ${num(k)}`).join(' · '),
  ]
  if (Array.isArray(doNext) && doNext.length > 0) {
    const watch = parseJson(row.watch ?? null)
    const link = (i: number) => {
      const words: unknown = Array.isArray(watch) ? (watch as unknown[])[i] : undefined
      const url = typeof words === 'string' ? youtubeSearch(words) : null
      return url === null ? '' : ` · [▶ how-to videos](${url})`
    }
    lines.push('', '**Do next**', ...doNext.map((d, i) => `- ${plainText(String(d))}${link(i)}`))
  }
  if (previous.length > 0) {
    lines.push(
      '',
      '**Last time**',
      ...previous.map(
        (p) =>
          `- ${PREVIOUS_MARKS[p.state] ?? '❔'} ${plainText(p.item)}${
            p.remark === undefined ? '' : ` · ${plainText(p.remark)}`
          }`,
      ),
    )
  }
  return lines.join('\n')
}

/**
 * A judged check-in as Telegram Markdown (#679): Overall, the other categories on one line, the
 * top three priorities and the note on dropped references. Never logged.
 */
export function scoresText(c: z.input<typeof Checkin>, fresh: boolean): string {
  const s = c.scores ?? {}
  const others = CATEGORIES.filter((k) => k !== 'Overall' && typeof s[k] === 'number')
    .map((k) => `${k} ${String(s[k])}`)
    .join(' · ')
  const priorities = (c.advice?.priorities ?? c.focus ?? []).slice(0, 3)
  const lines = [
    fresh
      ? `Check-in of ${c.date} judged.`
      : `Check-in of ${c.date} was judged already. A new judgement is the widget's **Judge me**.`,
    `**Overall: ${typeof s.Overall === 'number' ? String(s.Overall) : '--'}/10**`,
  ]
  if (others !== '') lines.push(others)
  if (priorities.length > 0) {
    lines.push('**Top priorities**', ...priorities.map((p) => `- ${plainText(p)}`))
  }
  const refNote = c.advice?.ref_note
  if (typeof refNote === 'string' && refNote !== '') lines.push(plainText(refNote))
  return lines.join('\n')
}

/**
 * The command's argument for a photo taken as an appearance check's answer (#686): a new line
 * first, which a check-in's note never has (checkinNote joins words with single spaces).
 */
export const APPEARANCE_ARG = '\nappearance '

export function physiquePlugin(opts: { random?: () => number } = {}) {
  const random = opts.random ?? Math.random
  const list = async (
    ctx: PluginContext,
    table: typeof checkins | typeof inspiration,
  ): Promise<Entry[]> =>
    (await ctx.db.select().from(table).orderBy(asc(table.ord))).map(
      (r) => JSON.parse(r.data) as Entry,
    )

  const settingsRow = async (ctx: PluginContext) =>
    (await ctx.db.select().from(settings).where(eq(settings.id, SETTINGS_ROW)))[0]

  async function saveSettings(
    ctx: PluginContext,
    set: Partial<typeof settings.$inferInsert>,
  ): Promise<void> {
    await ctx.db
      .insert(settings)
      .values({ id: SETTINGS_ROW, ...set })
      .onConflictDoUpdate({ target: settings.id, set })
  }

  const fileRow = async (ctx: PluginContext, path: string) =>
    (await ctx.db.select().from(files).where(eq(files.path, path)))[0]

  /** Every stored image by its v0.1-style path. */
  type FileRow = typeof files.$inferSelect
  const fileRows = async (ctx: PluginContext): Promise<Map<string, FileRow>> =>
    new Map((await ctx.db.select().from(files)).map((r) => [r.path, r]))

  /** The statements that replace a list: one batch, so it's never seen half written. */
  const replaceList = async (
    ctx: PluginContext,
    table: typeof checkins | typeof inspiration,
    entries: readonly Entry[],
  ) =>
    await ctx.db.batch([
      ctx.db.delete(table),
      ...entries.map((e, ord) => ctx.db.insert(table).values({ ord, data: JSON.stringify(e) })),
    ])

  const changed = (ctx: PluginContext) => {
    ctx.emit(updated, { at: ctx.now().toISOString() })
  }

  /** Physique in v0.1's layout in every export folder, if the owner set any. */
  async function exportAll(ctx: PluginContext): Promise<void> {
    const first = await ctx.exports.write(CHECKINS_FILE, renderList(await list(ctx, checkins)))
    if (first.length === 0) return // No export folders: the database is the only copy.
    const results = [...first]
    results.push(
      ...(await ctx.exports.write(INSPIRATION_FILE, renderList(await list(ctx, inspiration)))),
    )
    const s = await settingsRow(ctx)
    if (s?.compare !== null && s?.compare !== undefined) {
      const body = `${JSON.stringify({ compare_inspiration: s.compare }, null, 2)}\n`
      results.push(...(await ctx.exports.write(SETTINGS_FILE, body)))
    }
    if (s?.prompt !== null && s?.prompt !== undefined) {
      results.push(...(await ctx.exports.write(PROMPT_FILE, s.prompt)))
    }
    for (const row of await ctx.db.select().from(files)) {
      const blob = await ctx.blobs.get(row.original)
      if (blob !== null) results.push(...(await ctx.exports.write(row.path, blob.data)))
    }
    const failed = results.filter((r) => r.status === 'failed').length
    const written = results.filter((r) => r.status === 'written').length
    const log = failed > 0 ? ctx.log.warn.bind(ctx.log) : ctx.log.info.bind(ctx.log)
    log({ written, failed, files: results.length }, 'exported Physique')
  }

  /** Stores an upload's original and its smaller copies under a free v0.1-style path. */
  async function storeUpload(
    ctx: PluginContext,
    folder: string,
    base: string,
    upload: { original: string; view?: string | undefined; thumb?: string | undefined },
  ): Promise<string> {
    const put = async (b64: string) => await ctx.blobs.put(decode(b64), IMAGES_ONLY)
    const original = await put(upload.original)
    const view = upload.view === undefined ? null : (await put(upload.view)).id
    const thumb = upload.thumb === undefined ? null : (await put(upload.thumb)).id
    let name = `${base}.${blobExtension(original.type)}`
    for (let n = 2; (await fileRow(ctx, `${folder}/${name}`)) !== undefined; n++) {
      name = `${base}-${String(n)}.${blobExtension(original.type)}`
    }
    await ctx.db
      .insert(files)
      .values({ path: `${folder}/${name}`, original: original.id, view, thumb })
    return name
  }

  const photoOf = (byPath: ReadonlyMap<string, FileRow>, path: string) => {
    const row = byPath.get(path)
    return row === undefined
      ? null
      : {
          name: path.split('/').pop() ?? path,
          original: row.original,
          view: row.view,
          thumb: row.thumb,
          side: sideOf(row.side),
        }
  }

  /** How many weeks the widget's history of appearance checks shows (#688). */
  const APPEARANCE_WEEKS = 8

  /**
   * The appearance check as the widget shows it (#688): the switch and window, the newest check
   * past its ask, and the last weeks. A drawn row is left out, so its moment never shows.
   */
  async function appearanceOf(
    ctx: PluginContext,
    byPath: ReadonlyMap<string, FileRow>,
  ): Promise<z.output<typeof Dashboard>['appearance']> {
    const wants = await ctx.wants()
    const rows = (await ctx.db.select().from(appearance).orderBy(desc(appearance.id))).filter(
      (r): r is AppearanceRow & { state: Exclude<AppearanceState, 'drawn'> } =>
        r.state !== 'drawn' && (APPEARANCE_STATES as readonly string[]).includes(r.state),
    )
    const scoresOf = (r: AppearanceRow) => {
      const v = parseJson(r.scores)
      return v !== null && typeof v === 'object' && !Array.isArray(v)
        ? (Object.fromEntries(
            Object.entries(v).filter((e): e is [string, number] => typeof e[1] === 'number'),
          ) as Record<string, number>)
        : null
    }
    const latest = rows[0]
    return {
      on: wants.appearanceCheck === true,
      windowSet: windowOf({ ...wants, appearanceCheck: true }) !== null,
      // As of the newest judged check: a missed week since doesn't empty it.
      learned: linesOf(rows.find((r) => r.learned !== null)?.learned ?? null),
      latest:
        latest === undefined
          ? null
          : {
              id: latest.id,
              weekOf: mondayOf(latest.week),
              state: latest.state,
              askedAt: latest.askedAt,
              answeredAt: latest.answeredAt,
              photo: latest.photo === null ? null : photoOf(byPath, latest.photo),
              scores: scoresOf(latest),
              notes: strings(parseJson(latest.notes)),
              doNext: strings(parseJson(latest.doNext)),
              previous: previousOf(latest),
              judgedAt: latest.judgedAt,
            },
      history: rows.slice(0, APPEARANCE_WEEKS).map((r) => ({
        id: r.id,
        weekOf: mondayOf(r.week),
        state: r.state,
        askedAt: r.askedAt,
        overall: scoresOf(r)?.overall ?? null,
      })),
    }
  }

  const strings = (v: unknown): string[] =>
    Array.isArray(v)
      ? v.filter((x): x is string => typeof x === 'string')
      : typeof v === 'string'
        ? [v]
        : []

  function toCheckin(
    ctx: PluginContext,
    byPath: ReadonlyMap<string, FileRow>,
    e: Entry,
    index: number,
    weighIns: ReadonlyMap<string, WeighInAt | null> = new Map(),
  ): z.input<typeof Checkin> {
    const unit = ctx.owner().units.weight
    const lbs = typeof e.weight === 'number' ? e.weight : null
    const weight = lbs === null ? null : unit === 'lb' ? lbs : round1(lbs / LB_PER_KG)
    const raw = e.scores !== null && typeof e.scores === 'object' ? (e.scores as Entry) : null
    const scores =
      raw === null
        ? null
        : Object.fromEntries(
            CATEGORIES.flatMap((c) => (typeof raw[c] === 'number' ? [[c, raw[c]]] : [])),
          )
    const ai = e.ai !== null && typeof e.ai === 'object' ? (e.ai as Entry) : null
    return {
      index,
      kind: kindOf(e),
      date: String(e.date),
      weight,
      weighIn: weighInOf(weighIns, e, weight),
      note: typeof e.note === 'string' ? e.note : '',
      status: typeof e.status === 'string' ? e.status : 'pending review',
      scores: scores === null || Object.keys(scores).length === 0 ? null : scores,
      focus: e.focus === undefined || e.focus === null ? null : strings(e.focus),
      // In place: front, back, side, then the rest (server/sides.ts).
      photos: inPlace(
        photosOf(e).flatMap((n) => {
          const p = photoOf(byPath, `${PHOTOS}/${n}`)
          return p === null ? [] : [p]
        }),
      ),
      advice:
        ai === null
          ? null
          : {
              physique_notes: strings(ai.physique_notes),
              priorities: strings(ai.priorities),
              vs_inspiration: strings(ai.vs_inspiration),
              grooming: strings(ai.grooming),
              fashion: strings(ai.fashion),
              refs_used: typeof ai.refs_used === 'number' ? ai.refs_used : 0,
              ref_note: typeof ai.ref_note === 'string' ? ai.ref_note : null,
            },
      judgedAt: typeof e.judged_at === 'string' ? e.judged_at : null,
      model: typeof e.model === 'string' ? e.model : null,
    }
  }

  /**
   * A check-in's weight for its photos: Weight's weigh-in matched to its day (weighInsForDays), else
   * the weight saved with it, dated its day; null with neither.
   */
  function weighInOf(
    weighIns: ReadonlyMap<string, WeighInAt | null>,
    e: Entry,
    saved: number | null,
  ): WeighInAt | null {
    const day = String(e.date).slice(0, 10)
    return weighIns.get(day) ?? (saved === null ? null : { date: day, weight: saved })
  }

  /** The days of these entries, the owner's, for weighInsForDays. */
  const daysOf = (entries: readonly Entry[]) => entries.map((e) => String(e.date).slice(0, 10))

  const defaultPromptOf = async (ctx: PluginContext) =>
    (await settingsRow(ctx))?.defaultPrompt ?? DEFAULT_PROMPT

  /** The weekly appearance check (#686): its job, its alert, the open ask and its answer. */
  const check = appearanceCheck({ random, changed })

  /** A photo taken as an open ask's answer, kept as the original only, as a door photo is. */
  async function answerAppearance(
    ctx: PluginContext,
    id: number,
    original: string,
  ): Promise<CommandReply> {
    const kept = await check.answer(ctx, id, async () => {
      const name = await storeUpload(ctx, APPEARANCE, stamp(ctx.now(), ctx.owner().timeZone), {
        original,
      })
      await exportAll(ctx)
      return name
    })
    if (kept === null) {
      return {
        text: `That appearance check had already closed or has its photo, so this one wasn't kept. Send it with the caption **${PHOTO_KEYWORD}** to save it as a check-in.`,
      }
    }
    return await appearanceReply(ctx, kept.id)
  }

  /** Appearance checks being judged now (#687): one judgement of a check at a time. */
  const judgingChecks = new Set<number>()

  /**
   * Judges an answered appearance check's photo (#687): one AI call, within the caps, with what
   * came before as data: last time's photo to compare with, its scores and items, the items of
   * the checks before it with how they went, and what the judge had learned about the owner's
   * look. The judgement and the updated lines are saved on the row. Logs carry the cost and counts
   * only.
   */
  async function judgeCheck(
    ctx: PluginContext,
    id: number,
  ): Promise<{ row: AppearanceRow; usd: number }> {
    const [row] = await ctx.db.select().from(appearance).where(eq(appearance.id, id))
    if (row?.state !== 'answered' || row.photo === null) {
      throw new ActionError('not_answered', 'That appearance check has no photo to judge.', 409)
    }
    if (judgingChecks.has(id)) {
      throw new ActionError('judging', 'This appearance check is being judged now.', 409)
    }
    judgingChecks.add(id)
    try {
      const file = await fileRow(ctx, row.photo)
      const blob = file === undefined ? null : await ctx.blobs.get(file.original)
      if (blob === null || !isImageBlobType(blob.type)) {
        throw new ActionError('no_photos', 'That appearance check’s photo isn’t there.', 404)
      }
      // The judged checks before this one, newest first: the first is "last time".
      const earlier = await ctx.db
        .select()
        .from(appearance)
        .where(and(lt(appearance.id, id), isNotNull(appearance.judgedAt)))
        .orderBy(desc(appearance.id))
        .limit(APPEARANCE_HISTORY)
      const before = earlier[0]
      // Last time's photo, when it is still there and small enough to send: without it the judge
      // can't see what changed since, and marks a done item not done.
      const lastFile = before?.photo == null ? undefined : await fileRow(ctx, before.photo)
      const lastBlob = lastFile === undefined ? null : await ctx.blobs.get(lastFile.original)
      const lastPhoto =
        lastBlob !== null &&
        isImageBlobType(lastBlob.type) &&
        lastBlob.data.length <= MAX_SENT_BYTES
          ? { type: lastBlob.type, data: lastBlob.data }
          : null
      const lastScores = parseJson(before?.scores ?? null)
      const known = linesOf(earlier.find((r) => r.learned !== null)?.learned ?? null)
      const s = await settingsRow(ctx)
      const result = await judgeAppearancePhoto(ctx, {
        prompt: s?.appearancePrompt ?? DEFAULT_APPEARANCE_PROMPT,
        photo: { type: blob.type, data: blob.data },
        last:
          before === undefined
            ? null
            : {
                day: before.answeredAt === null ? null : ctx.dayOf(new Date(before.answeredAt)),
                photo: lastPhoto,
                scores:
                  lastScores !== null &&
                  typeof lastScores === 'object' &&
                  !Array.isArray(lastScores)
                    ? Object.fromEntries(
                        Object.entries(lastScores).filter(
                          (e): e is [string, number] => typeof e[1] === 'number',
                        ),
                      )
                    : {},
                items: linesOf(before.doNext),
              },
        // Each row's `previous` is how the items of the check before it went: oldest first.
        earlier: earlier.toReversed().flatMap((r) => previousOf(r)),
        learned: known,
      })
      // A judgement that hands back no lines doesn't wipe what was known.
      const learned = result.learned.length > 0 ? result.learned : known
      const [saved] = await ctx.db
        .update(appearance)
        .set({
          scores: JSON.stringify(result.scores),
          notes: JSON.stringify(result.notes),
          doNext: JSON.stringify(result.doNext),
          watch: JSON.stringify(result.watch),
          previous: JSON.stringify(result.previous),
          learned: JSON.stringify(learned),
          judgedAt: ctx.now().toISOString(),
          model: result.model,
        })
        .where(eq(appearance.id, id))
        .returning()
      ctx.log.info(
        {
          usd: result.usd,
          doNext: result.doNext.length,
          previous: result.previous.length,
          learned: learned.length,
          compared: lastPhoto !== null,
        },
        'appearance judged',
      )
      changed(ctx)
      if (saved === undefined)
        throw new ActionError('not_found', 'That appearance check is gone.', 404)
      return { row: saved, usd: result.usd }
    } finally {
      judgingChecks.delete(id)
    }
  }

  /** A judged check as the door shows it, or why it couldn't be judged, with Judge again. */
  async function appearanceReply(ctx: PluginContext, id: number): Promise<CommandReply> {
    const again = { buttons: [[{ text: 'Judge again', command: '/physique look again' }]] }
    try {
      return { text: appearanceText((await judgeCheck(ctx, id)).row) }
    } catch (err) {
      if (!(err instanceof ActionError)) {
        // Not rethrown: a database error's message carries the query's values.
        ctx.log.warn({ state: 'failed' }, 'appearance judge')
        return { text: '⚠️ Judging this photo failed. The photo is kept.', ...again }
      }
      ctx.log.info({ state: err.code }, 'appearance judge')
      if (err.code === 'ai_declined')
        return { text: 'Claude declined to judge this photo.', ...again }
      if (err.code === 'not_answered') return { text: NO_APPEARANCE }
      if (err.code === 'judging') return { text: err.message }
      return { text: `⚠️ ${err.message}`, ...again }
    }
  }

  /** `/physique look` and `/physique look again` (#687). */
  async function lookByMessage(ctx: PluginContext, again: boolean): Promise<CommandReply> {
    const rows = await ctx.db
      .select()
      .from(appearance)
      .where(eq(appearance.state, 'answered'))
      .orderBy(desc(appearance.id))
    const latest = again ? rows[0] : rows.find((r) => r.judgedAt !== null)
    if (latest === undefined) return { text: NO_APPEARANCE }
    if (!again) return { text: appearanceText(latest) }
    return await appearanceReply(ctx, latest.id)
  }

  /** The kind an entry saved now takes when nothing names one: by the check-in day (#682). */
  const todayKind = async (ctx: PluginContext): Promise<KindT> =>
    kindOnDay(ctx.dayOf(ctx.now()), (await ctx.wants()).checkInDay)

  /**
   * Saves a new check-in or candid photo (#682): from the widget (physique.addCheckin), or the
   * first photo of a day's entry from a door (#211, #677), which marks it `via`. With no kind
   * given, the check-in day picks it. Only a check-in sends physique.checkedIn.
   */
  async function saveCheckin(
    ctx: PluginContext,
    { weight, note, photos, kind: asked }: z.output<typeof addCheckin.input>,
    via?: typeof VIA_MESSAGE,
  ): Promise<{ index: number; photos: number; kind: KindT; names: string[] }> {
    const unit = ctx.owner().units.weight
    let lbs: number | null = null
    if (weight !== undefined) {
      const asLbs = unit === 'lb' ? weight : weight * LB_PER_KG
      if (!(asLbs > MIN_LBS && asLbs < MAX_LBS)) {
        throw new ActionError(
          'out_of_range',
          unit === 'lb' ? 'Enter a weight in lb (e.g. 192.4)' : 'Enter a weight in kg (e.g. 87.3)',
        )
      }
      lbs = round1(asLbs)
    }
    if (lbs === null && photos.length === 0) {
      throw new ActionError('empty', 'Add photos or a weight')
    }
    const now = ctx.now()
    const tz = ctx.owner().timeZone
    const tag = stamp(now, tz)
    const names: string[] = []
    for (const [i, p] of photos.entries()) {
      names.push(await storeUpload(ctx, PHOTOS, `${tag}-${String(i + 1)}`, p))
    }
    const kind = asked ?? (await todayKind(ctx))
    const all = await list(ctx, checkins)
    const entry: Entry = {
      date: ctx.dayOf(now),
      saved_at: localIso(now, tz),
      kind,
      weight: lbs,
      note: note.trim(),
      photos: names,
      status: 'pending review',
      scores: null,
      ...(via === undefined ? {} : { via }),
    }
    await ctx.db.insert(checkins).values({ ord: all.length, data: JSON.stringify(entry) })
    ctx.log.info({ photos: names.length, weight: lbs !== null, kind }, 'check-in saved')
    // A check-in is a moment on the shared timeline (#105); a candid photo leaves the day as it was.
    if (kind === 'checkin') await keepDay(ctx, ctx.dayOf(now))
    await exportAll(ctx)
    changed(ctx)
    if (kind === 'checkin') {
      ctx.emit(checkedIn, {
        index: all.length,
        day: ctx.dayOf(now),
        photos: names.length,
        withWeight: lbs !== null,
        at: now.toISOString(),
      })
    }
    return { index: all.length, photos: names.length, kind, names }
  }

  /**
   * A photo from a door (#677): it joins today's newest check-in from a message that is unjudged
   * and has room (fewer than MAX_JUDGE_PHOTOS photos), or starts a new one through saveCheckin().
   * The photo is stored first, then named in the entry in one update of its row: a failed update
   * leaves a stored photo (its blob and files row) that no check-in names, never a check-in naming
   * a photo that isn't stored. The update only lands on the row as it was read, so a judgement
   * saved meanwhile is never overwritten: the photo then starts a new check-in. A judged check-in
   * is never changed, and a widget check-in is never joined. A photo joins only an entry of its
   * own kind (#682): a candid photo never joins a check-in, nor a check-in photo a candid one.
   */
  async function saveDoorPhoto(
    ctx: PluginContext,
    note: string,
    upload: { original: string },
    kind: KindT,
  ): Promise<{ index: number; photo: number; name: string; joined: boolean; full: boolean }> {
    const now = ctx.now()
    const today = ctx.dayOf(now)
    const rows = await ctx.db.select().from(checkins).orderBy(asc(checkins.ord))
    const all = rows.map((r) => ({ ...r, entry: JSON.parse(r.data) as Entry }))
    const fromToday = (e: Entry) =>
      e.via === VIA_MESSAGE && String(e.date) === today && kindOf(e) === kind
    const unjudged = (e: Entry) => e.judged_at === undefined || e.judged_at === null
    const target = all.findLast(
      ({ entry: e }) => fromToday(e) && unjudged(e) && photosOf(e).length < MAX_JUDGE_PHOTOS,
    )
    if (target !== undefined) {
      const names = photosOf(target.entry)
      const base = `${stamp(now, ctx.owner().timeZone)}-${String(names.length + 1)}`
      const name = await storeUpload(ctx, PHOTOS, base, upload)
      const joined: Entry = {
        ...target.entry,
        note: joinedNote(typeof target.entry.note === 'string' ? target.entry.note : '', note),
        photos: [...names, name],
      }
      const done = await ctx.db
        .update(checkins)
        .set({ data: JSON.stringify(joined) })
        .where(and(eq(checkins.ord, target.ord), eq(checkins.data, target.data)))
        .returning({ ord: checkins.ord })
      if (done.length > 0) {
        ctx.log.info({ photos: names.length + 1, joined: true }, 'door photo saved')
        await exportAll(ctx)
        changed(ctx)
        return { index: target.ord, photo: names.length + 1, name, joined: true, full: false }
      }
      // The row changed after it was read (a judgement landed): never write over it.
    }
    const last = all.findLast(({ entry: e }) => fromToday(e))?.entry
    const full = last !== undefined && unjudged(last) && photosOf(last).length >= MAX_JUDGE_PHOTOS
    const saved = await saveCheckin(ctx, { note, photos: [upload], kind }, VIA_MESSAGE)
    ctx.log.info({ photos: saved.photos, joined: false }, 'door photo saved')
    const [name = ''] = saved.names
    return { index: saved.index, photo: 1, name, joined: false, full }
  }

  /**
   * Labels a just-saved check-in's photos, and those of the check-in it goes beside that have no
   * label yet, in one small AI call; answers every check-in as it then stands, or [] when they
   * can't be read. The photos are saved before this runs, so it never throws: on a failed read
   * the new photos alone are labelled.
   */
  async function labelPair(
    ctx: PluginContext,
    index: number,
    names: readonly string[],
  ): Promise<Entry[]> {
    let all: Entry[] = []
    try {
      all = await list(ctx, checkins)
    } catch (err) {
      ctx.log.warn({ error: err instanceof Error ? err.name : 'unknown' }, 'check-ins not read')
    }
    const pair = pairPhotoNames(all, index)
    await labelSides(ctx, pair.length === 0 ? [...names] : pair)
    return all
  }

  /** A saved photo's view, or null with no label, no view or a failed read. */
  async function viewOfPhoto(ctx: PluginContext, name: string): Promise<View | null> {
    try {
      return viewOf(sideOf((await fileRow(ctx, `${PHOTOS}/${name}`))?.side))
    } catch {
      return null
    }
  }

  /** " (back)" after "Before and after" when the picture's view is known; "" otherwise. */
  const viewWords = (view: View | null | undefined): string =>
    view === null || view === undefined ? '' : ` (${view})`

  /**
   * `/physique before`: the newest check-in's first photo beside the one from about four weeks
   * earlier, as one picture with its days as the caption; or why there is none. The two
   * check-ins' photos that have no side yet are labelled first (one small AI call, only then), so
   * a front goes beside a front.
   */
  async function beforeAfterByMessage(ctx: PluginContext): Promise<CommandReply> {
    const all = await list(ctx, checkins)
    await labelSides(ctx, pairPhotoNames(all, newestWithPhotos(all)))
    const made = await beforeAfterOf(ctx, all, { photo: 0 })
    if (!made.found) return { text: NO_BEFORE_AFTER[made.reason] }
    const [picture] = made.pictures
    if (picture === undefined) return { text: NO_BEFORE_AFTER.unreadable }
    ctx.log.info({ days: made.days, bytes: picture.length }, 'before and after sent')
    return {
      text: `Before and after${viewWords(made.views[0])}: **${made.before.date}** on the left, **${made.after.date}** on the right (${apartWords(made.days)} apart).`,
      photo: { mediaType: 'image/jpeg', data: picture },
    }
  }

  /**
   * A new check-in photo's own before and after, for the reply that saved it: that photo beside
   * the photo of the same view (the same place, where a label is missing) of the check-in from
   * about four weeks earlier. Null with nothing that far back, or when it can't be made: the photo
   * is saved either way, so this never throws.
   */
  async function beforeAfterForDoor(
    ctx: PluginContext,
    all: readonly Entry[],
    saved: { index: number; name: string },
  ): Promise<{ line: string; data: Uint8Array } | null> {
    try {
      const made = await beforeAfterOf(ctx, all, { after: saved.index, name: saved.name })
      if (!made.found) {
        if (made.reason === 'unreadable') ctx.log.info({}, 'before and after not made')
        return null
      }
      const [picture] = made.pictures
      if (picture === undefined) return null
      ctx.log.info({ days: made.days, bytes: picture.length }, 'before and after sent')
      return {
        line: `Before and after${viewWords(made.views[0])}: ${made.before.date} on the left, today on the right (${apartWords(made.days)} apart).`,
        data: picture,
      }
    } catch (err) {
      ctx.log.warn(
        { error: err instanceof Error ? err.name : 'unknown' },
        'before and after failed',
      )
      return null
    }
  }

  /** Check-ins being judged now, from the widget or a message (#679). */
  const judging = new Set<number>()

  /**
   * Judges check-in `index`: the widget's "Judge me" and a press or `/physique judge` by message
   * (#679), so the caps, the photo limits and the 5 MB rule are one code path. One
   * judgement of a check-in runs at a time: another press meanwhile answers at once, with no AI call.
   */
  async function judgeCheckin(
    ctx: PluginContext,
    index: number,
  ): Promise<{ judged: Entry; result: JudgeResult }> {
    if (judging.has(index)) throw new ActionError('judging', JUDGING_NOW, 409)
    judging.add(index)
    try {
      return await judgeOnce(ctx, index)
    } finally {
      judging.delete(index)
    }
  }

  /**
   * The judgement itself. The scores are set onto the row as it is after the AI call, only if it
   * is still as read, so a photo that joined during the call stays in the check-in. If the save
   * fails, the check-in stays as it was.
   */
  async function judgeOnce(
    ctx: PluginContext,
    index: number,
  ): Promise<{ judged: Entry; result: JudgeResult }> {
    const all = await list(ctx, checkins)
    const entry = all[index]
    if (entry === undefined) throw new ActionError('not_found', 'That check-in isn’t there.', 404)
    const photos = await entryImages(ctx, entry)
    if (photos.length === 0) {
      throw new ActionError(
        'no_photos',
        'This check-in has no photos to judge. Add a check-in with photos first.',
        409,
      )
    }
    const s = await settingsRow(ctx)
    const refs: JudgeReference[] = []
    if (s?.compare ?? true) {
      const addedAt = (e: Entry) => (typeof e.added_at === 'string' ? e.added_at : '')
      const newest = [...(await list(ctx, inspiration))].sort((a, b) =>
        addedAt(b).localeCompare(addedAt(a)),
      )
      for (const e of newest) {
        if (refs.length >= MAX_JUDGE_REFERENCES) break
        const img = await loadImage(ctx, `${INSPIRATION}/${String(e.file)}`)
        if (img !== null) {
          refs.push({
            ...img,
            label: typeof e.label === 'string' ? e.label : '',
            note: typeof e.note === 'string' ? e.note : '',
          })
        }
      }
    }
    // What came before (#942): the newest judged check-in before this one, and the newest read.
    const prev = all
      .slice(0, index)
      .findLast((e) => e.scores !== null && typeof e.scores === 'object')
    const [newest] = await readsOf(ctx)
    // The weight on the photos' day, so the judgement reads the body with it.
    const unit = ctx.owner().units.weight
    const saved =
      typeof entry.weight === 'number'
        ? unit === 'lb'
          ? entry.weight
          : round1(entry.weight / LB_PER_KG)
        : null
    const weighIn = weighInOf(await weighInsForDays(ctx, daysOf([entry])), entry, saved)
    const result = await judgePhotos(ctx, {
      prompt: s?.prompt ?? (await defaultPromptOf(ctx)),
      photos,
      refs,
      weighIn: weighIn === null ? null : { ...weighIn, unit, photoDay: daysOf([entry])[0] ?? '' },
      previous:
        prev === undefined
          ? null
          : {
              date: String(prev.date),
              scores: Object.fromEntries(
                Object.entries(prev.scores as Entry).filter(
                  (e): e is [string, number] => typeof e[1] === 'number',
                ),
              ),
            },
      lastRead: newest === undefined ? null : { weekOf: newest.weekOf, summary: newest.summary },
    })
    const keys: Entry = {
      scores: result.scores,
      status: 'reviewed',
      focus: result.advice.priorities.slice(0, 3),
      ai: result.advice,
      judged_at: localIso(ctx.now(), ctx.owner().timeZone),
      model: result.model,
    }
    let judged: Entry | undefined
    for (let attempt = 0; attempt < SAVE_ATTEMPTS && judged === undefined; attempt++) {
      const row = (await ctx.db.select().from(checkins).where(eq(checkins.ord, index)))[0]
      if (row === undefined) throw new ActionError('not_found', 'That check-in isn’t there.', 404)
      const next: Entry = { ...(JSON.parse(row.data) as Entry), ...keys }
      const done = await ctx.db
        .update(checkins)
        .set({ data: JSON.stringify(next) })
        .where(and(eq(checkins.ord, index), eq(checkins.data, row.data)))
        .returning({ ord: checkins.ord })
      if (done.length > 0) judged = next
    }
    if (judged === undefined) {
      throw new ActionError(
        'busy',
        'The check-in kept changing while it was judged. Nothing was saved.',
        409,
      )
    }
    ctx.log.info(
      { photos: photos.length, refs: result.advice.refs_used, usd: result.usd },
      'check-in judged',
    )
    await exportAll(ctx)
    changed(ctx)
    return { judged, result }
  }

  /**
   * `/physique judge [index]` and the "Judge this check-in" button (#679): today's newest
   * check-in with photos, or the one named. A judged one answers its saved scores with no AI call.
   */
  async function judgeByMessage(
    ctx: PluginContext,
    which: string | undefined,
  ): Promise<CommandReply> {
    const all = await list(ctx, checkins)
    const today = ctx.dayOf(ctx.now())
    const index =
      which === undefined
        ? all.findLastIndex((e) => String(e.date) === today && photosOf(e).length > 0)
        : Number(which)
    const entry = all[index]
    if (entry === undefined || photosOf(entry).length === 0) return { text: NOTHING_TO_JUDGE }
    const shown = toCheckin(ctx, new Map(), entry, index)
    if (shown.scores !== null) {
      ctx.log.info({ state: 'already judged' }, 'judge by message')
      return { text: scoresText(shown, false) }
    }
    try {
      const { judged } = await judgeCheckin(ctx, index)
      return { text: scoresText(toCheckin(ctx, new Map(), judged, index), true) }
    } catch (err) {
      if (!(err instanceof ActionError)) {
        // Not rethrown: a database error's message carries the query's values (the entry).
        ctx.log.warn({ state: 'failed' }, 'judge by message')
        return { text: '⚠️ Judging this check-in failed. Press the button again to retry.' }
      }
      ctx.log.info({ state: err.code }, 'judge by message')
      if (err.code === 'ai_declined') return { text: DECLINED }
      if (err.code === 'no_photos') return { text: NOTHING_TO_JUDGE }
      if (err.code === 'judging') return { text: JUDGING_NOW }
      return { text: `⚠️ ${err.message}` }
    }
  }

  /** Weeks being read now (#942): one read of a week at a time. */
  const readingWeeks = new Set<string>()

  /**
   * The weekly read of body change (#942), for physique.readProgress and the Monday job: the
   * week's newest check-in with photos is "now"; the newest one with photos at least
   * EARLIER_DAYS before it and the first one with photos are what it is compared against (at
   * most 2, newest first). Without them nothing is sent and the reason is answered. Otherwise one
   * AI call through readBodyChange (ctx.ai, within the caps), and the read replaces any earlier
   * read of the same week. Logs carry counts and the cost, never the read.
   */
  async function readWeek(
    ctx: PluginContext,
    weekOf: string | undefined,
  ): Promise<z.input<typeof readProgress.output>> {
    const withPhotos = (await progressCheckins(ctx))
      .filter((c) => c.photos > 0 && c.date !== '')
      .sort(byDate)
    const newest = withPhotos.at(-1)
    const week = weekOf === undefined ? newest && weekStart(newest.date) : weekStart(weekOf)
    const now =
      week === undefined
        ? undefined
        : withPhotos.findLast((c) => c.date >= week && c.date <= addDays(week, 6))
    if (week === undefined || now === undefined) return { read: null, reason: 'no-photos', usd: 0 }
    const before = withPhotos.filter((c) => c.date < now.date)
    const earlier = [
      before.findLast((c) => c.date <= addDays(now.date, -EARLIER_DAYS)),
      before[0],
    ].filter((c, i, all): c is ProgressCheckin => c !== undefined && all.indexOf(c) === i)
    if (earlier.length === 0) return { read: null, reason: 'no-earlier', usd: 0 }
    if (readingWeeks.has(week)) {
      throw new ActionError('reading', 'This week is being read now.', 409)
    }
    readingWeeks.add(week)
    try {
      const progress = await loadProgress(ctx, {
        asOf: addDays(week, 6),
        weeks: DEFAULT_PROGRESS_WEEKS,
      })
      let result: Awaited<ReturnType<typeof readBodyChange>>
      try {
        result = await readBodyChange(ctx, {
          weekOf: week,
          now: now.index,
          earlier: earlier.map((c) => c.index),
          progress,
        })
      } catch (err) {
        // The photos are counted by name here; readBodyChange knows which of them load and fit
        // what Claude takes, and refuses with no AI call when too few do.
        if (err instanceof ActionError && err.code === 'no_photos') {
          return { read: null, reason: 'no-photos', usd: 0 }
        }
        if (err instanceof ActionError && err.code === 'no_earlier') {
          return { read: null, reason: 'no-earlier', usd: 0 }
        }
        throw err
      }
      const read: ProgressReadT = ProgressRead.parse({ ...result.read, weekOf: week })
      const row = { data: JSON.stringify(read), judgedAt: read.judgedAt, model: read.model }
      await ctx.db
        .insert(progressReads)
        .values({ weekOf: week, ...row })
        .onConflictDoUpdate({ target: progressReads.weekOf, set: row })
      ctx.log.info({ compared: earlier.length + 1, usd: result.usd }, 'progress read')
      ctx.emit(progressRead, { weekOf: week, at: ctx.now().toISOString() })
      changed(ctx)
      return { read, reason: null, usd: result.usd }
    } finally {
      readingWeeks.delete(week)
    }
  }

  /**
   * The Monday job (#942): the week just ended is read once, if the owner left the read on, it
   * had a check-in with photos and nothing was read for it yet. A failed read is logged by its
   * state only; "Read now" in the widget can try it again.
   */
  async function weeklyRead(ctx: PluginContext): Promise<void> {
    if (!(await progressAuto(ctx))) return
    const week = addDays(weekStart(ctx.dayOf(ctx.now())), -7)
    const [done] = await ctx.db
      .select({ weekOf: progressReads.weekOf })
      .from(progressReads)
      .where(eq(progressReads.weekOf, week))
    if (done !== undefined) return
    try {
      const { reason, usd } = await readWeek(ctx, week)
      ctx.log.info({ state: reason ?? 'read', usd }, 'weekly progress read')
    } catch (err) {
      // Not rethrown, and never its message: a database error's message carries the query's values.
      ctx.log.warn(
        { state: err instanceof ActionError ? err.code : 'failed' },
        'weekly progress read',
      )
    }
  }

  /**
   * The line view (#942): the trend in numbers, as physique.progress has it, so the console's tile
   * and the hub's Portals page show body change without opening the body. Before there is a
   * trend, the daily line's words, as the free line view showed them; with neither, core's
   * "No data yet". No AI: the line is built from the tables and Weight's history.
   */
  const glance: GlanceHook = async (viewId, ctx) => {
    if (viewId !== 'line') return null
    const day = ctx.dayOf(ctx.now())
    const { line } = await loadProgress(ctx, { asOf: day })
    const words = line !== '' ? line : await dailyLine(day, ctx)
    return words === null ? null : { value: words, state: '', tone: 'neutral' }
  }

  return definePlugin({
    manifest,
    knows: { dailyLine },
    glance,
    // The shared timeline (#105, ADR-0086): a moment per check-in, from physique_checkins alone.
    timeline: { backfill },
    // Nothing to connect: it works on an empty home (#206).
    status: () => READY,
    actions: [
      implement(checkinsAction, async ({ limit }, ctx) => {
        const all = await list(ctx, checkins)
        const n = Math.max(1, Math.min(20, Number(limit) || 5))
        const sorted = [...all].sort((a, b) => String(a.date).localeCompare(String(b.date)))
        // Stored weights are lbs; the contract answers the owner's unit (#942).
        const unit = ctx.owner().units.weight
        const inUnit = (lbs: number) => (unit === 'lb' ? lbs : round1(lbs / LB_PER_KG))
        const shown = sorted.slice(-n)
        // The weight on each check-in's day, so Silas knows it photo by photo.
        const weighIns = await weighInsForDays(ctx, daysOf(shown))
        const byPath = await fileRows(ctx)
        return {
          ok: true as const,
          total: all.length,
          checkins: shown.map((e) => {
            const saved = typeof e.weight === 'number' ? inUnit(e.weight) : null
            // Which views it has (front, back, side), in place, so Silas knows what was sent.
            const views = inPlace(
              photosOf(e).map((n) => ({ side: sideOf(byPath.get(`${PHOTOS}/${n}`)?.side) })),
            ).flatMap((p) => viewOf(p.side) ?? [])
            return {
              ...e,
              kind: kindOf(e),
              date: String(e.date),
              photos: photosOf(e).length,
              ...(views.length === 0 ? {} : { views }),
              ...(saved === null ? {} : { weight: saved }),
              weighIn: weighInOf(weighIns, e, saved),
            }
          }),
        }
      }),

      implement(progressAction, async ({ weeks }, ctx) => {
        return await loadProgress(ctx, { asOf: ctx.dayOf(ctx.now()), weeks })
      }),

      implement(readProgress, async ({ weekOf }, ctx) => await readWeek(ctx, weekOf)),

      implement(setProgressAuto, async ({ on }, ctx) => {
        await saveSettings(ctx, { progressAuto: on })
        changed(ctx)
        return { auto: on }
      }),

      implement(dashboard, async (_input, ctx) => {
        const s = await settingsRow(ctx)
        const byPath = await fileRows(ctx)
        const appearanceView = await appearanceOf(ctx, byPath)
        const checkinList = await list(ctx, checkins)
        // Each check-in's weight for its photos, from the Weight portal through core (`uses`).
        const weighIns = await weighInsForDays(ctx, daysOf(checkinList))
        const inspirationList = await list(ctx, inspiration)
        const defaultPrompt = s?.defaultPrompt ?? DEFAULT_PROMPT
        const focus =
          s?.defaultFocus === null || s?.defaultFocus === undefined
            ? null
            : (JSON.parse(s.defaultFocus) as string[] | null)
        return {
          unit: ctx.owner().units.weight,
          appearance: appearanceView,
          checkins: checkinList.map((e, i) => toCheckin(ctx, byPath, e, i, weighIns)),
          todayKind: await todayKind(ctx),
          defaultFocus: focus ?? DEFAULT_FOCUS,
          inspiration: inspirationList.flatMap((e) => {
            const p = photoOf(byPath, `${INSPIRATION}/${String(e.file)}`)
            return p === null
              ? []
              : [
                  {
                    id: String(e.id ?? e.file),
                    label: typeof e.label === 'string' ? e.label : '',
                    note: typeof e.note === 'string' ? e.note : '',
                    addedAt: typeof e.added_at === 'string' ? e.added_at : null,
                    photo: p,
                  },
                ]
          }),
          compare: s?.compare ?? true,
          prompt: s?.prompt ?? defaultPrompt,
          defaultPrompt,
        }
      }),

      implement(photo, async ({ id }, ctx) => {
        const blob = await ctx.blobs.get(id)
        if (blob === null) throw new ActionError('not_found', 'That photo isn’t there.', 404)
        return { type: blob.type, data: Buffer.from(blob.data).toString('base64') }
      }),

      // The before-and-after picture, for Silas (sent to the chat) and the widget (shown): the
      // same stitched JPEGs either way, and no AI call.
      implement(beforeAfter, async ({ date, weeks, index, photo: nth }, ctx) => {
        const all = await list(ctx, checkins)
        let after = index
        if (after === undefined && date !== undefined) {
          const onDay = (e: Entry) => String(e.date).slice(0, 10) === date && photosOf(e).length > 0
          // That day's check-in first, then a candid photo of it.
          after = all.findLastIndex((e) => onDay(e) && kindOf(e) === 'checkin')
          if (after === -1) after = all.findLastIndex(onDay)
          if (after === -1) {
            // Nothing on that day: the newest check-in with photos before it, and the answer's
            // `after` says which day that is.
            const dayOf = (e: Entry | undefined) => String(e?.date).slice(0, 10)
            for (const [i, e] of all.entries()) {
              if (kindOf(e) !== 'checkin' || photosOf(e).length === 0 || dayOf(e) > date) continue
              if (after === -1 || dayOf(e) >= dayOf(all[after])) after = i
            }
          }
          if (after === -1) {
            return {
              ok: true as const,
              found: false,
              reason: 'no-photos' as const,
              before: null,
              after: null,
              days: null,
              places: 0,
              chatPhotos: null,
            }
          }
        }
        const made = await beforeAfterOf(ctx, all, {
          after,
          weeks,
          photo: nth === undefined ? undefined : nth - 1,
        })
        if (!made.found) {
          return {
            ok: true as const,
            found: false,
            reason: made.reason,
            before: made.before,
            after: made.after,
            days: null,
            places: 0,
            chatPhotos: null,
          }
        }
        const apart = apartWords(made.days)
        return {
          ok: true as const,
          found: true,
          reason: null,
          before: made.before,
          after: made.after,
          days: made.days,
          places: made.places,
          chatPhotos: made.pictures.map((p, i) => {
            const view = made.views[i] ?? null
            return {
              type: 'image/jpeg' as const,
              data: Buffer.from(p).toString('base64'),
              caption: `${made.before.date} and ${made.after.date}, ${apart} apart${view === null ? '' : `, ${view}`}${made.pictures.length > 1 ? ` (${String(i + 1)}/${String(made.pictures.length)})` : ''}`,
            }
          }),
          views: made.views,
        }
      }),

      implement(addCheckin, async (input, ctx) => {
        const { names, ...saved } = await saveCheckin(ctx, input)
        // A check-in's photos get their front, back or side label as they are saved, with the
        // photos of the check-in they go beside that have none yet: one small AI call, which
        // never fails the save.
        if (saved.kind === 'checkin') await labelPair(ctx, saved.index, names)
        return saved
      }),

      // The owner's own label for a photo, when the one it was given is wrong: kept as it is set,
      // and never guessed again.
      implement(setPhotoSide, async ({ name, side }, ctx) => {
        const done = await ctx.db
          .update(files)
          .set({ side })
          .where(eq(files.path, `${PHOTOS}/${cleanName(name)}`))
          .returning({ path: files.path })
        if (done.length > 0) changed(ctx)
        return { saved: done.length > 0 }
      }),

      implement(addInspiration, async ({ label, note, images }, ctx) => {
        const now = ctx.now()
        const tz = ctx.owner().timeZone
        const tag = stamp(now, tz)
        const all = await list(ctx, inspiration)
        const added: Entry[] = []
        for (const [i, img] of images.entries()) {
          const id = `${tag}-${String(i + 1)}`
          const file = await storeUpload(ctx, INSPIRATION, id, img)
          added.push({
            id,
            file,
            label: label.trim(),
            note: note.trim(),
            original: cleanName(img.fileName),
            added_at: localIso(now, tz),
          })
        }
        await replaceList(ctx, inspiration, [...all, ...added])
        ctx.log.info({ added: added.length }, 'inspiration added')
        await exportAll(ctx)
        changed(ctx)
        return { added: added.length }
      }),

      implement(archiveInspiration, async ({ id }, ctx) => {
        const all = await list(ctx, inspiration)
        const entry = all.find((e) => String(e.id ?? e.file) === id)
        if (entry === undefined) return { archived: false }
        const from = `${INSPIRATION}/${String(entry.file)}`
        const row = await fileRow(ctx, from)
        const rest = all.filter((e) => e !== entry)
        // The move to the archive and the shorter list land together.
        await ctx.db.batch([
          ...(row === undefined
            ? []
            : [
                ctx.db.delete(files).where(eq(files.path, from)),
                ctx.db
                  .insert(files)
                  .values({ ...row, path: `${ARCHIVE}/${String(entry.file)}` })
                  .onConflictDoUpdate({
                    target: files.path,
                    set: { original: row.original, view: row.view, thumb: row.thumb },
                  }),
              ]),
          ctx.db.delete(inspiration),
          ...rest.map((e, ord) =>
            ctx.db.insert(inspiration).values({ ord, data: JSON.stringify(e) }),
          ),
        ])
        ctx.log.info({}, 'inspiration archived')
        await exportAll(ctx)
        changed(ctx)
        return { archived: true }
      }),

      implement(setAppearancePrompt, async ({ prompt }, ctx) => {
        await saveSettings(ctx, { appearancePrompt: prompt })
        changed(ctx)
        return { saved: true }
      }),

      implement(judgeAppearance, async ({ id }, ctx) => {
        const { row, usd } = await judgeCheck(ctx, id)
        const scores = (parseJson(row.scores) ?? {}) as Record<string, unknown>
        return {
          overall: typeof scores.overall === 'number' ? scores.overall : 1,
          doNext: strings(parseJson(row.doNext)).length,
          model: row.model ?? '',
          usd,
        }
      }),

      // What the judge saw and said, for Silas (a reply under the check asks about it): never the
      // photo, and no AI call.
      implement(appearanceChecks, async ({ limit }, ctx) => {
        const n = Math.max(
          1,
          Math.min(APPEARANCE_CHECKS_MAX, Number(limit) || APPEARANCE_CHECKS_DEFAULT),
        )
        const rows = await ctx.db
          .select()
          .from(appearance)
          .where(isNotNull(appearance.judgedAt))
          .orderBy(desc(appearance.id))
          .limit(n)
        const wants = await ctx.wants()
        return {
          ok: true as const,
          on: wants.appearanceCheck === true,
          learned: linesOf(rows.find((r) => r.learned !== null)?.learned ?? null),
          checks: rows.map((r) => {
            const scores = parseJson(r.scores)
            const watch = parseJson(r.watch)
            return {
              weekOf: mondayOf(r.week),
              answeredOn: r.answeredAt === null ? null : ctx.dayOf(new Date(r.answeredAt)),
              scores:
                scores !== null && typeof scores === 'object' && !Array.isArray(scores)
                  ? Object.fromEntries(
                      Object.entries(scores).filter(
                        (e): e is [string, number] => typeof e[1] === 'number',
                      ),
                    )
                  : {},
              notes: strings(parseJson(r.notes)),
              doNext: strings(parseJson(r.doNext)).map((item, i) => {
                const words = Array.isArray(watch) ? (watch as unknown[])[i] : undefined
                return { item, youtube: typeof words === 'string' ? youtubeSearch(words) : null }
              }),
              previous: previousOf(r),
            }
          }),
        }
      }),

      implement(setCompare, async ({ on }, ctx) => {
        await saveSettings(ctx, { compare: on })
        await exportAll(ctx)
        changed(ctx)
        return { compare: on }
      }),

      implement(setPrompt, async ({ prompt }, ctx) => {
        await saveSettings(ctx, { prompt })
        await exportAll(ctx)
        changed(ctx)
        return { saved: true }
      }),

      implement(judge, async ({ index }, ctx) => {
        const { result } = await judgeCheckin(ctx, index)
        return {
          model: result.model,
          refsUsed: result.advice.refs_used,
          refNote: result.advice.ref_note,
          usd: result.usd,
        }
      }),
    ],
    events: [updated, checkedIn, appearanceChecked, progressRead],
    alerts: [check.ask],
    commands: [
      defineCommand({
        command: 'physique',
        description:
          'Your last check-in, "judge" to score today\'s, "look" for the appearance check, or "before" for a before and after. Send a photo captioned "physique" or "check in" to save one, or "candid" for a candid photo',
        // As physique.judge's, so the AI call fits (#679).
        timeoutMs: 200_000,
        run: async (arg, ctx) => {
          const asked = JUDGE_ARG.exec(arg.trim())
          if (asked !== null) return await judgeByMessage(ctx, asked[1])
          const look = LOOK_ARG.exec(arg.trim())
          if (look !== null) return await lookByMessage(ctx, look[1] !== undefined)
          if (BEFORE_ARG.test(arg.trim())) return await beforeAfterByMessage(ctx)
          // Candid photos (#682) are not check-ins.
          const all = (await list(ctx, checkins)).filter((e) => kindOf(e) === 'checkin')
          const last = [...all].sort((a, b) => String(a.date).localeCompare(String(b.date))).at(-1)
          const how = `Send a photo with **${PHOTO_KEYWORD}** or **check in** in its caption to save a check-in, such as "weekly check in", or **candid** for a candid photo.`
          if (last === undefined) return { text: `No check-ins yet. ${how}` }
          return {
            text: `Last check-in: **${String(last.date)}**, ${String(photosOf(last).length)} photo(s). ${how}`,
          }
        },
        // A photo whose caption says it is a check-in (#766: "physique", "check in") goes into
        // today's check-in from messages (#677), at no AI cost, with checkinNote() as its note. A
        // bare photo is Photos' (ADR-0041) and other words go to Silas. Kept in Physique's blobs,
        // like the widget's uploads, but as the original only: core has no image resizing
        // (ADR-0016), so there is no view or thumb. The reply's button judges the check-in it was
        // shown under, on the owner's press only (#679).
        // While an appearance check's ask is open (#686), any photo but a check-in one is its
        // answer, decided by that open ask, with no AI (ADR-0014).
        photo: {
          claim: async (photo, ctx) => {
            const note = checkinNote(photo.caption)
            if (note === null) {
              const open = await check.openAsk(ctx)
              if (open !== null) return `${APPEARANCE_ARG}${String(open.id)}`
            }
            return note
          },
          run: async (note, photo, ctx) => {
            const original = Buffer.from(photo.data).toString('base64')
            if (note.startsWith(APPEARANCE_ARG)) {
              return await answerAppearance(
                ctx,
                Number(note.slice(APPEARANCE_ARG.length)),
                original,
              )
            }
            // The kind (#682): "candid" or "check in" in the caption, else the check-in day.
            const kind = captionKind(photo.caption) ?? (await todayKind(ctx))
            const saved = await saveDoorPhoto(ctx, note, { original }, kind)
            // A check-in photo is labelled front, back or side once it is saved, with the photos
            // of the check-in it goes beside that have no label yet: one small AI call, and the
            // photo is kept whatever becomes of it. A candid photo isn't a pose: no label.
            const all = kind === 'checkin' ? await labelPair(ctx, saved.index, [saved.name]) : []
            const view = kind === 'checkin' ? await viewOfPhoto(ctx, saved.name) : null
            const open = 'Open Physique in the hub to see it.'
            const judged = `(up to ${String(MAX_JUDGE_PHOTOS)} are judged)`
            const savedAs =
              kind === 'checkin'
                ? `Saved as this week's check-in.${view === null ? '' : ` It is the **${view}** photo.`}`
                : 'Saved as a candid photo.'
            const noun = kind === 'checkin' ? 'check-in' : 'candid entry'
            const buttons = [
              [{ text: `Judge this ${noun}`, command: `/physique judge ${String(saved.index)}` }],
            ]
            // A caption that asks something is Silas's to answer too, after this reply (#1120):
            // one turn under the caps. A note asks nothing, and costs nothing.
            const ask = asksSomething(photo.caption) ? { ask: true as const } : {}
            // A check-in photo comes back beside the one from about four weeks earlier, as the
            // reply's picture, whenever there is one that far back; a candid photo never does.
            const pair = kind === 'checkin' ? await beforeAfterForDoor(ctx, all, saved) : null
            const withPair = (text: string): CommandReply => ({
              text: pair === null ? text : `${text}\n${pair.line}`,
              buttons,
              ...(pair === null ? {} : { photo: { mediaType: 'image/jpeg', data: pair.data } }),
              ...ask,
            })
            if (saved.joined) {
              return withPair(
                `${savedAs} Photo ${String(saved.photo)} in today's ${noun} ${judged}. ${open}`,
              )
            }
            if (saved.full) {
              return withPair(
                `${savedAs} Photo 1 of a new ${noun} for today: the last one has ${String(MAX_JUDGE_PHOTOS)} photos, the most that are judged. ${open}`,
              )
            }
            return withPair(`${savedAs} Photo 1 of a new ${noun} for today ${judged}. ${open}`)
          },
        },
      }),
    ],
    jobs: [
      defineJob({
        name: 'physique.export',
        description: "Writes Physique in v0.1's layout to the owner's export folders, if any.",
        schedule: '50 3 * * *',
        run: exportAll,
      }),
      defineJob({
        name: 'physique.appearance',
        description:
          'The weekly appearance check (#686): draws its moment, sends a due ask and closes an unanswered one. Does nothing while it is off.',
        schedule: '* * * * *',
        catchUp: false,
        quiet: true,
        run: check.tick,
      }),
      defineJob({
        name: 'physique.progress',
        description:
          'The weekly read of body change (#942): on Monday morning, reads the week just ended once if it had a check-in with photos. Does nothing while it is switched off.',
        schedule: '0 5 * * 1',
        run: weeklyRead,
      }),
      defineJob({
        name: 'physique.sides',
        description:
          'Labels the check-in photos that have no front, back or side label yet, newest first, a few a night. Does nothing, and asks no AI, once every photo has one.',
        schedule: '20 4 * * *',
        run: async (ctx) => {
          await labelWaiting(ctx, await list(ctx, checkins))
        },
      }),
    ],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default physiquePlugin()
