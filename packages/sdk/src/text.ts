// The SDK's one-line cut, for the texts a portal hands core (glance views, status steps). It is
// internal: the index doesn't export it.

/**
 * `text` on one line, trimmed, and cut to `max` UTF-16 units with "…" when longer. The cut never
 * splits an emoji in two: a lone half shows as a broken glyph on every screen.
 */
export function oneLine(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim()
  if (one.length <= max) return one
  let n = max - 1
  const last = one.charCodeAt(n - 1)
  if (last >= 0xd800 && last <= 0xdbff) n--
  return one.slice(0, n) + '…'
}
