// Text helpers shared by the doors and the assistant.

/**
 * The first `n` UTF-16 units of `s`, one fewer when the cut would split an emoji in two: Telegram
 * and the Anthropic API both refuse a lone half.
 */
export function head(s: string, n: number): string {
  const last = n > 0 ? s.charCodeAt(n - 1) : 0
  return s.slice(0, last >= 0xd800 && last <= 0xdbff ? n - 1 : n)
}
