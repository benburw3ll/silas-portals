// The day's training (the owner's ask, 2026-11-22): which split days the owner trained on the meal
// day in progress, or Rest. Silas logs it from chat (meal.train), the body's chips switch it, the
// `meal.training` nudge asks for it at the time set while nothing is logged, and a food ticked in
// chat from `trainingAskAfter` on asks for it in Silas's reply, once a day. `met` and the nudge's
// text read the stored day as remind.ts does, never catching up. No AI; logs hold counts only.
import { ActionError, MAX_NUDGE_TEXT_CHARS, type PluginContext, type PortalKnows } from '@silas/sdk'
import { desc, eq } from 'drizzle-orm'
import { REST, trainingChoices, type Day } from '../contract.ts'
import { readPlan } from './plan.ts'
import { mealDayOf } from './remind.ts'
import { history, state } from './schema.ts'
import { DAY_TURNS_AT_HOUR, dayDate, localSeconds, mondayOf, weekdayOf } from './week.ts'

/** The nudge that asks, and the wants it and the chat question read. */
export const TRAINING_NUDGE = 'meal.training'
export const TRAINING_AT = 'trainingAt'
export const TRAINING_ASK_AFTER = 'trainingAskAfter'

/** A name as plain words: lower case, "&" as "and", anything else between words a space. */
const wordsOf = (s: string): string =>
  s
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

/** What the owner may say for a rest day. */
const RESTING = new Set(['rest', 'rest day', 'off', 'day off', 'off day', 'no gym', 'none'])

/** Whether what is logged is a rest day alone. */
export const isRest = (trained: readonly string[]): boolean =>
  trained.length === 1 && wordsOf(trained[0] ?? '') === 'rest'

/**
 * The day's training from what the owner said: each name matched to the split's days (the same
 * words, else the one day whose words hold it, or that it holds), a rest word to Rest, in the
 * split's order with no twins. A name that fits none, or more than one, is refused with the
 * choices. With no split at all, a name is kept as it was said.
 */
export function trainingFrom(said: readonly string[], split: readonly string[]): string[] {
  const choices = trainingChoices(split)
  const rest = choices.find((c) => wordsOf(c) === 'rest') ?? REST
  const picked = new Set<string>()
  for (const raw of said) {
    const w = wordsOf(raw)
    if (w === '') continue
    if (RESTING.has(w)) {
      picked.add(rest)
      continue
    }
    const exact = choices.find((c) => wordsOf(c) === w)
    if (exact !== undefined) {
      picked.add(exact)
      continue
    }
    const fits = choices.filter((c) => {
      const cw = ` ${wordsOf(c)} `
      return cw.includes(` ${w} `) || ` ${w} `.includes(cw)
    })
    const [only] = fits
    if (fits.length === 1 && only !== undefined) picked.add(only)
    else if (fits.length > 1) {
      throw new ActionError(
        'ambiguous',
        `"${raw}" fits more than one split day: ${fits.join(', ')}.`,
        409,
      )
    } else if (split.length === 0) picked.add(raw.trim())
    else {
      throw new ActionError(
        'not_found',
        `No split day matches "${raw}". The split: ${choices.join(', ')}.`,
        404,
      )
    }
  }
  const order = [...choices, ...[...picked].filter((p) => !choices.includes(p))]
  return order.filter((c) => picked.has(c))
}

/** Minutes into the meal day, which runs from DAY_TURNS_AT_HOUR to the same hour the next day. */
const intoMealDay = (hhmm: string): number => {
  const m = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))
  return (m - DAY_TURNS_AT_HOUR * 60 + 24 * 60) % (24 * 60)
}

/** Whether it is `after` ("HH:MM") or later in the meal day: 23:30 and 01:00 are after 17:00. */
export const pastTime = (now: Date, timeZone: string, after: string): boolean =>
  intoMealDay(localSeconds(now, timeZone).slice(11, 16)) >= intoMealDay(after)

/** What meal.check asks Silas to end its reply with: the question, with the split's days. */
export function trainingQuestion(split: readonly string[]): string {
  const which =
    split.length === 0
      ? 'what they trained, or whether it was a rest day'
      : `which split day (${trainingChoices(split).join(', ')})`
  return `The day's training isn't logged yet. End your reply with one short question, in your own words: did they hit the gym today, and ${which}? Log the answer with meal_train.`
}

/** The nudge's message: the question and the split's days to pick from. */
export function trainingText(split: readonly string[]): string | null {
  if (split.length === 0) return null
  const text = `**Did you hit the gym today?** ${trainingChoices(split).join(' · ')}\nReply with the day you trained, or Rest, and I'll log it.`
  return text.length <= MAX_NUDGE_TEXT_CHARS ? text : null
}

/**
 * The run's day as the tables have it: ended (End day or the 04:00 turn logged it), or what is
 * logged for it. A stored day behind the run's day has nothing logged for it yet: the next read
 * moves on with nothing trained.
 */
async function trainingOn(
  ctx: PluginContext,
  runDay: string,
): Promise<{ ended: true } | { ended: false; trained: string[] }> {
  const day = mealDayOf(ctx, runDay)
  const [ended] = await ctx.db
    .select({ id: history.id })
    .from(history)
    .where(eq(history.date, day))
    .orderBy(desc(history.id))
    .limit(1)
  if (ended !== undefined) return { ended: true }
  const [s] = await ctx.db.select().from(state).where(eq(state.id, 1))
  const today = ctx.dayOf()
  const week = s?.week ?? mondayOf(today)
  const cur = s === undefined ? weekdayOf(today) : (s.cur as Day)
  if (s === undefined || dayDate(week, cur) !== day) return { ended: false, trained: [] }
  return { ended: false, trained: s.trained }
}

/** Whether `trainingAt` is met on `day`: something is logged for it, or it ended. */
export async function trainingMet(day: string, ctx: PluginContext): Promise<boolean> {
  const d = await trainingOn(ctx, day)
  return d.ended || d.trained.length > 0
}

/**
 * The `meal.training` message for the run's day: '' when something is logged or the day ended,
 * else the question with the split's days; null (the declared text) with no split, or one too
 * long to list.
 */
export const trainingNudgeText = async (
  run: Parameters<NonNullable<PortalKnows['nudgeText']>>[0],
  ctx: PluginContext,
): Promise<string | null> => {
  if (await trainingMet(run.day, ctx)) return ''
  const text = trainingText((await readPlan(ctx)).split)
  ctx.log.info({ listed: text !== null }, 'training question built')
  return text
}
