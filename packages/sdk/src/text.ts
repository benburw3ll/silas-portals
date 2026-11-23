// The SDK's text and number helpers, exported from the index: `squash` (whitespace to one space),
// `oneLine` (squashed, and cut with "…") and `clamp` (a number kept in a range). Portals and core
// import these instead of writing their own: `pnpm check` refuses a plugin file that defines one
// of the three names (scripts/lib/check-shared-helpers.ts). Nothing is imported here, so a widget
// can use them as well as a server.

/**
 * `text` with every run of whitespace (line breaks and tabs too) as one space, and none at either
 * end.
 */
export function squash(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * `text` on one line (as `squash` leaves it), cut to `max` UTF-16 units with "…" when longer. The
 * cut never splits an emoji in two: a lone half shows as a broken glyph on every screen. The
 * result is never longer than `max`, so a `max` under 1 gives "".
 */
export function oneLine(text: string, max: number): string {
  const one = squash(text)
  if (one.length <= max) return one
  if (!(max >= 1)) return ''
  let n = max - 1
  const last = one.charCodeAt(n - 1)
  if (last >= 0xd800 && last <= 0xdbff) n--
  return one.slice(0, n) + '…'
}

/**
 * `n` kept inside `lo`..`hi`: `lo` when it is under, `hi` when it is over. NaN stays NaN, and
 * a range given backwards (`lo` over `hi`) gives `hi`. It doesn't round: round or truncate first
 * when a whole number is wanted.
 */
export function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n))
}
