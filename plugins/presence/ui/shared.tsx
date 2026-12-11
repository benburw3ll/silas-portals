// The body's shared pieces (O46, docs/design/v1-screens.md section 10): its styles, its times and
// ages in the owner's time zone, and the plain line a failure is. Nothing here runs on a timer:
// an age is worked out when the body draws.
import { useOwner } from '@silas/sdk/react'
import { formatAge } from '@silas/ui'
import type { CSSProperties, ReactNode } from 'react'

/** The body's normal text: 13 px, the console's text size (desktop-console.md, "Type scale"). */
export const text: CSSProperties = { margin: 0, fontSize: 13, color: 'var(--wb-text)' }
export const muted: CSSProperties = { margin: 0, fontSize: 12, color: 'var(--wb-text-muted)' }
/** A line of text and controls; a paragraph's own margins never add to the card's spacing. */
export const row: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  minWidth: 0,
  margin: 0,
  fontSize: 13,
}
export const stack: CSSProperties = { display: 'grid', gap: 8, minWidth: 0, fontSize: 13 }
/** A card's head in the console's words: 10.5 px capitals, tracked, muted (as Card's title). */
export const label: CSSProperties = {
  fontSize: 10.5,
  fontWeight: 600,
  letterSpacing: '0.09em',
  textTransform: 'uppercase',
  color: 'var(--wb-text-muted)',
}
/** A list with no bullets. */
export const list: CSSProperties = { listStyle: 'none', margin: 0, padding: 0 }
/** One row of a list, under a hairline from the one before it. */
export const ruled: CSSProperties = {
  ...row,
  flexWrap: 'wrap',
  padding: '8px 0',
  borderTop: '1px solid var(--wb-card-border)',
}
export const field: CSSProperties = {
  minWidth: 0,
  padding: '5px 10px',
  border: '1px solid var(--wb-control-border)',
  borderRadius: 'var(--wb-control-radius)',
  background: 'var(--wb-control-bg)',
  color: 'inherit',
  font: 'inherit',
}
/** A quiet control (the shared Button, drawn plain): a row's Sound, Sign out, Remove. */
export const quiet: CSSProperties = {
  background: 'transparent',
  borderColor: 'transparent',
  padding: '3px 8px',
  color: 'var(--wb-text-secondary)',
}
/** A text that never pushes its row wider: a device's name. */
export const clipped: CSSProperties = {
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

/** A 409 `paused` from core: Presence was paused while the call was on its way. */
export const isPaused = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && 'code' in err && err.code === 'paused'

/**
 * Core's own words when a paired screen asks for a step only the hub takes (a sign-in or a sign
 * out): no retry passes it, so the row says where to go instead. Null for any other failure.
 */
export const hubOnlyLine = (err: unknown): string | null =>
  err instanceof Error && 'code' in err && err.code === 'hub_only' ? err.message : null

/**
 * A failure (docs/design/v1-screens.md section 10): one plain line in the row it belongs to, in
 * the body's normal text, with no box, tone or icon. A screen reader hears it, politely.
 */
export function Failure({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <p role="status" aria-live="polite" data-testid={testId} style={{ ...text, width: '100%' }}>
      {children}
    </p>
  )
}

/** "just now", "2 min ago", "3 h ago", from a time and now. */
export function agoText(at: string, now: number): string {
  const ms = Math.max(0, now - Date.parse(at))
  return ms < 60_000 ? 'just now' : `${formatAge(ms)} ago`
}

/**
 * The body's times in the owner's time zone: `when` is the clock alone today, with the weekday
 * this week and the date before that ("6:12 PM", "Tue 6:12 PM", "2 Dec 6:12 PM"); `day` is the
 * date alone ("28 Nov").
 */
export function useTimes(): { when: (at: string) => string; day: (at: string) => string } {
  const timeZone = useOwner()?.timeZone
  const key = new Intl.DateTimeFormat('en-CA', { dateStyle: 'short', timeZone })
  const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone })
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone })
  const date = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', timeZone })
  return {
    when: (at) => {
      const t = Date.parse(at)
      const now = Date.now()
      if (key.format(t) === key.format(now)) return clock.format(t)
      const before = now - t < 6 * 86_400_000 ? weekday.format(t) : date.format(t)
      return `${before} ${clock.format(t)}`
    },
    day: (at) => date.format(Date.parse(at)),
  }
}
