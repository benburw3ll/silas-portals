// Red Light's widget (#491, #588): while a light is red, the timer and the goals that turned it red;
// then the score's panels, the week's string of lights, the next deadline's time, and the rules (ADR-0037).
// It never ends a lock and has no Not today: giving up lives in Telegram and the hub.
import { CoreError } from '@silas/sdk/client'
import { useConnection, useCore, useOwner, useQuery } from '@silas/sdk/react'
import {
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
import { Rules } from './rules.tsx'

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
    }),
  ),
})
export type Nudge = z.infer<typeof NudgeList>['nudges'][number]

/** Core's nudges, or null while core has no list for this widget (404, offline). */
function useNudges(): [readonly Nudge[] | null, () => void] {
  const client = useCore()
  const [list, setList] = useState<readonly Nudge[] | null>(null)
  // Bumped after a rule changes, to read the list again.
  const [round, setRound] = useState(0)
  useEffect(() => {
    let live = true
    const load = () => {
      client.request('GET', '/v1/nudges', NudgeList).then(
        (v) => {
          if (live) setList(v.nudges)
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
    const timer = setInterval(load, 5 * 60_000)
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
/** The timer, and each goal that turned the light red by its portal's glyph, name and goal. */
function RedCard({
  red,
  now,
  nudges,
}: {
  red: NonNullable<Score['red']>
  now: Date
  nudges: readonly Nudge[] | null
}) {
  const goals = (nudges ?? []).filter((n) => red.nudges.includes(n.name))
  return (
    <Card title="A light is red" accent="bad" aside={duration(elapsedMinutes(red.since, now))}>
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

export default function Widget() {
  const q = useQuery(score, {}, { refreshOn: [updated], refetchIntervalMs: 5 * 60_000 })
  const offline = useConnection() === 'offline'
  const owner = useOwner()
  const { page } = useWidgetPage()
  const [nudges, reloadNudges] = useNudges()
  const now = useNow()
  const s = q.data
  const empty = s !== undefined && !s.anyRuns && s.red === null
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
          {!empty && (
            <>
              <Panels s={s} wide={page} />
              <Week s={s} />
              <p style={muted}>
                This week: fixed {s.fixed} · gave up {s.gaveUp} · clean weeks {s.cleanWeeks}
              </p>
            </>
          )}
          {s.red === null && next !== undefined && (
            <p style={{ ...row, margin: 0 }} data-next="">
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
          <Rules
            nudges={nudges}
            changed={reloadNudges}
            refreshKey={s.at}
            redSince={s.red?.since ?? null}
            now={now}
            timeZone={owner?.timeZone}
            wide={page}
          />
        </div>
      )}
    </WidgetFrame>
  )
}
