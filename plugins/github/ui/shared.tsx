// What the GitHub body's views share: the styles, the clock, the owner's formats and the state
// lines. Colour carries state only: red for a failure, amber for a step the owner takes.
import { NOT_SET_UP } from '@silas/sdk'
import type { CoreError } from '@silas/sdk/client'
import { useOwner } from '@silas/sdk/react'
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'

export const number: CSSProperties = {
  fontFamily: 'var(--wb-font-number)',
  fontVariantNumeric: 'tabular-nums',
}
export const cap: CSSProperties = {
  margin: 0,
  fontSize: 10.5,
  fontWeight: 600,
  letterSpacing: '0.09em',
  textTransform: 'uppercase',
  color: 'var(--wb-text-muted)',
}
export const muted: CSSProperties = { margin: 0, fontSize: 12, color: 'var(--wb-text-muted)' }
export const hairline = '1px solid var(--wb-card-border)'
export const list: CSSProperties = { listStyle: 'none', margin: 0, padding: 0, minWidth: 0 }
/** A control that sits in a line of text: no fill and no edge until it is pointed at. */
export const quiet: CSSProperties = {
  background: 'transparent',
  borderColor: 'transparent',
  padding: '2px 6px',
  fontSize: 12,
  color: 'var(--wb-text-secondary)',
}
export const BAD = 'var(--wb-tone-bad)'
export const WARN = 'var(--wb-tone-warn)'
/** Selection and focus: violet. */
export const PICK = 'var(--wb-tone-info)'
/** One line, cut with an ellipsis. */
export const ellipsis: CSSProperties = {
  minWidth: 0,
  overflow: 'hidden',
  whiteSpace: 'nowrap',
  textOverflow: 'ellipsis',
}
/** A link opens in the browser: the shell sends https links there. */
export const out = { target: '_blank', rel: 'noreferrer noopener' } as const

/** Opens a page on github.com in the owner's browser, as a link does. */
export function openOnGitHub(url: string): void {
  window.open(url, '_blank', 'noopener')
}

/** "now", "12m", "2h", "3d": the time since `at`, never below zero. */
export function age(at: string, now: number): string {
  const min = Math.max(0, Math.floor((now - Date.parse(at)) / 60_000))
  if (min < 1) return 'now'
  if (min < 60) return `${String(min)}m`
  const h = Math.floor(min / 60)
  return h < 24 ? `${String(h)}h` : `${String(Math.floor(h / 24))}d`
}

/** The clock for the ages: once a minute. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now())
    }, 60_000)
    return () => {
      clearInterval(timer)
    }
  }, [])
  return now
}

/** The owner's clock and calendar: "Updated 16:09", an age's full time, a due day. */
export function useFormats() {
  const timeZone = useOwner()?.timeZone
  return {
    /** Whether the owner's zone has loaded: until then no card is called late in another zone. */
    known: timeZone !== undefined,
    clock: new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone }),
    full: new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone }),
    day: new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', timeZone }),
    /** The owner's day key, "2026-03-20". */
    key: new Intl.DateTimeFormat('en-CA', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      timeZone,
    }),
  }
}
export type Formats = ReturnType<typeof useFormats>

/** Parts of a line with a middle dot between them: "4 open · 3 merged today". */
export function Dots({ parts }: { parts: readonly ReactNode[] }) {
  return parts.map((part, i) => (
    <span key={i}>
      {i > 0 && ' · '}
      {part}
    </span>
  ))
}

/** One plain line for a state: amber for a step the owner takes, red for a failure. */
export function StateLine({ tone, children }: { tone: 'warn' | 'bad'; children: ReactNode }) {
  return (
    <p
      role="alert"
      data-state={tone}
      style={{ margin: 0, fontSize: 13, color: tone === 'bad' ? BAD : WARN }}
    >
      {children}
    </p>
  )
}

/** A failure in its line: amber when the step is the owner's (not set up), else red. */
export function ErrorLine({ error }: { error: CoreError }) {
  return <StateLine tone={error.code === NOT_SET_UP ? 'warn' : 'bad'}>{error.message}</StateLine>
}

/** Whether a key press is typing in a field, where the body's own keys stay out of the way. */
export function typing(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement)
  )
}
