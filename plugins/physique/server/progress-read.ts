// Claude's weekly read of body change (#942): a week's newest check-in photos against
// earlier check-ins' photos, with the weeks in numbers, through ctx.ai like "Judge me".
import { ActionError, type AiContent, type PluginContext } from '@silas/sdk'
import { z } from 'zod'
import {
  PROGRESS_TRENDS,
  ProgressRead,
  type ProgressChangeT,
  type ProgressReadT,
  type ProgressT,
  type ProgressWeekT,
} from '../contract.ts'
import { photosOf } from './files.ts'
import {
  JUDGE_MAX_TOKENS,
  JUDGE_MODEL,
  MAX_SENT_BYTES,
  photoContent,
  type JudgeImage,
} from './judge.ts'
import { entryImages, loadCheckins } from './photos-load.ts'
import { viewOf } from './sides.ts'

export interface BodyReadArgs {
  /** The Monday that starts the week read. */
  weekOf: string
  /** The check-in whose photos are "now": the week's newest with photos, by index. */
  now: number
  /** Earlier check-ins with photos to compare against, by index, newest first (at most 2). */
  earlier: number[]
  /** The numbers up to that week. */
  progress: ProgressT
}

export interface BodyReadResult {
  read: ProgressReadT
  usd: number
}

/** The most images one read sends: "now" first, then each earlier check-in's share. */
export const MAX_READ_IMAGES = 6
/** The weeks of numbers the read is given, newest first. */
export const READ_WEEKS = 12

/** The regions read: the score categories but Grooming and Overall. */
export const READ_REGIONS = ['Shoulders/arms', 'Chest', 'Back width', 'Midsection'] as const
type ReadRegion = (typeof READ_REGIONS)[number]

const Region = z.object({
  trend: z.enum(PROGRESS_TRENDS),
  note: z.string().describe('One short sentence.'),
})
/** What Claude answers; turned into a ProgressRead. */
export const BodyRead = z.object({
  summary: z.string().describe('One short plain paragraph: what changed, and how sure you are.'),
  regions: z.object({
    shoulders_arms: Region,
    chest: Region,
    back_width: Region,
    midsection: Region,
  }),
  with_weight: z
    .string()
    .describe(
      'How the photos fit the weight trend: fat loss, gain or recomposition. Empty when no weight trend is given.',
    ),
  confidence: z.enum(['low', 'medium', 'high']),
  next: z.array(z.string()).describe('One to three things to focus on next.'),
})
type BodyRead = z.infer<typeof BodyRead>

const KEYS: Record<ReadRegion, keyof BodyRead['regions']> = {
  'Shoulders/arms': 'shoulders_arms',
  Chest: 'chest',
  'Back width': 'back_width',
  Midsection: 'midsection',
}

/** The system prompt; the line about views only when a photo sent carries one. */
const systemOf = (views: boolean): string =>
  [
    'You are a constructive fitness coach reading how my body has changed over time.',
    'You get photos of me from my newest check-in (NOW) and from earlier check-ins (EARLIER, and FIRST for my first check-in with photos), each labelled with its date, and my weekly numbers.',
    `Compare the photos region by region: ${READ_REGIONS.join(', ')}. A trend is better, worse or same; it is unclear when the photos can't show it, because the region is hidden or the photos are too different to compare.`,
    ...(views
      ? [
          'A photo may come under a line naming its view (front, back or side): compare a view with the same view of the other check-ins.',
        ]
      : []),
    'Lighting, pose, angle, distance and pump change how a body looks. When they differ between the photos, lower your confidence and say so in the summary.',
    'Read the photos together with the numbers, and say in with_weight whether they look like fat loss, gain or recomposition. Leave with_weight empty when there is no weight trend.',
    'Write plainly, kindly and directly, in short sentences. Make no medical claims, and never state a body-fat percentage as a fact.',
    'In next, give one to three concrete things to focus on: training, food, or how to take the next photos.',
  ].join(' ')

const ISO_DAY = /^\d{4}-\d{2}-\d{2}/
const one = (v: number) => String(Math.round(v * 10) / 10)
const signed = (v: number) => (v > 0 ? `+${one(v)}` : one(v))

function scoresText(scores: Readonly<Record<string, number>>, sign: boolean): string {
  return Object.entries(scores)
    .map(([k, v]) => `${k} ${sign ? signed(v) : one(v)}`)
    .join(', ')
}

function changeText(c: ProgressChangeT, unit: string): string {
  const parts: string[] = []
  if (c.weight !== null) {
    let w = `weight ${signed(c.weight)} ${unit}`
    if (c.weightPerWeek !== null) w += ` (${signed(c.weightPerWeek)} ${unit} a week)`
    parts.push(w)
  }
  if (c.scores !== null) parts.push(`scores ${scoresText(c.scores, true)}`)
  return parts.length === 0 ? 'no data at both ends' : parts.join('; ')
}

function weekText(w: ProgressWeekT, unit: string): string {
  const weight =
    w.weight === null
      ? 'no weight'
      : `average weight ${one(w.weight)} ${unit} from ${String(w.weighIns)} weigh-in(s)`
  const scores = w.scores === null ? 'not judged' : `scores ${scoresText(w.scores, false)}`
  return `${weight}; ${scores}; ${String(w.photos)} photo(s)`
}

/** The weeks in numbers, in the owner's unit: the line, the changes and the last READ_WEEKS weeks. */
export function numbersText(p: ProgressT, weightTrend: boolean): string {
  const lines = [`My numbers (weights in ${p.unit}):`]
  if (p.line !== '') lines.push(`Trend: ${p.line}`)
  for (const c of p.changes) {
    lines.push(
      `Change over ${String(c.weeks)} week(s), from the week of ${c.from}: ${changeText(c, p.unit)}.`,
    )
  }
  const weeks = p.weeks.slice(0, READ_WEEKS)
  if (weeks.length > 0) {
    lines.push('Weeks, newest first:')
    for (const w of weeks) lines.push(`- week of ${w.weekOf}: ${weekText(w, p.unit)}`)
  }
  if (!weightTrend) lines.push('There is no weight trend.')
  return lines.join('\n')
}

/** A check-in's images Claude can be sent, at most `max`: an image over the API's limit is skipped. */
async function sendable(
  ctx: PluginContext,
  entry: Record<string, unknown>,
  max: number,
): Promise<JudgeImage[]> {
  return (await entryImages(ctx, entry))
    .filter((i) => i.data.length <= MAX_SENT_BYTES)
    .slice(0, max)
}

/**
 * Reads what changed: check-in `now`'s photos first, then each earlier check-in's, at most
 * MAX_READ_IMAGES in all, with the numbers. Refuses with no AI call when check-in `now` has no
 * photos to send (`no_photos`) or no earlier check-in has any (`no_earlier`).
 */
export async function readBodyChange(
  ctx: PluginContext,
  args: BodyReadArgs,
): Promise<BodyReadResult> {
  const all = await loadCheckins(ctx)
  const nowEntry = all[args.now]
  if (nowEntry === undefined) throw new ActionError('not_found', 'That check-in isn’t there.', 404)
  const earlier = [...new Set(args.earlier)].filter((i) => i !== args.now && all[i] !== undefined)
  const per = Math.max(1, Math.floor(MAX_READ_IMAGES / (1 + earlier.length)))
  const firstWithPhotos = all.findIndex((e) => photosOf(e).length > 0)

  const nowPhotos = await sendable(ctx, nowEntry, per)
  if (nowPhotos.length === 0) {
    throw new ActionError('no_photos', 'This week’s check-in has no photos to read.', 409)
  }
  const dateOf = (i: number) => {
    const date = all[i]?.date
    return typeof date === 'string' ? date : ''
  }
  const groups: { label: string; date: string; photos: JudgeImage[] }[] = [
    { label: 'NOW', date: dateOf(args.now), photos: nowPhotos },
  ]
  let sent = nowPhotos.length
  for (const i of earlier) {
    const entry = all[i]
    if (entry === undefined || sent >= MAX_READ_IMAGES) break
    const photos = await sendable(ctx, entry, Math.min(per, MAX_READ_IMAGES - sent))
    if (photos.length === 0) continue
    groups.push({ label: i === firstWithPhotos ? 'FIRST' : 'EARLIER', date: dateOf(i), photos })
    sent += photos.length
  }
  if (groups.length < 2) {
    throw new ActionError(
      'no_earlier',
      'There is no earlier check-in with photos to compare this week’s against.',
      409,
    )
  }

  const weightTrend = args.progress.changes.some((c) => c.weight !== null)
  const content: AiContent[] = [
    {
      type: 'text',
      text: `Here are photos of ME from ${String(groups.length)} check-ins, newest first, for the week of ${args.weekOf}. What changed?\n\n${numbersText(args.progress, weightTrend)}`,
    },
  ]
  for (const g of groups) {
    content.push(
      {
        type: 'text',
        text: `${g.label}: check-in of ${g.date}, ${String(g.photos.length)} photo(s)`,
      },
      ...photoContent(g.photos),
    )
  }
  const reply = await ctx.ai.askJson(BodyRead, {
    model: JUDGE_MODEL,
    effort: 'medium',
    maxTokens: JUDGE_MAX_TOKENS,
    system: systemOf(groups.some((g) => g.photos.some((p) => viewOf(p.side) !== null))),
    messages: [{ role: 'user', content }],
  })
  const out = reply.output
  const withWeight = out.with_weight.trim()
  const read = ProgressRead.parse({
    weekOf: args.weekOf,
    summary: out.summary.trim(),
    regions: READ_REGIONS.map((region) => ({ region, ...out.regions[KEYS[region]] })),
    withWeight: weightTrend && withWeight !== '' ? withWeight : null,
    confidence: out.confidence,
    next: out.next.slice(0, 3),
    compared: groups.map((g) => g.date.slice(0, 10)).filter((d) => ISO_DAY.test(d)),
    judgedAt: ctx.now().toISOString(),
    model: reply.model,
  })
  return { read, usd: reply.usd }
}
