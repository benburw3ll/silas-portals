// Money and a price's age in words, shared by the widget and the bot (#983). No Node imports. The
// prices themselves are the Deals portal's: To-do only shows them.
import type { ShopMoney } from './contract.ts'

const DAY_MS = 86_400_000

/** How many minor units a currency's main unit has: 2 for USD, 0 for JPY. */
function minorDigits(currency: string): number {
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    )
  } catch {
    return 2
  }
}

/** "$5.58", in the currency's own way and the machine's locale. */
export function formatMoney(m: ShopMoney): string {
  const digits = minorDigits(m.currency)
  const major = m.minor / 10 ** digits
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: m.currency }).format(
      major,
    )
  } catch {
    return `${major.toFixed(digits)} ${m.currency}`
  }
}

/** One pack's price times how many. */
export const times = (m: ShopMoney, n: number): ShopMoney => ({
  minor: m.minor * n,
  currency: m.currency,
})

/** The calendar day (YYYY-MM-DD) an instant falls on in `timeZone`; the machine's when unknown. */
function dayIn(ms: number, timeZone: string | undefined): string {
  const at = new Date(ms)
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(at)
    const part = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
    return `${part('year')}-${part('month')}-${part('day')}`
  } catch {
    const month = String(at.getMonth() + 1).padStart(2, '0')
    return `${String(at.getFullYear())}-${month}-${String(at.getDate()).padStart(2, '0')}`
  }
}

/**
 * "seen today", "seen yesterday", "seen 3 days ago": quiet, never a warning. Counted in the
 * owner's calendar days (`timeZone`), so a price seen late last evening is yesterday's.
 */
export function seenAgo(seenAt: string, now: number, timeZone?: string): string {
  const seen = Date.parse(seenAt)
  if (!Number.isFinite(seen) || !Number.isFinite(now)) return 'seen today'
  const midnight = (ms: number) => Date.parse(`${dayIn(ms, timeZone)}T00:00:00Z`)
  const days = Math.max(0, Math.round((midnight(now) - midnight(seen)) / DAY_MS))
  if (!Number.isFinite(days) || days === 0) return 'seen today'
  return days === 1 ? 'seen yesterday' : `seen ${String(days)} days ago`
}
