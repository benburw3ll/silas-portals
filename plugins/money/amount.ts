// A dollar amount as the owner types it, and as the portal shows it. Pure, shared by the server
// and the widget: whole cents everywhere, never a float (ADR-0020 rule 6).

/** The most one message may add, in cents: past it, a slipped finger is likelier than the sum. */
export const MAX_CENTS = 100_000_000

const DIGITS = String.raw`(\d{1,3}(?:,\d{3})+|\d{1,12})(?:\.(\d{1,2}))?`
/** A whole message that is only a dollar amount: "$250", "$ 250", "$1,200.50". */
const ALONE = new RegExp(String.raw`^\$\s?${DIGITS}$`)
/** The command's argument: the same, with or without the dollar sign. */
const TYPED = new RegExp(String.raw`^\$?\s?${DIGITS}$`)

function cents(m: RegExpExecArray | null): number | null {
  if (m?.[1] === undefined) return null
  return Number(m[1].replaceAll(',', '')) * 100 + Number((m[2] ?? '').padEnd(2, '0'))
}

/** The message as the command's argument ("1200.50"), or null when it holds anything else. */
export function claimedAmount(text: string): string | null {
  const t = text.trim()
  return ALONE.test(t) ? t.replace(/[$,\s]/g, '') : null
}

/** The cents typed after the command, or null when it isn't an amount. */
export const typedCents = (arg: string): number | null => cents(TYPED.exec(arg.trim()))

/** "$1,200.50". */
export const dollars = (c: number): string =>
  (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
