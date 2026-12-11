// Money, percents and days the owner's way. The locale is the screen's own (undefined), never a
// fixed one; the time zone comes from the owner's profile (useOwner), or the screen's when unset.
import { formatAge } from '@silas/ui'
import type { UnitPrice } from '../contract.ts'

/** Whole minor units plus a currency, as the contract's Money; a unit price may have decimals. */
interface Amount {
  minor: number
  currency: string
}

const formats = new Map<string, Intl.NumberFormat | null>()

/** The currency's formatter, or null for a code Intl doesn't know. */
function currencyFormat(currency: string): Intl.NumberFormat | null {
  const hit = formats.get(currency)
  if (hit !== undefined) return hit
  let f: Intl.NumberFormat | null
  try {
    f = new Intl.NumberFormat(undefined, { style: 'currency', currency })
  } catch {
    f = null
  }
  formats.set(currency, f)
  return f
}

/** "$12.99" from { minor: 1299, currency: 'USD' }, "¥500" from { minor: 500, currency: 'JPY' }. */
export function money(m: Amount | null | undefined): string {
  if (m === null || m === undefined) return '--'
  const f = currencyFormat(m.currency)
  if (f === null) return `${(m.minor / 100).toFixed(2)} ${m.currency}`
  // The currency's own minor digits: 2 for most, 0 for yen, 3 for dinar.
  const digits = f.resolvedOptions().maximumFractionDigits ?? 2
  return f.format(m.minor / 10 ** digits)
}

/** An amount in the currency's main unit, such as 12.99 from { minor: 1299, currency: 'USD' }. */
export function mainUnit(m: Amount): number {
  const digits = currencyFormat(m.currency)?.resolvedOptions().maximumFractionDigits ?? 2
  return m.minor / 10 ** digits
}

/** An AI cost: core's ledger counts in US dollars, whatever the owner's currency. */
export const usd = (n: number): string => money({ minor: Math.round(n * 100), currency: 'USD' })

/** The most a hunt can cost, rounded up to the cent: "$0.13" from 0.125. */
export const usdUp = (n: number): string =>
  money({ minor: Math.ceil(n * 100 - 1e-9), currency: 'USD' })

const PER: Record<UnitPrice['per'], string> = { '100g': '100 g', '100ml': '100 ml', each: 'each' }

/** "$0.42 / 100 g", or "$1.10 each". */
export function unitPrice(u: UnitPrice | null): string | null {
  if (u === null) return null
  const p = money(u)
  return u.per === 'each' ? `${p} each` : `${p} / ${PER[u.per]}`
}

/** "14%". */
export const pct = (n: number): string => `${String(Math.round(n))}%`

/**
 * What the owner typed as "I pay", in the currency's main unit: "12.99", "$12.99" and "12,99" all
 * read as 12.99. A comma before groups of three digits separates thousands ("1,299" and
 * "1,299.99"), and so do dots before a decimal comma ("1.299,00"). undefined for an empty field,
 * null for one that isn't an amount.
 */
export function parsePaid(text: string): number | undefined | null {
  const t = text.trim()
  if (t === '') return undefined
  let digits = t.replace(/[^\d.,]/g, '')
  if (/^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(digits)) digits = digits.replaceAll(',', '')
  else if (/^[1-9]\d{0,2}(\.\d{3})+,\d+$/.test(digits))
    digits = digits.replaceAll('.', '').replace(',', '.')
  else digits = digits.includes('.') ? digits.replaceAll(',', '') : digits.replace(',', '.')
  if (!/^\d+(\.\d+)?$/.test(digits)) return null
  const n = Number(digits)
  return n > 1_000_000 ? null : n
}

/** The calendar day of an instant in a time zone, as YYYY-MM-DD, for comparing days. */
export function dayKey(at: string | Date, timeZone: string | undefined): string {
  const parts = new Intl.DateTimeFormat(undefined, {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(typeof at === 'string' ? new Date(at) : at)
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '00'
  return `${part('year')}-${part('month')}-${part('day')}`
}

/** "Nov 24", in the owner's time zone. */
export const shortDay = (at: string, timeZone: string | undefined): string =>
  new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone })

/** "Jul 8" from a calendar day, YYYY-MM-DD, whatever the time zone. */
export const calendarDay = (day: string): string =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })

/** When a page was checked: the time on the day it was ("10:07 PM"), else the day ("Nov 24"). */
export function checkedWhen(at: string, timeZone: string | undefined, now = new Date()): string {
  if (dayKey(at, timeZone) !== dayKey(now, timeZone)) return shortDay(at, timeZone)
  return new Date(at).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  })
}

/** "just now", "5 min ago", "3 h ago". */
export function ago(at: string, now: Date = new Date()): string {
  const age = formatAge(Math.max(0, now.getTime() - new Date(at).getTime()))
  return age === 'just now' ? age : `${age} ago`
}
