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

/** "seen today", "seen yesterday", "seen 3 days ago": quiet, never a warning. */
export function seenAgo(seenAt: string, now: number): string {
  const days = Math.max(0, Math.floor((now - Date.parse(seenAt)) / DAY_MS))
  if (!Number.isFinite(days) || days === 0) return 'seen today'
  return days === 1 ? 'seen yesterday' : `seen ${String(days)} days ago`
}
