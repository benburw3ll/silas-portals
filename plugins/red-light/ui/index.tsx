// Red Light's widget (#491, #588; the console's Red Light pane, #701): first the alarm (what is
// red, since when, the time since counting every second, and what ends it; with nothing red, what
// is next and when; while the rules are paused, that and since when) with the Pause switch in its
// corner and its rule as three chips, then the last 7 days' outcomes (dodged, late and
// failed, the 14 days' strip and the newest runs), the rules as a table, every bulb by room as a
// lamp, and all time folded under one button. The same body from a 340 px widget to the console's
// 656 px pane. It never ends a lock and has no Not today: giving up lives in Telegram and the hub.
import { CoreError } from '@silas/sdk/client'
import { useConnection, useCore, useOwner, useQuery } from '@silas/sdk/react'
import {
  Button,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  Num,
  StaleBadge,
  Stat,
  useNow,
  useOpenPortal,
  useWidgetPage,
  WidgetFrame,
  type CompactLine,
} from '@silas/ui'
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { z } from 'zod'
import {
  score,
  updated,
  type DayMark,
  type OpenRun,
  type Outcome,
  type Score,
} from '../contract.ts'
import { redTime, scoreLine } from '../line.ts'
import { manifest } from '../manifest.ts'
import { PauseSwitch, plainChip, quiet, Rules, useBulbs, viewOf } from './rules.tsx'

/** Core's nudge list as a portal that listens to core's nudge events reads it (#145, #588). */
const NudgeList = z.object({
  nudges: z.array(
    z.object({
      name: z.string(),
      portal: z.string(),
      glyph: z.string(),
      title: z.string(),
      goal: z.string(),
      lock: z.boolean(),
      nextStart: z.iso.datetime({ offset: true }).nullable(),
      // For the rules list (ADR-0037); left out by an older core.
      lockStep: z.boolean().default(false),
      time: z.string().nullable().default(null),
      room: z.string().nullable().default(null),
      lights: z.array(z.string()).default([]),
      // Each bulb's come-back minutes (#674); left out by an older core.
      backAfter: z.record(z.string(), z.int().nullable()).default({}),
      // An owner goal's view (ADR-0094, #1476): one per goal of an `ownerGoals` nudge, with the
      // goal's key, its title as `goal` and its own time and bulbs; left out by an older core.
      key: z.string().nullable().default(null),
      ownerGoals: z.boolean().default(false),
    }),
  ),
  // Whether a lock could run now, and why not (#673); left out by an older core.
  lock: z
    .object({ ready: z.boolean(), why: z.enum(['ask', 'never', 'missing']).nullable() })
    .nullable()
    .default(null),
})
export type Nudge = z.infer<typeof NudgeList>['nudges'][number]
export type LockReady = NonNullable<z.infer<typeof NudgeList>['lock']>

/** How often core's nudge list is read again while the body is open. */
export const NUDGES_REFRESH_MS = 30_000

/** Core's nudges, or null while core has no list for this widget (404, offline), and its lock. */
function useNudges(): [readonly Nudge[] | null, () => void, LockReady | null] {
  const client = useCore()
  const [list, setList] = useState<readonly Nudge[] | null>(null)
  const [lock, setLock] = useState<LockReady | null>(null)
  // Bumped after a rule changes, to read the list again.
  const [round, setRound] = useState(0)
  useEffect(() => {
    let live = true
    const load = () => {
      client.request('GET', '/v1/nudges', NudgeList).then(
        (v) => {
          if (!live) return
          setList(v.nudges)
          setLock(v.lock)
        },
        (err: unknown) => {
          // No list for this widget (no route yet, or refused): the timer only. A blip keeps the
          // last list.
          if (live && err instanceof CoreError && err.status >= 400 && err.status < 500) {
            setList(null)
          }
          // A list in another shape (an admin's, #851) says so instead of nothing.
          if (err instanceof CoreError && err.code === 'invalid_output') console.error(err)
        },
      )
    }
    load()
    // Every 30 seconds while the body is open, so a rule approved elsewhere shows soon.
    const timer = setInterval(load, NUDGES_REFRESH_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [client, round])
  return [
    list,
    () => {
      setRound((r) => r + 1)
    },
    lock,
  ]
}

/** The alarm's clock: every second while the page is visible, still while it is hidden. */
function useSeconds(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined
    const stop = () => {
      if (timer !== undefined) clearInterval(timer)
      timer = undefined
    }
    const seen = () => {
      if (document.hidden) {
        stop()
        return
      }
      if (timer !== undefined) return
      setNow(new Date())
      timer = setInterval(() => {
        setNow(new Date())
      }, 1000)
    }
    seen()
    document.addEventListener('visibilitychange', seen)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', seen)
    }
  }, [])
  return now
}

/** The body's width from its own box: wide from WIDE_FROM px (the console's pane, the page). */
const WIDE_FROM = 520
function useWide(page: boolean): [boolean, (el: HTMLDivElement | null) => void] {
  const [wide, setWide] = useState(false)
  const observer = useRef<ResizeObserver | null>(null)
  // One function for the body's life, so the observer isn't made again on every render.
  const watch = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (el === null || typeof ResizeObserver === 'undefined') return
    const o = new ResizeObserver(([entry]) => {
      setWide((entry?.contentRect.width ?? 0) >= WIDE_FROM)
    })
    o.observe(el)
    observer.current = o
  }, [])
  return [page || wide, watch]
}

const SOON_MS = 30 * 60_000
const DAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S']
const OUTCOMES: readonly Outcome[] = ['dodged', 'late', 'failed']
const OUTCOME_WORD: Record<Outcome, string> = { dodged: 'Dodged', late: 'Late', failed: 'Failed' }
const OUTCOME_SUB: Record<Outcome, string> = {
  dodged: 'done before the time',
  late: 'done after the light went red',
  failed: 'never done',
}
/** Colour is state: late is amber, failed red; a dodge stays plain text, never green. */
const OUTCOME_TONE = { dodged: undefined, late: 'warn', failed: 'bad' } as const
/** A day of the strip by its mark; a dodged day is plain light, never green. */
const MARK_FILL: Record<DayMark, string> = {
  dodged: 'color-mix(in srgb, var(--wb-text) 24%, transparent)',
  late: 'var(--wb-tone-warn)',
  failed: 'var(--wb-tone-bad)',
  red: 'var(--wb-tone-bad)',
  none: 'var(--wb-track)',
}
const MARK_WORD: Record<DayMark, string> = {
  dodged: 'dodged',
  late: 'late',
  failed: 'failed',
  red: 'red now',
  none: 'nothing due',
}
const MEASURE_WORD = { dodged: 'dodged', fixed: 'late' } as const
/** How many recent runs show before "Show N more". */
const RECENT_SHOWN = 5
// A "YYYY-MM-DD" day read at UTC midnight and written in UTC, so it stays that day anywhere.
const dayMonth = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
})
const weekdayOf = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
})
const utc = (day: string) => new Date(`${day}T00:00:00Z`)

/** "01:02:03": hours, minutes and seconds between two times, never below zero. */
export function hms(from: number, to: number): string {
  const s = Math.max(0, Math.floor((to - from) / 1000))
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}
/** The day `days` after a "YYYY-MM-DD" day. */
const addDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
/** "Today", "Yesterday", else "Mon 23 Nov". */
const dayWord = (day: string, today: string) =>
  day === today ? 'Today' : day === addDays(today, -1) ? 'Yesterday' : weekdayOf.format(utc(day))

/** "today", "yesterday", else "Mon 23 Nov": a time's calendar day on the owner's clock. */
function dayWordsOf(iso: string, now: number, timeZone: string | undefined): string {
  const date = new Intl.DateTimeFormat('en-CA', { timeZone })
  const today = date.format(now)
  const day = date.format(Date.parse(iso))
  return day === today || day === addDays(today, -1)
    ? dayWord(day, today).toLowerCase()
    : dayWord(day, today)
}

const muted: CSSProperties = { color: 'var(--wb-text-muted)', margin: 0, fontSize: 12 }
const capStyle: CSSProperties = {
  margin: 0,
  fontSize: 10.5,
  fontWeight: 600,
  letterSpacing: '0.09em',
  textTransform: 'uppercase',
  color: 'var(--wb-text-muted)',
}
const number: CSSProperties = {
  fontFamily: 'var(--wb-font-number)',
  fontVariantNumeric: 'tabular-nums',
}

/** "is" for one goal, "are" for more. */
const isAre = (runs: readonly unknown[]) => (runs.length > 1 ? 'are' : 'is')
/**
 * The open runs one by one (#1476): the score's `runs`, or its nudge names from a score before
 * goals had keys.
 */
const openOf = (runs: readonly OpenRun[] | undefined, nudges: readonly string[]) =>
  runs ?? nudges.map((nudge) => ({ nudge }))
/**
 * Goal names in plain words, each run's from core's view of its nudge and goal key (an owner
 * goal's title for a goal's run): "Goal A", "Goal A and Goal B"; "A goal" when core named none.
 */
function goalsOf(runs: readonly OpenRun[], nudges: readonly Nudge[] | null): string {
  const known = runs.map((run) => viewOf(run, nudges)?.goal)
  const words = known.filter((g): g is string => g !== undefined)
  if (words.length === 0) return runs.length > 1 ? 'Some goals' : 'A goal'
  return words.length === 1
    ? (words[0] ?? '')
    : `${words.slice(0, -1).join(', ')} and ${words.at(-1) ?? ''}`
}

/**
 * The alarm (#701): while a light is red, what is overdue, since when, the time since in the
 * number face counting every second, and what ends it, or with no goal's run open that a rule holds
 * it (#1418); else, while the rules are paused (ADR-0097), that and since when, with no deadline;
 * else a goal overdue with no light held, the same as red without the clock and never called red;
 * else the next deadline counting down; else all clear, unless no bulb can be read: then that
 * Lights isn't set up yet, with the way to its page, never all clear (#1496). Every card has the
 * Pause switch at the right of its first line.
 */
function Alarm({
  s,
  nudges,
  next,
  clock,
  timeZone,
  noLights,
  pause,
}: {
  s: Score
  nudges: readonly Nudge[] | null
  next: { at: number; nudge: Nudge } | undefined
  clock: Intl.DateTimeFormat
  timeZone: string | undefined
  /** The lights portal can't list its bulbs (not set up, off or failing). */
  noLights: boolean
  /** The Pause switch: the same one on every card, so it keeps its state as the card changes. */
  pause: ReactNode
}) {
  const now = useSeconds().getTime()
  const openPortal = useOpenPortal()
  const card = (tone: 'bad' | 'warn' | null): CSSProperties => ({
    display: 'grid',
    gap: 6,
    padding: 16,
    borderRadius: 8,
    border: `1px solid ${tone === null ? 'var(--wb-control-border)' : `color-mix(in srgb, var(--wb-tone-${tone}) 34%, transparent)`}`,
    background:
      tone === null ? 'transparent' : `color-mix(in srgb, var(--wb-tone-${tone}) 7%, transparent)`,
  })
  const h: CSSProperties = { margin: 0, fontSize: 19, fontWeight: 600, overflowWrap: 'anywhere' }
  // The card's first line: its words, wrapping on their own, and the Pause switch at the right.
  const top = (words: ReactNode) => (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 12px' }}>
      <div style={{ flex: '1 1 0', minWidth: 0 }}>{words}</div>
      {pause}
    </div>
  )
  const big: CSSProperties = { ...number, margin: '8px 0 0', fontSize: 34, lineHeight: 1 }
  const pre: CSSProperties = {
    ...number,
    fontSize: 15,
    marginRight: 10,
    color: 'var(--wb-text-muted)',
  }
  if (s.red !== null) {
    // A light held with no goal's run open is the owner's own rule holding it (#1418): no goal
    // is overdue, and the rule, not a goal done, lets it go.
    const byRule = !s.red.open
    const open = openOf(s.red.runs, s.red.nudges)
    const goal = goalsOf(open, nudges)
    const since = Date.parse(s.red.since)
    return (
      <section aria-label="Alarm" data-alarm="red" style={card('bad')}>
        {top(
          <p style={{ ...capStyle, color: 'var(--wb-tone-bad)' }}>
            Red since {clock.format(since)}
          </p>,
        )}
        <h3 style={h}>{byRule ? 'A rule holds a light red' : `${goal} ${isAre(open)} overdue`}</h3>
        <p style={big} data-time-since="">
          <span style={pre}>for</span>
          {hms(since, now)}
        </p>
        <p style={{ ...muted, color: 'var(--wb-text-secondary)' }}>
          {byRule ? 'Ends when its rule lets go.' : `Ends when ${goal} is done.`}
        </p>
        {/* Only for a goal's red light: a pause lets those go, never one another rule holds. */}
        {!byRule && s.paused === null && (
          <p style={muted} data-pause-hint="">
            Pausing lets red lights go back now.
          </p>
        )}
      </section>
    )
  }
  if (s.paused !== null) {
    return (
      <section aria-label="Alarm" data-alarm="paused" style={card(null)}>
        {top(<h3 style={h}>Paused</h3>)}
        <p style={muted} data-paused-since="">
          Since {dayWordsOf(s.paused.since, now, timeZone)} at{' '}
          <Num>{clock.format(Date.parse(s.paused.since))}</Num>
        </p>
        <p style={{ ...muted, color: 'var(--wb-text-secondary)' }}>
          No light turns red until you resume. Each rule applies again from its next deadline.
        </p>
      </section>
    )
  }
  if (s.overdue.length > 0) {
    const open = openOf(s.overdueRuns, s.overdue)
    const goal = goalsOf(open, nudges)
    return (
      <section aria-label="Alarm" data-alarm="overdue" style={card('warn')}>
        {top(<p style={{ ...capStyle, color: 'var(--wb-tone-warn)' }}>Overdue</p>)}
        <h3 style={h}>
          {goal} {isAre(open)} overdue
        </h3>
        <p style={{ ...muted, color: 'var(--wb-text-secondary)' }}>
          No light is held. Ends when {goal} is done.
        </p>
      </section>
    )
  }
  if (next !== undefined) {
    const soon = next.at - now <= SOON_MS
    return (
      <section aria-label="Alarm" data-alarm="next" style={card(soon ? 'warn' : null)}>
        {top(
          <p
            style={{ ...capStyle, ...(soon ? { color: 'var(--wb-tone-warn)' } : {}) }}
            data-next=""
          >
            Next at {clock.format(next.at)}
          </p>,
        )}
        <h3 style={h}>
          {next.nudge.goal} by {next.nudge.time ?? clock.format(next.at)}
        </h3>
        <p style={big} data-soon={soon ? '' : undefined}>
          <span style={pre}>in</span>
          {hms(now, next.at)}
        </p>
      </section>
    )
  }
  if (noLights) {
    return (
      <section aria-label="Alarm" data-alarm="no-lights" style={card(null)}>
        {top(<p style={capStyle}>Can't see a bulb</p>)}
        <h3 style={h}>Lights isn't set up yet</h3>
        <p style={{ ...muted, color: 'var(--wb-text-secondary)' }}>
          Red Light turns bulbs red through Lights.
          {openPortal === null && " Set it up on Lights' page."}
        </p>
        {openPortal !== null && (
          <span>
            <Button
              variant="primary"
              onClick={() => {
                openPortal('hue')
              }}
            >
              Open Lights
            </Button>
          </span>
        )}
      </section>
    )
  }
  return (
    <section aria-label="Alarm" data-alarm="clear" style={card(null)}>
      {top(<p style={capStyle}>All clear</p>)}
      <h3 style={h}>No light is red</h3>
    </section>
  )
}

/** One outcome's count: amber or red by its tone above zero, a zero muted, a dodge plain text. */
function OutcomeStat({ outcome, count }: { outcome: Outcome; count: number }) {
  const tone = count > 0 ? OUTCOME_TONE[outcome] : undefined
  return (
    <div data-outcome={outcome} data-tone={count === 0 ? 'muted' : (tone ?? 'plain')}>
      <Stat
        label={OUTCOME_WORD[outcome]}
        value={count === 0 ? <span style={{ color: 'var(--wb-text-muted)' }}>0</span> : count}
        sub={OUTCOME_SUB[outcome]}
        {...(tone === undefined ? {} : { tone })}
      />
    </div>
  )
}

/** A run's outcome as a small chip in its tone; a dodge's plain. */
function OutcomeChip({ outcome }: { outcome: Outcome }) {
  const tone = OUTCOME_TONE[outcome]
  const color = tone === undefined ? null : `var(--wb-tone-${tone})`
  return (
    <span
      data-chip={outcome}
      style={{
        ...plainChip,
        minHeight: 20,
        fontSize: 11,
        fontWeight: 600,
        ...(color === null
          ? {}
          : { color, borderColor: `color-mix(in srgb, ${color} 40%, transparent)` }),
      }}
    >
      {OUTCOME_WORD[outcome]}
    </span>
  )
}

/**
 * The 14 days as blocks, each filled by its worst outcome (red with a ring while its light is red
 * now), today outlined, the newest 7 (the period) set apart from the 7 before, the day letters
 * under them and a legend of the three fills.
 */
function Strip({ days, today }: { days: Score['days']; today: string }) {
  const week: CSSProperties = {
    display: 'grid',
    gridTemplateColumns: 'repeat(7, minmax(0, 1fr))',
    gap: 3,
  }
  const halves = [
    { key: 'before', days: days.slice(0, 7) },
    { key: 'period', days: days.slice(7) },
  ]
  return (
    <div data-days="" style={{ display: 'grid', gap: 6 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
        {halves.map((half) => (
          <div key={half.key} style={week}>
            {half.days.map(({ day, mark }) => (
              <span
                key={day}
                title={`${weekdayOf.format(utc(day))}: ${MARK_WORD[mark]}`}
                data-day={mark}
                data-today={day === today ? '' : undefined}
                style={{
                  height: 22,
                  borderRadius: 2,
                  background: MARK_FILL[mark],
                  outline:
                    mark === 'red'
                      ? '1.5px solid var(--wb-tone-bad)'
                      : day === today
                        ? '1px solid var(--wb-text-muted)'
                        : undefined,
                  outlineOffset: 1,
                }}
              />
            ))}
            {half.days.map(({ day }) => (
              <span
                key={`${day} letter`}
                aria-hidden
                style={{
                  ...number,
                  fontSize: 10,
                  color: 'var(--wb-text-muted)',
                  textAlign: 'center',
                }}
              >
                {DAY_LETTERS[utc(day).getUTCDay()]}
              </span>
            ))}
          </div>
        ))}
      </div>
      <p style={{ ...muted, display: 'flex', flexWrap: 'wrap', gap: 12 }} data-legend="">
        {OUTCOMES.map((o) => (
          <span key={o} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span
              aria-hidden
              style={{ width: 10, height: 10, borderRadius: 2, background: MARK_FILL[o] }}
            />
            {OUTCOME_WORD[o]}
          </span>
        ))}
      </p>
    </div>
  )
}

/**
 * The newest runs, one row each: the day, the goal, how it went and, for late and failed, how
 * long its light was red. Where the owner finds the lights turned off and the goals never done.
 */
function Recent({
  runs,
  today,
  nudges,
}: {
  runs: Score['recent']
  today: string
  nudges: readonly Nudge[] | null
}) {
  const [all, setAll] = useState(false)
  if (runs.length === 0) return null
  const more = runs.length - RECENT_SHOWN
  const cell: CSSProperties = { padding: '3px 0 3px 10px', verticalAlign: 'middle' }
  return (
    <div data-recent="" style={{ display: 'grid', gap: 6 }}>
      <p style={capStyle}>Recent</p>
      <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12 }}>
        <tbody>
          {(all ? runs : runs.slice(0, RECENT_SHOWN)).map((r) => (
            <tr key={`${r.nudge} ${r.key ?? ''} ${r.day}`} data-run={r.outcome}>
              <td style={{ ...cell, ...muted, paddingLeft: 0, whiteSpace: 'nowrap' }}>
                {dayWord(r.day, today)}
              </td>
              <td style={{ ...cell, width: '100%', overflowWrap: 'anywhere' }}>
                {goalsOf([r], nudges)}
              </td>
              <td style={cell}>
                <OutcomeChip outcome={r.outcome} />
              </td>
              <td style={{ ...cell, ...muted, whiteSpace: 'nowrap', textAlign: 'right' }}>
                {r.redSeconds !== null && (
                  <>
                    red <Num>{redTime(r.redSeconds)}</Num>
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {more > 0 && (
        <Button
          style={{ ...quiet, justifySelf: 'start' }}
          aria-expanded={all}
          onClick={() => {
            setAll(!all)
          }}
        >
          {all ? 'Show fewer' : `Show ${String(more)} more`}
        </Button>
      )}
    </div>
  )
}

/**
 * The last 7 days (the owner's finding of 2026-11-27): the three outcomes in one row at every
 * width, how long the late lights were red, the 7 days before, the runs no light was held in, the
 * 14 days' strip and the newest runs. Every number is the server's.
 */
function Outcomes({ s, nudges }: { s: Score; nudges: readonly Nudge[] | null }) {
  const { period, last7, previous7 } = s
  const late = last7.lateSeconds
  return (
    <section aria-label="Last 7 days" data-outcomes="" style={{ display: 'grid', gap: 10 }}>
      <p style={{ ...capStyle, display: 'flex', justifyContent: 'space-between', gap: 8 }}>
        <span>Last 7 days</span>
        <span style={{ fontWeight: 400, letterSpacing: 0, textTransform: 'none' }} data-period="">
          {dayMonth.format(utc(period.from))} to {dayMonth.format(utc(period.to))}
        </span>
      </p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
        {OUTCOMES.map((o) => (
          <OutcomeStat key={o} outcome={o} count={last7[o]} />
        ))}
      </div>
      {late !== null && (
        <p style={muted} data-late="">
          {last7.late === 1 ? (
            <>
              The late light was red <Num>{redTime(late.typical)}</Num>
            </>
          ) : (
            <>
              Late lights were red <Num>{redTime(late.typical)}</Num> typically · fastest{' '}
              <Num>{redTime(late.fastest)}</Num> · longest <Num>{redTime(late.longest)}</Num>
            </>
          )}
        </p>
      )}
      {previous7.dodged + previous7.late + previous7.failed > 0 && (
        <p style={muted} data-previous="">
          The 7 days before: <Num>{previous7.dodged}</Num> dodged · <Num>{previous7.late}</Num> late
          · <Num>{previous7.failed}</Num> failed
        </p>
      )}
      {last7.unlit > 0 && (
        <p style={muted} data-unlit="">
          <Num>{last7.unlit}</Num> more came due with no light held
        </p>
      )}
      <Strip days={s.days} today={period.to} />
      <Recent runs={s.recent} today={period.to} nudges={nudges} />
    </section>
  )
}

/** All time, folded behind one quiet button at every width. */
function AllTime({ s, wide }: { s: Score; wide: boolean }) {
  const [open, setOpen] = useState(false)
  const all = s.allTime
  const record = all.recordWeek
  return (
    <section aria-label="All time" data-all-time="" style={{ display: 'grid', gap: 10 }}>
      <Button
        style={{ ...quiet, justifySelf: 'start' }}
        aria-expanded={open}
        onClick={() => {
          setOpen(!open)
        }}
      >
        {open ? 'Less' : 'All time ›'}
      </Button>
      {open && (
        <div
          data-panels=""
          style={{
            display: 'grid',
            gridTemplateColumns: `repeat(${wide ? '4' : '2'}, minmax(0, 1fr))`,
            gap: 10,
          }}
        >
          <Stat label="Dodged" value={all.dodged} />
          <Stat label="Late" value={all.late} />
          <Stat label="Failed" value={all.failed} />
          <Stat
            label="Fastest late"
            value={all.fastestLateSeconds === null ? '--' : redTime(all.fastestLateSeconds)}
          />
          <Stat label="Red over 4 h" value={all.longRed} />
          <Stat
            label="Best week"
            value={record === null ? '--' : record.count}
            sub={
              record === null
                ? 'no week yet'
                : `${MEASURE_WORD[record.measure]}, week of ${dayMonth.format(utc(record.week))}`
            }
          />
          <Stat label="Clean weeks" value={all.cleanWeeks} />
        </div>
      )}
    </section>
  )
}

export default function Widget() {
  const q = useQuery(score, {}, { refreshOn: [updated], refetchIntervalMs: 5 * 60_000 })
  const offline = useConnection() === 'offline'
  const owner = useOwner()
  const { page } = useWidgetPage()
  const [wide, watch] = useWide(page)
  const [nudges, reloadNudges, lock] = useNudges()
  const now = useNow()
  const s = q.data
  // The bulbs, read once the score is in and again with it: the alarm and the rules share them.
  const [bulbs, rereadBulbs] = useBulbs(s === undefined ? null : s.at)
  const empty = s !== undefined && !s.anyRuns && s.red === null && s.overdue.length === 0
  const paused = s !== undefined && s.paused !== null
  const line = s === undefined ? null : scoreLine(s, now)
  const compact: CompactLine = offline
    ? { value: '--', state: COMPACT_STATE_TEXT.offline, tone: COMPACT_STATE_TONE.offline }
    : line === null
      ? q.isError
        ? { value: '--', state: COMPACT_STATE_TEXT.failing, tone: COMPACT_STATE_TONE.failing }
        : { value: '--' }
      : empty && !paused
        ? { value: '--', state: COMPACT_STATE_TEXT.empty, tone: COMPACT_STATE_TONE.empty }
        : line
  // The next deadline of a nudge whose lock is on, and its goal; none while the rules are paused.
  const next = (paused ? [] : (nudges ?? []))
    .filter((n) => n.lock && n.nextStart !== null)
    .map((nudge) => ({ at: Date.parse(nudge.nextStart ?? ''), nudge }))
    .filter((n) => n.at > now.getTime())
    .sort((a, b) => a.at - b.at)[0]
  // The rules' own 24-hour form on any screen (#1074): "Next at 09:00", "Red since 21:14".
  const clock = new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: owner?.timeZone,
  })
  // The goal the alarm names (its nudge and, for an owner goal, its key), whose rule shows as
  // chips under it; the paused card names none.
  const focus: OpenRun | null =
    s === undefined
      ? null
      : (openOf(s.red?.runs, s.red?.nudges ?? [])[0] ??
        (paused ? undefined : openOf(s.overdueRuns, s.overdue)[0]) ??
        (next === undefined
          ? null
          : {
              nudge: next.nudge.name,
              ...(next.nudge.key === null ? {} : { key: next.nudge.key }),
            }))
  return (
    <WidgetFrame
      family="glass"
      title={manifest.name}
      width={340}
      page={page ? 'wide' : undefined}
      compact={compact}
      subtitle={empty ? 'Nothing to count yet' : undefined}
      actions={
        <StaleBadge
          updatedAt={s === undefined ? null : new Date(s.at)}
          staleAfterMs={30 * 60_000}
          offline={offline}
        />
      }
    >
      {/* A failed read says core's words; only a read on its way says Loading…. */}
      {s === undefined &&
        (q.error !== null ? (
          <p role="alert" style={{ ...muted, color: 'var(--wb-tone-bad)' }}>
            {q.error.message}
          </p>
        ) : (
          <p style={muted}>Loading…</p>
        ))}
      {s !== undefined && (
        <div ref={watch} data-rl-body="" style={{ display: 'grid', gap: 16, minWidth: 0 }}>
          <Alarm
            s={s}
            nudges={nudges}
            next={next}
            clock={clock}
            timeZone={owner?.timeZone}
            noLights={bulbs === 'none'}
            pause={
              <PauseSwitch
                paused={paused}
                changed={() => {
                  reloadNudges()
                  return q.refetch()
                }}
              />
            }
          />
          <Rules
            nudges={nudges}
            lock={lock}
            paused={paused}
            changed={reloadNudges}
            bulbs={bulbs}
            rereadBulbs={rereadBulbs}
            refreshKey={s.at}
            redSince={s.red?.since ?? null}
            focus={focus}
            now={now}
            timeZone={owner?.timeZone}
            wide={wide}
            beforeRules={!empty && <Outcomes s={s} nudges={nudges} />}
          />
          {!empty && <AllTime s={s} wide={wide} />}
        </div>
      )}
    </WidgetFrame>
  )
}
