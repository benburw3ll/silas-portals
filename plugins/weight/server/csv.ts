// v0.1's weight log, `Documents\Weight\weight-log.csv`: "date,weight_lbs,logged_at", one row per
// day, oldest first, one decimal, LF line endings, UTF-8 without a BOM. Read as v0.1's ReadLog
// does (Import-Csv by column name; rows with a bad date or weight are skipped; the last row for a
// day wins) and written as its WriteLog does, byte for byte.

export interface WeightRow {
  day: string
  lbs: number
  /** logged_at exactly as written: the widget's and the hub's formats differ, or it's empty. */
  loggedAt: string
}

export const LOG_FILE = 'weight-log.csv'
const HEADER = 'date,weight_lbs,logged_at'

/** One CSV record's fields; quotes may wrap a field and "" is a quote, as Import-Csv reads. */
export function csvFields(line: string): string[] {
  const out: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line.charAt(i)
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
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

/** v0.1's TryParseExact 'yyyy-MM-dd': the right shape and a real calendar day. */
export function isDay(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

/** .NET's double.TryParse with NumberStyles.Float: spaces, a sign, decimals, an exponent. */
const NUMBER = /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?\s*$/

export function parseLog(text: string): WeightRow[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  const header = csvFields(lines[0] ?? '').map((h) => h.trim())
  const col = (name: string) => header.indexOf(name)
  const [iDate, iLbs, iAt] = [col('date'), col('weight_lbs'), col('logged_at')]
  const byDay = new Map<string, WeightRow>()
  for (const line of lines.slice(1)) {
    if (line === '') continue
    const f = csvFields(line)
    const day = f[iDate] ?? ''
    const raw = f[iLbs] ?? ''
    if (!isDay(day) || !NUMBER.test(raw)) continue
    const lbs = Number(raw)
    if (!Number.isFinite(lbs)) continue
    byDay.set(day, { day, lbs, loggedAt: iAt < 0 ? '' : (f[iAt] ?? '') })
  }
  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day))
}

export function renderLog(rows: readonly WeightRow[]): string {
  const sorted = [...rows].sort((a, b) => a.day.localeCompare(b.day))
  return `${HEADER}\n${sorted.map((r) => `${r.day},${r.lbs.toFixed(1)},${r.loggedAt}\n`).join('')}`
}

/**
 * Where the plugin's rendering of `rows` differs from v0.1's own file: the days whose line isn't
 * the same (at most `limit`), and whether anything differs at all (a BOM, CRLF, a duplicate).
 */
export function compareLog(
  file: string,
  rows: readonly WeightRow[],
  limit = 20,
): { same: boolean; days: string[] } {
  const rendered = renderLog(rows)
  if (rendered === file) return { same: true, days: [] }
  const linesByDay = (text: string) => {
    const m = new Map<string, string[]>()
    for (const line of text
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/)
      .slice(1)) {
      if (line === '') continue
      const day = csvFields(line)[0] ?? ''
      m.set(day, [...(m.get(day) ?? []), line])
    }
    return m
  }
  const a = linesByDay(file)
  const b = linesByDay(rendered)
  const days = [...new Set([...a.keys(), ...b.keys()])]
    .filter((d) => (a.get(d) ?? []).join('\n') !== (b.get(d) ?? []).join('\n'))
    .filter(isDay)
    .sort()
  return { same: false, days: days.slice(0, limit) }
}
