// A contact detail's value (#1126): the one shape it is kept in, what each kind needs, and when two
// are the same. people.setDetail, the import's plan (vcard.ts, #1129) and the server's import all
// use these, so a detail is checked one way wherever it comes from. Widget-safe: no Node, no React.
import {
  DETAIL_KINDS,
  MAX_DETAIL_CHARS,
  MAX_DETAIL_LABEL_CHARS,
  type DetailKind,
  type ImportDetail,
} from './contract.ts'

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const
const leap = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0

/** One line: its spaces trimmed and collapsed. */
const oneLine = (s: string): string => s.replace(/\s+/gu, ' ').trim()

/**
 * A value as it is kept: an address keeps its lines (each trimmed, blank ones dropped), other
 * text is trimmed, and a phone, an email, a date or a link is one line.
 */
export function keptValue(kind: DetailKind, value: string): string {
  if (kind === 'address') {
    return value
      .split(/\r\n|\r|\n/u)
      .map(oneLine)
      .filter((line) => line !== '')
      .join('\n')
  }
  return kind === 'other' ? value.trim() : oneLine(value)
}

/** A label as kept: one line, null for none. */
export function keptLabel(label: string | null | undefined): string | null {
  const kept = label == null ? '' : oneLine(label)
  return kept === '' ? null : kept.slice(0, MAX_DETAIL_LABEL_CHARS).trimEnd()
}

const FULL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u
const NO_YEAR_DATE = /^--(\d{2})-(\d{2})$/u

/** A date detail is a real day: YYYY-MM-DD, or --MM-DD without a year (29 February allowed). */
export function realDate(value: string): boolean {
  const full = FULL_DATE.exec(value)
  const bare = full === null ? NO_YEAR_DATE.exec(value) : null
  const [y, m, d] = full === null ? [null, bare?.[1], bare?.[2]] : [full[1], full[2], full[3]]
  if (m === undefined || d === undefined) return false
  const month = Number(m)
  const day = Number(d)
  if (month < 1 || month > 12 || day < 1 || day > (DAYS_IN_MONTH[month - 1] ?? 0)) return false
  return !(month === 2 && day === 29 && y != null && !leap(Number(y)))
}

const EMAIL = /^[^\s@]+@[^\s@]+$/u

/** Why a kept value can't be a detail of its kind, in plain words; null when it can. */
export function detailProblem(kind: DetailKind, value: string): string | null {
  if (value === '') return 'A detail needs a value.'
  if (value.length > MAX_DETAIL_CHARS) {
    return `A detail is at most ${String(MAX_DETAIL_CHARS)} characters.`
  }
  if (kind === 'email' && !EMAIL.test(value)) {
    return 'An email needs an @ with text on both sides, such as name@example.com.'
  }
  if (kind === 'date' && !realDate(value)) {
    return 'A date is YYYY-MM-DD, or --MM-DD without a year, and must be a real day.'
  }
  return null
}

/** The order a person's details come in: by kind as DETAIL_KINDS has them, then their own. */
export const kindOrder = (kind: string): number => {
  const at = DETAIL_KINDS.findIndex((k) => k === kind)
  return at < 0 ? DETAIL_KINDS.length : at
}

/**
 * When two details are the same: the same kind and value, case and spacing aside, and a phone by
 * its digits alone ("555 0100" is "555-0100").
 */
export function detailKey(kind: string, value: string): string {
  const folded = oneLine(value).toLowerCase()
  if (kind !== 'phone') return `${kind}:${folded}`
  const digits = value.replace(/\D/gu, '')
  return `phone:${digits === '' ? folded : digits}`
}

/**
 * Details from a contacts file as an import keeps them: each value and label as kept, the ones
 * their kind can't hold and the repeats left out, at most `max`, in their order.
 */
export function keptDetails(
  details: readonly ImportDetail[] | undefined,
  max: number,
): ImportDetail[] {
  const kept: ImportDetail[] = []
  const seen = new Set<string>()
  for (const d of details ?? []) {
    if (kept.length >= max) break
    const value = keptValue(d.kind, d.value)
    const key = detailKey(d.kind, value)
    if (detailProblem(d.kind, value) !== null || seen.has(key)) continue
    seen.add(key)
    kept.push({ kind: d.kind, label: keptLabel(d.label), value })
  }
  return kept
}
