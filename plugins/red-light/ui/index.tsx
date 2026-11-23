// Red Light's widget (#491, #588; the console's Red Light pane, #701): first the alarm (what is
// red, since when, the time since counting every second, and what ends it; with nothing red, what
// is next and when), then its rule as three chips, the rules as a table, every bulb by room as a
// lamp, the last 14 days, and the score folded under one line when the body is narrow. The same
// body from a 340 px widget to the console's 656 px pane. It never ends a lock and has no Not
// today: giving up lives in Telegram and the hub.
import { CoreError } from '@silas/sdk/client'
import { useConnection, useCore, useOwner, useQuery } from '@silas/sdk/react'
import {
  Button,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  StaleBadge,
  Stat,
  useWidgetPage,
  WidgetFrame,
  type CompactLine,
} from '@silas/ui'
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { z } from 'zod'
import { score, updated, type Bulb, type Score } from '../contract.ts'
import { duration, scoreLine } from '../line.ts'
import { manifest } from '../manifest.ts'
import { quiet, Rules } from './rules.tsx'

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

/** The clock for the rules and the deadline: every 30 seconds. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(new Date())
    }, 30_000)
    return () => {
      clearInterval(timer)
    }
  }, [])
  return now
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
/** A day of the last 14: red, dodged (warm), nothing; never green, a dodged day is plain light. */
const DAY_FILL: Record<Bulb, string> = {
  red: 'var(--wb-tone-bad)',
  warm: 'color-mix(in srgb, var(--wb-text) 24%, transparent)',
  grey: 'var(--wb-track)',
}
const MEASURE_WORD = { dodged: 'Dodged', fixed: 'Turned off' } as const
const weekDay = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
})

const fastest = (seconds: number | null) =>
  seconds === null
    ? '--'
    : seconds < 60
      ? `${String(seconds)} s`
      : duration(Math.ceil(seconds / 60))

const pad = (n: number) => String(n).padStart(2, '0')
/** "01:02:03": hours, minutes and seconds between two times, never below zero. */
export function hms(from: number, to: number): string {
  const s = Math.max(0, Math.floor((to - from) / 1000))
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`
}
/** "2026-11-19" in the owner's zone. */
const dayIn = (at: Date, timeZone: string | undefined) =>
  new Intl.DateTimeFormat('en-CA', { timeZone }).format(at)
/** The day `days` after a "YYYY-MM-DD" day. */
const addDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)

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
const isAre = (names: readonly string[]) => (names.length > 1 ? 'are' : 'is')
/** Goal names in plain words: "Goal A", "Goal A and Goal B"; "A goal" when core named none. */
function goalsOf(names: readonly string[], nudges: readonly Nudge[] | null): string {
  const known = names.map((name) => nudges?.find((n) => n.name === name)?.goal)
  const words = known.filter((g): g is string => g !== undefined)
  if (words.length === 0) return names.length > 1 ? 'Some goals' : 'A goal'
  return words.length === 1
    ? (words[0] ?? '')
    : `${words.slice(0, -1).join(', ')} and ${words.at(-1) ?? ''}`
}

/**
 * The alarm (#701): while a light is red, what is overdue, since when, the time since in the
 * number face counting every second, and what ends it; a goal overdue with no light held, the same
 * without the clock and never called red; else the next deadline counting down; else all clear.
 */
function Alarm({
  s,
  nudges,
  next,
  clock,
}: {
  s: Score
  nudges: readonly Nudge[] | null
  next: { at: number; nudge: Nudge } | undefined
  clock: Intl.DateTimeFormat
}) {
  const now = useSeconds().getTime()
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
  const big: CSSProperties = { ...number, margin: '8px 0 0', fontSize: 34, lineHeight: 1 }
  const pre: CSSProperties = {
    ...number,
    fontSize: 15,
    marginRight: 10,
    color: 'var(--wb-text-muted)',
  }
  if (s.red !== null) {
    const goal = goalsOf(s.red.nudges, nudges)
    const since = Date.parse(s.red.since)
    return (
      <section aria-label="Alarm" data-alarm="red" style={card('bad')}>
        <p style={{ ...capStyle, color: 'var(--wb-tone-bad)' }}>Red since {clock.format(since)}</p>
        <h3 style={h}>
          {goal} {isAre(s.red.nudges)} overdue
        </h3>
        <p style={big} data-time-since="">
          <span style={pre}>for</span>
          {hms(since, now)}
        </p>
        <p style={{ ...muted, color: 'var(--wb-text-secondary)' }}>Ends when {goal} is done.</p>
      </section>
    )
  }
  if (s.overdue.length > 0) {
    const goal = goalsOf(s.overdue, nudges)
    return (
      <section aria-label="Alarm" data-alarm="overdue" style={card('warn')}>
        <p style={{ ...capStyle, color: 'var(--wb-tone-warn)' }}>Overdue</p>
        <h3 style={h}>
          {goal} {isAre(s.overdue)} overdue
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
        <p style={{ ...capStyle, ...(soon ? { color: 'var(--wb-tone-warn)' } : {}) }} data-next="">
          Next at {clock.format(next.at)}
        </p>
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
  return (
    <section aria-label="Alarm" data-alarm="clear" style={card(null)}>
      <p style={capStyle}>All clear</p>
      <h3 style={h}>No light is red</h3>
    </section>
  )
}

/** The last 14 days from the score, red or dodged, with the counts in the number face. */
function Days({ s, today }: { s: Score; today: string }) {
  const week1 = useQuery(score, { week: addDays(today, -7) })
  const week2 = useQuery(score, { week: addDays(today, -14) })
  const byDay = new Map<string, Bulb>()
  for (const w of [week2.data, week1.data, s])
    for (const b of w?.bulbs ?? []) byDay.set(b.day, b.bulb)
  const days = [...byDay]
    .filter(([day]) => day <= today)
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-14)
  const red = days.filter(([, b]) => b === 'red').length
  const dodged = days.filter(([, b]) => b === 'warm').length
  const columns = `repeat(${String(Math.max(days.length, 1))}, minmax(0, 1fr))`
  return (
    <section aria-label="Last 14 days" data-days="" style={{ display: 'grid', gap: 6 }}>
      <p style={{ ...capStyle, display: 'flex', justifyContent: 'space-between', gap: 8 }}>
        <span>Last 14 days</span>
        <span style={{ ...number, letterSpacing: 0, textTransform: 'none' }} data-days-count="">
          {dodged} dodged · {red} red
        </span>
      </p>
      <div style={{ display: 'grid', gridTemplateColumns: columns, gap: 3 }}>
        {days.map(([day, bulb]) => (
          <span
            key={day}
            title={day}
            data-day={bulb}
            style={{
              height: 22,
              borderRadius: 2,
              background: day === today && bulb === 'grey' ? 'transparent' : DAY_FILL[bulb],
              boxShadow:
                day === today && bulb === 'grey'
                  ? 'inset 0 0 0 1px var(--wb-text-muted)'
                  : undefined,
            }}
          />
        ))}
      </div>
      <div
        aria-hidden
        style={{ ...number, display: 'grid', gridTemplateColumns: columns, gap: 3, fontSize: 10 }}
      >
        {days.map(([day]) => (
          <span key={day} style={{ color: 'var(--wb-text-muted)', textAlign: 'center' }}>
            {DAY_LETTERS[new Date(`${day}T00:00:00Z`).getUTCDay()]}
          </span>
        ))}
      </div>
    </section>
  )
}

/** The score: one line with the week's numbers; its panels open from it, or show when wide. */
function ScorePart({ s, wide }: { s: Score; wide: boolean }) {
  const [open, setOpen] = useState(false)
  const record = s.recordWeek
  const measure = record?.measure ?? 'dodged'
  const shown = wide || open
  return (
    <section aria-label="Score" data-score="" style={{ display: 'grid', gap: 10 }}>
      <p
        data-strip=""
        style={{
          ...muted,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 10,
          color: 'var(--wb-text-secondary)',
        }}
      >
        <span style={capStyle}>Score</span>
        <span>
          <span style={{ ...number, color: 'var(--wb-text)' }}>{s.dodged}</span> dodged
        </span>
        <span>
          <span style={{ ...number, color: 'var(--wb-text)' }}>{s.redMinutes}</span> red min
        </span>
        <span>
          <span style={{ ...number, color: 'var(--wb-text)' }}>{s.fixed}</span> fixed
        </span>
        {!wide && (
          <Button
            style={{ ...quiet, marginLeft: 'auto' }}
            aria-expanded={open}
            onClick={() => {
              setOpen(!open)
            }}
          >
            {open ? 'Less' : 'Score ›'}
          </Button>
        )}
      </p>
      {shown && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: `repeat(${wide ? '3' : '2'}, minmax(0, 1fr))`,
            gap: 10,
          }}
          data-panels=""
        >
          <Stat
            label={`${MEASURE_WORD[measure]} this week`}
            value={s[measure]}
            sub={
              record === null
                ? 'no record week yet'
                : `record ${String(record.count)}, week of ${weekDay.format(new Date(`${record.week}T00:00:00Z`))}`
            }
          />
          <Stat
            label="Red minutes"
            value={s.redMinutes}
            sub={`last week ${String(s.lastWeekRedMinutes)}`}
          />
          <Stat label="Turned off" value={s.fixedAllTime} sub="all time" />
          <Stat label="Dodged" value={s.dodgedAllTime} sub="all time" />
          <Stat label="Fastest fix" value={fastest(s.fastestFixEverSeconds)} sub="ever" />
          <Stat label="Red over 4 h" value={s.longRed} sub="all time" />
        </div>
      )}
      {shown && (
        <p style={muted}>
          This week: fixed {s.fixed} · gave up {s.gaveUp} · clean weeks {s.cleanWeeks}
        </p>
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
  const empty = s !== undefined && !s.anyRuns && s.red === null && s.overdue.length === 0
  const line = s === undefined ? null : scoreLine(s, now)
  const compact: CompactLine = offline
    ? { value: '--', state: COMPACT_STATE_TEXT.offline, tone: COMPACT_STATE_TONE.offline }
    : line === null
      ? q.isError
        ? { value: '--', state: COMPACT_STATE_TEXT.failing, tone: COMPACT_STATE_TONE.failing }
        : { value: '--' }
      : empty
        ? { value: '--', state: COMPACT_STATE_TEXT.empty, tone: COMPACT_STATE_TONE.empty }
        : { value: line.value, tone: line.tone }
  // The next deadline of a nudge whose lock is on, and its goal.
  const next = (nudges ?? [])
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
  // The goal the alarm names, whose rule shows as chips under it.
  const focus =
    s === undefined ? null : (s.red?.nudges[0] ?? s.overdue[0] ?? next?.nudge.name ?? null)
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
      {s !== undefined && (
        <div ref={watch} data-rl-body="" style={{ display: 'grid', gap: 16, minWidth: 0 }}>
          <Alarm s={s} nudges={nudges} next={next} clock={clock} />
          <Rules
            nudges={nudges}
            lock={lock}
            changed={reloadNudges}
            refreshKey={s.at}
            redSince={s.red?.since ?? null}
            focus={focus}
            now={now}
            timeZone={owner?.timeZone}
            wide={wide}
          />
          {!empty && <Days s={s} today={dayIn(now, owner?.timeZone)} />}
          {!empty && <ScorePart s={s} wide={wide} />}
        </div>
      )}
    </WidgetFrame>
  )
}
