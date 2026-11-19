// Red Light's widget (#491, #588): while a light is red, the timer and the goals that turned it red;
// then the score's panels, the week's string of lights, the next deadline's time, and the rules (ADR-0037).
// It never ends a lock and has no Not today: giving up lives in Telegram and the hub.
import { CoreError } from '@silas/sdk/client'
import { useConnection, useCore, useOwner, useQuery } from '@silas/sdk/react'
import {
  Button,
  Card,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  OrbGlyph,
  StaleBadge,
  Stat,
  useWidgetPage,
  WidgetFrame,
  type CompactLine,
} from '@silas/ui'
import { useEffect, useState, type CSSProperties } from 'react'
import { z } from 'zod'
import { score, updated, type Bulb, type Score } from '../contract.ts'
import { duration, elapsedMinutes, scoreLine } from '../line.ts'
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

/** The clock, for the timer and the deadline's ring. */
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

const SOON_MS = 30 * 60_000
const DAY_LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S']
const BULB_COLOUR: Record<Bulb, string> = {
  // A global tone: `--wb-art-warm` lives only inside the art's own styles, so it drew nothing here.
  warm: 'var(--wb-tone-good)',
  red: 'var(--wb-tone-bad)',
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

const muted: CSSProperties = { color: 'var(--wb-text-muted)', margin: 0, fontSize: 12 }
const row: CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }
/** Each goal named by its portal's glyph, name and goal. */
function GoalLines({
  names,
  nudges,
}: {
  names: readonly string[]
  nudges: readonly Nudge[] | null
}) {
  const goals = (nudges ?? []).filter((n) => names.includes(n.name))
  return (
    <>
      {goals.map((n) => (
        <p key={n.name} style={{ ...row, flexWrap: 'nowrap', margin: 0 }} data-goal="">
          <span style={{ color: 'var(--wb-text-secondary)', display: 'inline-flex', flex: 'none' }}>
            <OrbGlyph name={n.glyph} size={20} />
          </span>
          <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            {n.title} · {n.goal}
          </span>
        </p>
      ))}
    </>
  )
}

/** The timer, and each goal that turned the light red. */
function RedCard({
  red,
  now,
  nudges,
}: {
  red: NonNullable<Score['red']>
  now: Date
  nudges: readonly Nudge[] | null
}) {
  return (
    <Card title="A light is red" accent="bad" aside={duration(elapsedMinutes(red.since, now))}>
      <GoalLines names={red.nudges} nudges={nudges} />
    </Card>
  )
}

/** Goals whose time passed with no light held (#673): quieter than red, and never called red. */
function OverdueCard({
  names,
  nudges,
}: {
  names: readonly string[]
  nudges: readonly Nudge[] | null
}) {
  return (
    <Card title="A goal is overdue">
      <GoalLines names={names} nudges={nudges} />
    </Card>
  )
}

/** The score's panels: this week against the record week, then the all-time counts. */
function Panels({ s, wide }: { s: Score; wide: boolean }) {
  const record = s.recordWeek
  const measure = record?.measure ?? 'dodged'
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: `repeat(${wide ? '6' : '2'}, minmax(0, 1fr))`,
        gap: 10,
      }}
      aria-label="Score"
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
  )
}

function Week({ s }: { s: Score }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between' }} aria-label="This week">
      {s.bulbs.map((b, i) => (
        <span key={b.day} style={{ display: 'grid', justifyItems: 'center', gap: 2 }} title={b.day}>
          <span
            data-bulb={b.bulb}
            style={{ width: 14, height: 14, borderRadius: 7, background: BULB_COLOUR[b.bulb] }}
          />
          <span style={muted}>{DAY_LETTERS[i]}</span>
        </span>
      ))}
    </div>
  )
}

/** The disc's and the widget's top (section 8): one strip of the week's three numbers and its dots,
 * with a quiet control that opens the six panels. */
function ScoreStrip({ s, open, toggle }: { s: Score; open: boolean; toggle: () => void }) {
  const big: CSSProperties = { fontSize: 15, fontWeight: 700, color: 'var(--wb-text)' }
  return (
    <div data-strip="" style={{ display: 'grid', justifyItems: 'center', gap: 2 }}>
      <p style={{ ...row, margin: 0, gap: 12, color: 'var(--wb-text-secondary)', fontSize: 12 }}>
        <span>
          <span style={big}>{s.dodged}</span> dodged
        </span>
        <span>
          <span style={big}>{s.redMinutes}</span> red min
        </span>
        <span>
          <span style={big}>{s.fixed}</span> fixed
        </span>
      </p>
      <p style={{ ...row, margin: 0, gap: 6, fontSize: 12, color: 'var(--wb-text-secondary)' }}>
        This week
        <span aria-label="This week's lights" style={{ display: 'inline-flex', gap: 4 }}>
          {s.bulbs.map((b) => (
            <span
              key={b.day}
              title={b.day}
              data-dot={b.bulb}
              style={{ width: 9, height: 9, borderRadius: 5, background: BULB_COLOUR[b.bulb] }}
            />
          ))}
        </span>
        <Button style={quiet} aria-expanded={open} onClick={toggle}>
          {open ? 'Less' : 'Score ›'}
        </Button>
      </p>
    </div>
  )
}

export default function Widget() {
  const q = useQuery(score, {}, { refreshOn: [updated], refetchIntervalMs: 5 * 60_000 })
  const offline = useConnection() === 'offline'
  const owner = useOwner()
  const { page } = useWidgetPage()
  const [nudges, reloadNudges, lock] = useNudges()
  const now = useNow()
  // Off the page the score is one strip; its control opens the six panels.
  const [scoreOpen, setScoreOpen] = useState(false)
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
  // The next deadline of a nudge whose lock is on: its clock time, never its name.
  const next = (nudges ?? [])
    .filter((n) => n.lock)
    .map((n) => (n.nextStart === null ? NaN : Date.parse(n.nextStart)))
    .filter((t) => t > now.getTime())
    .sort((a, b) => a - b)[0]
  const soon = next !== undefined && next - now.getTime() <= SOON_MS
  const clock = new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: owner?.timeZone,
  })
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
        <div style={{ display: 'grid', gap: 12 }}>
          {s.red !== null && <RedCard red={s.red} now={now} nudges={nudges} />}
          {s.red === null && s.overdue.length > 0 && (
            <OverdueCard names={s.overdue} nudges={nudges} />
          )}
          {!empty && !page && s.red === null && (
            <ScoreStrip
              s={s}
              open={scoreOpen}
              toggle={() => {
                setScoreOpen(!scoreOpen)
              }}
            />
          )}
          {!empty && (page || (scoreOpen && s.red === null)) && (
            // On the page one framed strip: the six panels, then the week at its right end.
            <div
              data-score-strip=""
              style={
                page
                  ? {
                      display: 'grid',
                      gridTemplateColumns: 'minmax(0, 1fr) 240px',
                      gap: 24,
                      alignItems: 'center',
                      padding: '12px 16px',
                      borderRadius: 12,
                      border: '1px solid var(--wb-control-border)',
                    }
                  : { display: 'grid', gap: 12 }
              }
            >
              <Panels s={s} wide={page} />
              <div style={{ display: 'grid', gap: 6 }}>
                <Week s={s} />
                <p style={muted}>
                  This week: fixed {s.fixed} · gave up {s.gaveUp} · clean weeks {s.cleanWeeks}
                </p>
              </div>
            </div>
          )}
          <Rules
            nudges={nudges}
            lock={lock}
            changed={reloadNudges}
            refreshKey={s.at}
            redSince={s.red?.since ?? null}
            now={now}
            timeZone={owner?.timeZone}
            wide={page}
          />
          {s.red === null && next !== undefined && (
            <p
              style={{
                ...row,
                margin: 0,
                justifyContent: 'center',
                fontSize: 12,
                color: 'var(--wb-text-secondary)',
              }}
              data-next=""
            >
              <span
                data-soon={soon ? '' : undefined}
                style={{
                  width: 14,
                  height: 14,
                  borderRadius: 7,
                  border: `3px solid ${soon ? 'var(--wb-tone-warn)' : 'var(--wb-track)'}`,
                }}
              />
              Next at {clock.format(next)}
              {soon && ` · in ${duration(Math.ceil((next - now.getTime()) / 60_000))}`}
            </p>
          )}
        </div>
      )}
    </WidgetFrame>
  )
}
