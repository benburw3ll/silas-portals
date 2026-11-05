// The journal's exports, in v0.1's formats, as its SaveEntry and the hub's gratitudeAdd wrote
// them:
// - gratitude-all.csv: "date,number,text,saved_at", append-only, the text always quoted, a
//   rewritten slot saved again with a "(correction) " prefix;
// - gratitude-<year>.md: "# Gratitude <year>", then per day "## YYYY-MM-DD Ddd" and "n. text";
// - reflections/reflection-<day>.md: each reflection of the day, separated by "---".
// UTF-8 without a BOM, LF line endings.
import type { z } from 'zod'
import type { Reflection } from '../contract.ts'

export interface Row {
  day: string
  slot: number
  /** Without the "(correction) " prefix. */
  text: string
  correction: boolean
  /** saved_at as written: the local time, v0.1's widget or hub format, or empty. */
  savedAt: string
}

export const CSV_FILE = 'gratitude-all.csv'
export const mdFile = (year: string): string => `gratitude-${year}.md`
export const reflectionFile = (day: string): string => `reflections/reflection-${day}.md`

const CSV_HEADER = 'date,number,text,saved_at'
const CORRECTION = '(correction) '
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

/** "Mon", as .NET's invariant 'ddd' writes the weekday. */
export const weekday = (day: string): string =>
  WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()] ?? ''

const fullText = (r: Row) => (r.correction ? CORRECTION : '') + r.text

export function renderCsv(rows: readonly Row[]): string {
  const line = (r: Row) =>
    `${r.day},${String(r.slot)},"${fullText(r).replaceAll('"', '""')}",${r.savedAt}\n`
  return `${CSV_HEADER}\n${rows.map(line).join('')}`
}

/** The years the rows cover, oldest first: one markdown file each. */
export const yearsOf = (rows: readonly Row[]): string[] =>
  [...new Set(rows.map((r) => r.day.slice(0, 4)))].sort()

/** A year's markdown file, as v0.1 appends to it: a header whenever the day changes. */
export function renderMd(rows: readonly Row[], year: string): string {
  let out = `# Gratitude ${year}\n`
  let last: string | null = null
  for (const r of rows) {
    if (r.day.slice(0, 4) !== year) continue
    const header = `## ${r.day} ${weekday(r.day)}`
    if (header !== last) {
      out += `\n${header}\n\n`
      last = header
    }
    out += `${String(r.slot)}. ${fullText(r)}\n`
  }
  return out
}

const SECTIONS = [
  ['going_for_you', 'What you have going for you'],
  ['patterns_to_be_proud_of', 'Patterns to be proud of'],
  ['suggestions', 'Small next steps'],
] as const

/** One reflection as v0.1's reflection-ai.ps1 writes it into the day's file. */
export function renderReflection(r: {
  day: string
  /** "2026-11-03 7:05 PM", in the owner's time zone. */
  savedLabel: string
  count: number
  model: string
  reflection: z.output<typeof Reflection>
}): string {
  const { reflection: j } = r
  let md = `# Reflection ${r.day}\n\n_Saved ${r.savedLabel} · based on ${String(r.count)} entries · ${r.model}_\n\n**${j.headline}**\n`
  if (j.note !== undefined && j.note !== '') md += `\n> ${j.note}\n`
  for (const [key, title] of SECTIONS) {
    md += `\n## ${title}\n\n${j[key].map((i) => `- ${i}`).join('\n')}\n`
  }
  return md
}

/** The day's reflection file with one more reflection, as v0.1 appends them. */
export const appendReflection = (existing: string | null, md: string): string =>
  existing === null ? md : `${existing}\n---\n\n${md}`
