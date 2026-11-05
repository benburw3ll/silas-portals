// The weight log export, in v0.1's format: "date,weight_lbs,logged_at", one row per day, oldest
// first, one decimal, LF line endings, UTF-8 without a BOM.

export interface WeightRow {
  day: string
  lbs: number
  /** logged_at exactly as written: the widget's and the hub's formats differ, or it's empty. */
  loggedAt: string
}

export const LOG_FILE = 'weight-log.csv'
const HEADER = 'date,weight_lbs,logged_at'

export function renderLog(rows: readonly WeightRow[]): string {
  const sorted = [...rows].sort((a, b) => a.day.localeCompare(b.day))
  return `${HEADER}\n${sorted.map((r) => `${r.day},${r.lbs.toFixed(1)},${r.loggedAt}\n`).join('')}`
}
