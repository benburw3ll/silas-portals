// People's birthday texts (#1006): `met` for the `textAt` want, and the text of the
// `people.birthdays` nudge at the moment it is sent, from the portal's own tables only. Both take
// the run's day from the engine, and dates.ts says whose birthday falls on it (a 29 February one
// on 28 February in a year without it) and whose is exactly `daysAhead` days away, which counts
// back from that same day. Only people with `remind` on who are not archived are ever in a text.
// The text itself is a pure function, tested without a clock. No AI here: nudgeText runs within a
// hook's second, so the ahead people's gift ideas (#1127) are worked out before by gifts.ts's job
// into people_gift_ideas, and only read here. Logs hold counts, never a name, a note or a gift
// idea.
import { MAX_NUDGE_TEXT_CHARS, type PluginContext, type PortalKnows } from '@silas/sdk'
import { eq } from 'drizzle-orm'
import {
  GIFT_IDEA_CHARS,
  type BirthdayTexts,
  type Person,
  type UpcomingBirthday,
} from '../contract.ts'
import { inDaysLabel, shortDay, upcomingBirthdays } from '../dates.ts'
import { giftIdeas } from './schema.ts'
import { loadPeople, noteCount } from './store.ts'

/** The nudge whose text this builds, and the wants it reads. */
export const BIRTHDAYS_NUDGE = 'people.birthdays'
export const TEXT_AT = 'textAt'
export const DAYS_AHEAD = 'daysAhead'
/** How many gift ideas an ahead line carries. */
export const GIFTS_IN_TEXT = 2
/** An ahead person with notes and no ideas kept for the day: the owner can still ask. */
export const ASK_SILAS = 'Ask Silas for gift ideas'

const FOOT = '/people shows everyone coming up.'
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

/** The texts' wants as the owner set them; null for one with no goal. */
export async function birthdayTexts(ctx: PluginContext): Promise<BirthdayTexts> {
  const wants = await ctx.wants()
  const at = wants[TEXT_AT]
  const ahead = wants[DAYS_AHEAD]
  return {
    at: typeof at === 'string' && TIME.test(at) ? at : null,
    daysAhead:
      typeof ahead === 'number' && Number.isInteger(ahead) && ahead >= 1 && ahead <= 30
        ? ahead
        : null,
  }
}

/** Whose birthdays a day's text names: on the day itself, and exactly `daysAhead` days away. */
export interface Texted {
  today: UpcomingBirthday[]
  ahead: UpcomingBirthday[]
}

/** Who a text on `day` names, among the people with `remind` on who are not archived. */
export function textedOn(people: readonly Person[], day: string, daysAhead: number | null): Texted {
  const coming = upcomingBirthdays(
    people.filter((p) => p.remind),
    day,
    daysAhead ?? 0,
  )
  return {
    today: coming.filter((b) => b.inDays === 0),
    ahead: daysAhead === null ? [] : coming.filter((b) => b.inDays === daysAhead),
  }
}

/** One line, at most `max` characters, cut at a word and marked with "…". */
function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= max) return flat
  const space = flat.lastIndexOf(' ', max - 1)
  return `${flat.slice(0, space > 0 ? space : max - 1).trimEnd()}…`
}

/** "A · B · +2 more": as many whole items after `prefix` as fit in `max`. */
function fitted(prefix: string, items: readonly string[], max: number): string {
  for (let shown = items.length; shown > 1; shown--) {
    const left = items.length - shown
    const line = `${prefix}${items.slice(0, shown).join(' · ')}${left > 0 ? ` · +${String(left)} more` : ''}`
    if (line.length <= max) return line
  }
  const left = items.length - 1
  return clip(`${prefix}${items[0] ?? ''}${left > 0 ? ` · +${String(left)} more` : ''}`, max)
}

const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** What an ahead line says about gifts: its ideas, ASK_SILAS for an empty list, or nothing. */
function giftPart(ideas: readonly string[] | undefined): string {
  if (ideas === undefined) return ''
  if (ideas.length === 0) return `. ${ASK_SILAS}`
  const shown = ideas.slice(0, GIFTS_IN_TEXT).map((g) => clip(g, GIFT_IDEA_CHARS))
  return `. Gift ideas: ${shown.join(' · ')}`
}

/**
 * The text: "🎂 Today: Person A turns 31 · Person C", then a line per person `daysAhead` away
 * ("In 7 days (Sat 29 Nov): Person B, turns 40. Gift ideas: a climbing book · tea"), then the
 * /people line. Within MAX_NUDGE_TEXT_CHARS, cut at a line end; '' when no one is named.
 * `gifts` holds the ahead people's gift ideas by person id: an empty list for one with notes but
 * no ideas, whose line says ASK_SILAS; nothing for one without notes. Today's line carries none.
 */
export function birthdayText(
  texted: Texted,
  gifts: ReadonlyMap<string, readonly string[]> = new Map(),
): string {
  if (texted.today.length === 0 && texted.ahead.length === 0) return ''
  const room = MAX_NUDGE_TEXT_CHARS - FOOT.length - 1
  const lines: string[] = []
  let used = 0
  const push = (line: string): boolean => {
    const cost = line.length + 1
    if (used + cost > room) return false
    lines.push(line)
    used += cost
    return true
  }
  if (texted.today.length > 0) {
    const names = texted.today.map((b) =>
      b.turns === null ? b.name : `${b.name} turns ${String(b.turns)}`,
    )
    push(fitted('🎂 Today: ', names, room - 1))
  }
  for (const b of texted.ahead) {
    const line =
      `${upper(inDaysLabel(b.inDays))} (${shortDay(b.on)}): ${b.name}` +
      (b.turns === null ? '' : `, turns ${String(b.turns)}`) +
      giftPart(gifts.get(b.personId))
    if (!push(clip(line, room - 1))) break
  }
  return [...lines, FOOT].join('\n')
}

/** A kept row's ideas: '[]', or anything that is not a list of strings, is none. */
export function keptIdeas(json: string): string[] {
  try {
    const parsed: unknown = JSON.parse(json)
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === 'string') : []
  } catch {
    return []
  }
}

/**
 * Whether `textAt` is met on `day`: true when the day has nothing to say (no birthday on it and
 * none exactly `daysAhead` days away), so no run sends an empty message. False for any other want.
 */
export const met: NonNullable<PortalKnows['met']> = async (want, day, ctx) => {
  if (want.name !== TEXT_AT) return false
  const { daysAhead } = await birthdayTexts(ctx)
  const texted = textedOn(await loadPeople(ctx), day, daysAhead)
  return texted.today.length === 0 && texted.ahead.length === 0
}

/**
 * The `people.birthdays` message for the run's day, each ahead person with the gift ideas the job
 * kept for that day, or ASK_SILAS when they have notes but none were kept: '' when no one is left
 * to name (archived or switched off since `met` ran).
 */
export const nudgeText: NonNullable<PortalKnows['nudgeText']> = async (run, ctx) => {
  if (run.nudge !== BIRTHDAYS_NUDGE) return null
  const { daysAhead } = await birthdayTexts(ctx)
  const texted = textedOn(await loadPeople(ctx), run.day, daysAhead)
  const gifts = new Map<string, string[]>()
  if (texted.ahead.length > 0) {
    const rows = await ctx.db
      .select({ personId: giftIdeas.personId, ideas: giftIdeas.ideas })
      .from(giftIdeas)
      .where(eq(giftIdeas.day, run.day))
    const kept = new Map(rows.map((r) => [r.personId, keptIdeas(r.ideas)]))
    for (const b of texted.ahead) {
      const ideas = kept.get(b.personId) ?? []
      if (ideas.length > 0 || (await noteCount(ctx, b.personId)) > 0) gifts.set(b.personId, ideas)
    }
  }
  const text = birthdayText(texted, gifts)
  const withIdeas = [...gifts.values()].filter((g) => g.length > 0).length
  ctx.log.info(
    {
      today: texted.today.length,
      ahead: texted.ahead.length,
      withIdeas,
      ask: gifts.size - withIdeas,
      chars: text.length,
    },
    'birthday text built',
  )
  return text
}
