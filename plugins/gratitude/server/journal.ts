// The journal worked out the way v0.1 does it: the latest row wins for each day and slot, the
// tracker counts as its Stats() does, and the prompts are tidied as gratitude-ai.ps1 tidies them.
// Plus what v0.1 didn't have: a bounded input for the reflection, so its cost stays flat.
import type { Row } from './files.ts'

const MS_PER_DAY = 86_400_000
export const addDays = (day: string, n: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * MS_PER_DAY).toISOString().slice(0, 10)

/** The latest text for each day and slot, oldest day first, slots in order. */
export function latest(rows: readonly Row[]): { date: string; number: number; text: string }[] {
  const by = new Map<string, { date: string; number: number; text: string }>()
  for (const r of rows)
    by.set(`${r.day}|${String(r.slot)}`, { date: r.day, number: r.slot, text: r.text })
  return [...by.values()].sort((a, b) => a.date.localeCompare(b.date) || a.number - b.number)
}

/** v0.1's tracker: days with entries, entries, full days, and the streak up to today. */
export function tracker(rows: readonly Row[], today: string) {
  const days = new Map<string, Set<number>>()
  for (const r of rows) {
    if ((r.correction ? '(correction) ' : '') + r.text === '') continue
    days.set(r.day, (days.get(r.day) ?? new Set()).add(r.slot))
  }
  let things = 0
  let full = 0
  for (const slots of days.values()) {
    things += slots.size
    if (slots.size >= 3) full++
  }
  let day = days.has(today) ? today : addDays(today, -1)
  let streak = 0
  while (days.has(day)) {
    streak++
    day = addDays(day, -1)
  }
  return { lists: days.size, things, full, streak }
}

/** Today's three slots: the latest text in each, or null. */
export function slotsOf(
  rows: readonly Row[],
  today: string,
): [string | null, string | null, string | null] {
  const s: [string | null, string | null, string | null] = [null, null, null]
  for (const r of rows) if (r.day === today) s[r.slot - 1] = r.text
  return s
}

/** v0.1's prompts until today's are written. */
export const DEFAULT_PROMPTS: [string, string, string] = [
  'Something that made you smile.',
  "Someone you're thankful for.",
  'A small thing that went right.',
]

const ELLIPSIS = '…'

/**
 * gratitude-ai.ps1's tidying: no trailing ? . ! or …, three dots become …, end with exactly one
 * …, at most 50 characters, and only prompts longer than 3. Null unless exactly three are left.
 */
export function tidyPrompts(raw: readonly string[]): [string, string, string] | null {
  const out = raw
    .map((p) => {
      let t = p.trim().replace(/[?.!…]+$/u, '')
      t = t.replace(/\.\.\.$/, ELLIPSIS)
      t = `${t.replace(/[?.! ]+$/, '')}${ELLIPSIS}`
      if (t.length > 50) t = `${t.slice(0, 48).trimEnd()}${ELLIPSIS}`
      return t
    })
    .filter((t) => t.length > 3)
    .slice(0, 3)
  return out.length === 3 ? [out[0] ?? '', out[1] ?? '', out[2] ?? ''] : null
}

/** How much of the journal a reflection may read: the newest entries, up to both limits. */
export const REFLECTION_BUDGET = { entries: 150, chars: 12_000, previousChars: 3_000 }

export interface ReflectionInput {
  /** Counts over the whole journal. */
  stats: { days: number; entries: number; full: number; streak: number; since: string | null }
  /** The newest entries that fit the budget, oldest first. */
  entries: { date: string; number: number; text: string }[]
  /** How many entries there are in all. */
  total: number
}

/** The bounded input: whole-journal counts plus the newest entries within the budget. */
export function reflectionInput(rows: readonly Row[], today: string): ReflectionInput {
  const all = latest(rows).filter((e) => e.text.trim() !== '')
  const t = tracker(rows, today)
  const picked: typeof all = []
  let chars = 0
  for (let i = all.length - 1; i >= 0; i--) {
    const e = all[i]
    if (e === undefined) continue
    const line = lineOf(e)
    if (
      picked.length >= REFLECTION_BUDGET.entries ||
      chars + line.length + 1 > REFLECTION_BUDGET.chars
    )
      break
    picked.unshift(e)
    chars += line.length + 1
  }
  return {
    stats: {
      days: t.lists,
      entries: all.length,
      full: t.full,
      streak: t.streak,
      since: all[0]?.date ?? null,
    },
    entries: picked,
    total: all.length,
  }
}

/** "2026-11-03 #2: text", as v0.1 lists entries for the reflection. */
export const lineOf = (e: { date: string; number: number; text: string }): string =>
  `${e.date} #${String(e.number)}: ${e.text.trim()}`
