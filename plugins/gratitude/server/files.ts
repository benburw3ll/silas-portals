// v0.1's journal files in `Documents\Gratitude`, read and written as its SaveEntry and the hub's
// gratitudeAdd write them, byte for byte:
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
  /** saved_at exactly as v0.1 wrote it: the widget's 'o' format, the hub's, or empty. */
  savedAt: string
}

export const CSV_FILE = 'gratitude-all.csv'
export const mdFile = (year: string): string => `gratitude-${year}.md`
export const reflectionFile = (day: string): string => `reflections/reflection-${day}.md`

const CSV_HEADER = 'date,number,text,saved_at'
const CORRECTION = '(correction) '
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

/** One CSV record's fields; quotes may wrap a field and "" is a quote, as Import-Csv reads. */
export function csvFields(line: string): string[] {
  const out: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line.charAt(i)
    if (quoted) {
      if (ch === '"' && line.charAt(i + 1) === '"') {
        field += '"'
        i++
      } else if (ch === '"') quoted = false
      else field += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') {
      out.push(field)
      field = ''
    } else field += ch
  }
  out.push(field)
  return out
}

export function isDay(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

/** "Mon", as .NET's invariant 'ddd' writes the weekday. */
export const weekday = (day: string): string =>
  WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()] ?? ''

const stripBom = (s: string) => s.replace(/^\uFEFF/, '')

/** Every valid row, in file order; rows with a bad date or slot are skipped, as v0.1 does. */
export function parseCsv(text: string): Row[] {
  const lines = stripBom(text).split(/\r?\n/)
  const header = csvFields(lines[0] ?? '').map((h) => h.trim())
  const col = (name: string) => header.indexOf(name)
  const [iDate, iNum, iText, iAt] = [col('date'), col('number'), col('text'), col('saved_at')]
  const rows: Row[] = []
  for (const line of lines.slice(1)) {
    if (line === '') continue
    const f = csvFields(line)
    const day = f[iDate] ?? ''
    const num = f[iNum] ?? ''
    if (!isDay(day) || !/^[123]$/.test(num)) continue
    const raw = f[iText] ?? ''
    const correction = raw.startsWith(CORRECTION)
    rows.push({
      day,
      slot: Number(num),
      text: correction ? raw.slice(CORRECTION.length) : raw,
      correction,
      savedAt: iAt < 0 ? '' : (f[iAt] ?? ''),
    })
  }
  return rows
}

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

/** Lines grouped by the day they belong to: CSV rows by date, markdown lines by "## " section. */
function linesByDay(text: string, kind: 'csv' | 'md'): Map<string, string[]> {
  const m = new Map<string, string[]>()
  let current = ''
  for (const line of stripBom(text).split(/\r?\n/)) {
    if (line === '') continue
    if (kind === 'csv') {
      const day = csvFields(line)[0] ?? ''
      if (!isDay(day)) continue
      current = day
    } else if (line.startsWith('## ')) {
      current = line.slice(3, 13)
    }
    if (current !== '') m.set(current, [...(m.get(current) ?? []), line])
  }
  return m
}

export interface Comparison {
  same: boolean
  /** Days whose lines differ in the CSV or a markdown file, at most `limit`. */
  days: string[]
}

/** The plugin's rendering of `rows` against v0.1's files: the CSV and each year's markdown. */
export function compareFiles(
  files: { csv: string; md: ReadonlyMap<string, string | null> },
  rows: readonly Row[],
  limit = 20,
): Comparison {
  const pairs: [string, string, 'csv' | 'md'][] = [
    [files.csv, renderCsv(rows), 'csv'],
    ...yearsOf(rows).map((y): [string, string, 'md'] => [
      files.md.get(y) ?? '',
      renderMd(rows, y),
      'md',
    ]),
  ]
  const days = new Set<string>()
  let same = true
  for (const [theirs, ours, kind] of pairs) {
    if (theirs === ours) continue
    same = false
    const a = linesByDay(theirs, kind)
    const b = linesByDay(ours, kind)
    for (const d of new Set([...a.keys(), ...b.keys()])) {
      if ((a.get(d) ?? []).join('\n') !== (b.get(d) ?? []).join('\n')) days.add(d)
    }
  }
  return { same, days: [...days].filter(isDay).sort().slice(0, limit) }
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
