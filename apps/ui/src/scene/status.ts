// The console's status rule (#697, docs/design/desktop-console.md section 6), and the summary that
// the door's board and the console's pane both show (section 8). Pure: from what the scene page
// already reads (each portal's state and line, its `due` views), with the time passed in.
import { COMPACT_STATE_TEXT } from '@silas/sdk'
import type { Portal, PortalState } from './data.ts'
import type { SlotData } from './slots/useSlotViews.ts'

/** A `due` view's ready answer: what, its state word, and when (null without a clock time). */
export interface Due {
  title: string
  state: string
  at: Date | null
}

/** A due view's answer when it is ready, else null. */
export function dueOf(d: SlotData | null): Due | null {
  if (d?.kind !== 'view' || d.state !== 'ready') return null
  const p = d.payload as { title?: unknown; state?: unknown; at?: unknown } | null
  if (typeof p?.title !== 'string') return null
  const at = typeof p.at === 'string' ? new Date(p.at) : null
  return {
    title: p.title,
    state: typeof p.state === 'string' ? p.state : '',
    at: at === null || Number.isNaN(at.getTime()) ? null : at,
  }
}

/**
 * The shared state words the summary counts, each under its name there (#823, #1072): the setup
 * word is "to set up", since a count of "set up in the hub" reads as portals that are set up.
 */
const STATES: Readonly<Record<string, string>> = {
  [COMPACT_STATE_TEXT.needsSetup]: 'to set up',
  [COMPACT_STATE_TEXT.offline]: 'offline',
  [COMPACT_STATE_TEXT.failing]: 'failing',
}

/**
 * A portal's state as the summary counts it: ready, to set up, offline, failing or off. A
 * portal's own line word ("notes today") is not a state, so it counts as ready, as no word does;
 * it still shows on its row and tile, and `wanting` still lists it by its tone.
 */
const countedAs = (state: PortalState) => (state.off ? 'off' : (STATES[state.word] ?? 'ready'))

/** The portals in plain words: how many, and how many in each state, each state once. */
export function beltSummary(belt: Portal[]): { head: string; parts: string[] } {
  const count = new Map<string, number>()
  for (const p of belt) {
    const label = countedAs(p.state)
    count.set(label, (count.get(label) ?? 0) + 1)
  }
  const parts = [...count].map(([label, n]) => `${String(n)} ${label}`)
  const head = `${String(belt.length)} ${belt.length === 1 ? 'portal' : 'portals'} on the belt`
  return { head, parts }
}

/**
 * The portals that want the owner (#823): a `bad` tone first, then `warn`, each in rail order. A
 * portal that only needs setup is listed, though the chip no longer counts it (#1433). A portal
 * that only says "No data yet" or "Offline" wants nothing.
 */
export function wanting(portals: Portal[]): Portal[] {
  const on = portals.filter((p) => !p.state.off)
  return [...on.filter((p) => p.state.tone === 'bad'), ...on.filter((p) => p.state.tone === 'warn')]
}

/**
 * Why a portal wants the owner, in its own words: its line's state text, else its value. The
 * Overview's "Wants something" and the chip's list say it the same way.
 */
export const reasonOf = (p: Portal): string =>
  p.state.word === '' ? (p.value ?? '') : p.state.word

const pad = (n: number) => String(n).padStart(2, '0')
/** "10:05", in this machine's zone. */
export const clockTime = (at: Date) => `${pad(at.getHours())}:${pad(at.getMinutes())}`
/** "01:02:03": hours, minutes and seconds between two times, never negative. */
export function span(from: Date, to: Date): string {
  const s = Math.max(0, Math.floor((to.getTime() - from.getTime()) / 1000))
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`
}

/** The nearest due item still to come; none when nothing has a time after `now`. */
export function nextDue<T extends Due>(dues: T[], now: Date): (T & { at: Date }) | undefined {
  return dues
    .flatMap((d) => (d.at !== null && d.at > now ? [{ ...d, at: d.at }] : []))
    .sort((a, b) => a.at.getTime() - b.at.getTime())[0]
}

/** A due item finished for today: its state word starts with "done" (#1433). */
export const isDone = (d: Due): boolean => /^done\b/i.test(d.state)

/**
 * What is next (#1433): the nearest timed item still to come, else the first untimed item still
 * open, in rail order (a food or a task has no clock time). An untimed item is open while it has a
 * state word that is not a done one; "No data yet" and "Nothing left today" have none.
 */
export function nextItem<T extends Due>(dues: T[], now: Date): T | undefined {
  return nextDue(dues, now) ?? dues.find((d) => d.at === null && d.state !== '' && !isDone(d))
}

/**
 * A portal waiting on the owner today: a `warn` tone that is not only about setup (#1433). A
 * portal never connected still shows under "Wants something", but never holds the chip amber.
 */
const waits = (p: Portal) => p.state.tone === 'warn' && p.state.setup !== true

export interface ConsoleStatus {
  level: 'red' | 'waiting' | 'clear' | 'offline'
  /** The chip: `<n> RED`, `<n> WAITING`, `ALL CLEAR` or `OFFLINE`. */
  chip: string
  /** The portals the chip counts, in rail order: the red ones, or the waiting ones; else none. */
  counted: Portal[]
  /** The portal the ticker names, which its click opens; null when it names none. */
  portal: Portal | null
  /** The ticker: what it names (a portal, or the next due item's title; '' for nothing), the
   * state text it gives it, and the due item's time. */
  name: string
  words: string
  time: Date | null
  /** What the ticker counts from: `T+` since an overdue time, `T−` to the next; null for none. */
  count: { sign: '+' | '−'; at: Date } | null
  /** The ticker names the unread weekly report (#147), and its press opens the chat. */
  brief?: true
}

const QUIET = { counted: [], portal: null, name: '', words: '', time: null, count: null }

/** The ticker while a weekly report is unread and nothing wants the owner (#147). */
export const BRIEF_TICKER = 'Weekly report from Silas'

/**
 * The strip's status from the portals in rail order, their `due` views, whether core is reached
 * and the time now: red for a `bad` tone (a failing portal has it), else waiting for a `warn` tone
 * that is about today (one that only needs setup is not, #1433), else all clear with the unread
 * weekly report (#147), else with what is next (`nextItem`): a timed item with its count, an untimed
 * one with its state and no count. The brief never changes the chip.
 */
export function consoleStatus(
  portals: Portal[],
  dues: (Due & { portal: string })[],
  online: boolean,
  now: Date,
  brief = false,
): ConsoleStatus {
  if (!online) return { ...QUIET, level: 'offline', chip: 'OFFLINE' }
  const on = portals.filter((p) => !p.state.off)
  const red = on.filter((p) => p.state.tone === 'bad')
  const waiting = on.filter(waits)
  const first = red[0] ?? waiting[0]
  if (first !== undefined) {
    const named = { portal: first, name: first.name, words: first.state.word, time: null }
    if (red.length === 0) {
      const chip = `${String(waiting.length)} WAITING`
      return { ...named, level: 'waiting', chip, counted: waiting, count: null }
    }
    const late = dues.find((d) => d.portal === first.id && d.at !== null && d.at <= now)?.at ?? null
    const count = late === null ? null : { sign: '+' as const, at: late }
    return { ...named, level: 'red', chip: `${String(red.length)} RED`, counted: red, count }
  }
  const next = nextItem(dues, now)
  const clear = { level: 'clear', chip: 'ALL CLEAR' } as const
  if (brief) return { ...QUIET, ...clear, name: BRIEF_TICKER, brief: true }
  if (next === undefined) return { ...QUIET, ...clear }
  if (next.at === null) return { ...QUIET, ...clear, name: next.title, words: next.state }
  return { ...QUIET, ...clear, name: next.title, time: next.at, count: { sign: '−', at: next.at } }
}
