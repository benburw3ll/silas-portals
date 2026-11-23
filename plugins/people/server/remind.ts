// People's birthday texts (#1006): `met` for the `textAt` want, and the text of the
// `people.birthdays` nudge at the moment it is sent, from the portal's own tables only. Both take
// the run's day from the engine, and dates.ts says whose birthday falls on it (a 29 February one
// on 28 February in a year without it) and whose is exactly `daysAhead` days away, which counts
// back from that same day. Only people with `remind` on who are not archived are ever in a text.
// The text itself is a pure function, tested without a clock. No AI. Logs hold counts, never a
// name, a note or a gift idea.
import { MAX_NUDGE_TEXT_CHARS, type PluginContext, type PortalKnows } from '@silas/sdk'
import type { BirthdayTexts, Person, UpcomingBirthday } from '../contract.ts'
import { inDaysLabel, shortDay, upcomingBirthdays } from '../dates.ts'
import { loadNotes, loadPeople } from './store.ts'

/** The nudge whose text this builds, and the wants it reads. */
export const BIRTHDAYS_NUDGE = 'people.birthdays'
export const TEXT_AT = 'textAt'
export const DAYS_AHEAD = 'daysAhead'
/** The most gift ideas an ahead line repeats, newest first, and the longest each may be. */
export const GIFTS_SHOWN = 2
export const GIFT_CHARS = 60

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

/**
 * The text: "🎂 Today: Person A turns 31 · Person C", then a line per person `daysAhead` away
 * ("In 7 days (Sat 29 Nov): Person B, turns 40. Gift ideas: a climbing book · tea"), then the
 * /people line. Within MAX_NUDGE_TEXT_CHARS, cut at a line end; '' when no one is named.
 * `gifts` holds each ahead person's newest gift ideas by person id.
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
    const ideas = (gifts.get(b.personId) ?? [])
      .slice(0, GIFTS_SHOWN)
      .map((g) => clip(g, GIFT_CHARS))
    const line =
      `${upper(inDaysLabel(b.inDays))} (${shortDay(b.on)}): ${b.name}` +
      (b.turns === null ? '' : `, turns ${String(b.turns)}`) +
      (ideas.length === 0 ? '' : `. Gift ideas: ${ideas.join(' · ')}`)
    if (!push(clip(line, room - 1))) break
  }
  return [...lines, FOOT].join('\n')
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
 * The `people.birthdays` message for the run's day, with each ahead person's two newest gift
 * ideas: '' when no one is left to name (archived or switched off since `met` ran).
 */
export const nudgeText: NonNullable<PortalKnows['nudgeText']> = async (run, ctx) => {
  if (run.nudge !== BIRTHDAYS_NUDGE) return null
  const { daysAhead } = await birthdayTexts(ctx)
  const texted = textedOn(await loadPeople(ctx), run.day, daysAhead)
  const gifts = new Map<string, string[]>()
  for (const b of texted.ahead) {
    const notes = await loadNotes(ctx, b.personId)
    gifts.set(
      b.personId,
      notes
        .filter((n) => n.kind === 'gift')
        .slice(0, GIFTS_SHOWN)
        .map((n) => n.text),
    )
  }
  const text = birthdayText(texted, gifts)
  ctx.log.info(
    { today: texted.today.length, ahead: texted.ahead.length, chars: text.length },
    'birthday text built',
  )
  return text
}
