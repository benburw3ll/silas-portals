// Red Light's widget (#491): the score, the week's string of lights, and while a light is red the
// timer and the puzzle. It never ends a lock and has no Not today: giving up lives in Telegram and
// the hub. Portals appear only by glyph and title, never by name or goal.
import { CoreError } from '@silas/sdk/client'
import { useAction, useConnection, useCore, useOwner, useQuery } from '@silas/sdk/react'
import {
  Button,
  Card,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  OrbGlyph,
  StaleBadge,
  Stat,
  WidgetFrame,
  type CompactLine,
} from '@silas/ui'
import { useEffect, useState, type CSSProperties } from 'react'
import { z } from 'zod'
import { hint, score, updated, type Bulb, type Score } from '../contract.ts'
import { duration, elapsedMinutes, scoreLine } from '../line.ts'
import { manifest } from '../manifest.ts'

/** Core's nudge list as a portal that listens to core's nudge events reads it (#145). */
const NudgeList = z.object({
  nudges: z.array(
    z.object({
      portal: z.string(),
      glyph: z.string(),
      title: z.string(),
      lock: z.boolean(),
      nextStart: z.iso.datetime({ offset: true }).nullable(),
    }),
  ),
})
type LockNudge = z.infer<typeof NudgeList>['nudges'][number]

/** The nudges whose lock is on, or null while core has no list for this widget (404, offline). */
function useLockNudges(): readonly LockNudge[] | null {
  const client = useCore()
  const [list, setList] = useState<readonly LockNudge[] | null>(null)
  useEffect(() => {
    let live = true
    const load = () => {
      client.request('GET', '/v1/nudges', NudgeList).then(
        (v) => {
          if (live) setList(v.nudges.filter((n) => n.lock))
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
  }, [client])
  return list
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
  warm: 'var(--wb-art-warm)',
  red: 'var(--wb-tone-bad)',
  grey: 'var(--wb-track)',
}

const fastest = (seconds: number | null) =>
  seconds === null
    ? '--'
    : seconds < 60
      ? `${String(seconds)} s`
      : duration(Math.ceil(seconds / 60))

const muted: CSSProperties = { color: 'var(--wb-text-muted)', margin: 0 }
const row: CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }

/** One portal by its glyph only, as the puzzle shows it. */
const Glyph = ({ name }: { name: string }) => (
  <span data-candidate="" style={{ color: 'var(--wb-text-secondary)', display: 'inline-flex' }}>
    <OrbGlyph name={name} size={24} />
  </span>
)

function RedCard({
  red,
  now,
  candidates,
  onHint,
  hinting,
  failed,
}: {
  red: NonNullable<Score['red']>
  now: Date
  candidates: readonly LockNudge[] | null
  onHint: () => void
  hinting: boolean
  failed: boolean
}) {
  // With one lock nudge on, or no list, there is nothing to guess: the timer only.
  const guess = candidates !== null && candidates.length > 1
  const revealed = (candidates ?? []).filter((c) => red.portals.includes(c.portal))
  return (
    <Card title="A light is red" accent="bad" aside={duration(elapsedMinutes(red.since, now))}>
      {guess && !red.hinted && (
        <div style={row}>
          {candidates.map((c) => (
            <Glyph key={c.portal} name={c.glyph} />
          ))}
          {red.open && (
            <Button variant="primary" onClick={onHint} disabled={hinting}>
              Hint
            </Button>
          )}
          {failed && <span style={muted}>The hint didn’t come. Try again.</span>}
        </div>
      )}
      {guess && red.hinted && revealed.length > 0 && (
        <div style={row} data-revealed="">
          {revealed.map((c) => (
            <span key={c.portal} style={row}>
              <Glyph name={c.glyph} />
              {c.title}
            </span>
          ))}
        </div>
      )}
    </Card>
  )
}

function Week({ s }: { s: Score }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between' }} aria-label="This week">
      {s.bulbs.map((b, i) => (
        <span
          key={b.day}
          style={{ display: 'grid', justifyItems: 'center', gap: 2, position: 'relative' }}
          title={b.day}
        >
          <span
            data-bulb={b.bulb}
            data-spark={b.spark ? '' : undefined}
            style={{ width: 14, height: 14, borderRadius: 7, background: BULB_COLOUR[b.bulb] }}
          />
          {b.spark && (
            <span
              role="img"
              aria-label="fixed without a hint"
              style={{ position: 'absolute', top: -6, right: -6, color: 'var(--wb-text)' }}
            >
              ✦
            </span>
          )}
          <span style={muted}>{DAY_LETTERS[i]}</span>
        </span>
      ))}
    </div>
  )
}

export default function Widget() {
  const q = useQuery(score, {}, { refreshOn: [updated], refetchIntervalMs: 5 * 60_000 })
  const giveHint = useAction(hint, { invalidates: [score] })
  const offline = useConnection() === 'offline'
  const owner = useOwner()
  const lockNudges = useLockNudges()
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
  // The puzzle's candidates, one per portal; the next deadline's clock time, never its name.
  const candidates =
    lockNudges === null
      ? null
      : lockNudges.filter((n, i) => lockNudges.findIndex((m) => m.portal === n.portal) === i)
  const next = (lockNudges ?? [])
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
      width={300}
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
        <div style={{ display: 'grid', gap: 10 }}>
          {s.red !== null && (
            <RedCard
              red={s.red}
              now={now}
              candidates={candidates}
              onHint={() => {
                giveHint.mutate({})
              }}
              hinting={giveHint.isPending}
              failed={giveHint.isError}
            />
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
          {!empty && <Numbers s={s} />}
        </div>
      )}
    </WidgetFrame>
  )
}

/** The week's numbers, its string of lights and the clean weeks. */
function Numbers({ s }: { s: Score }) {
  return (
    <>
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <Stat label="Dodged" value={s.dodged} sub="this week" />
        <Stat
          label="Red minutes"
          value={s.redMinutes}
          sub={`last week ${String(s.lastWeekRedMinutes)}`}
        />
      </div>
      <p style={muted}>
        Fixed {s.fixed} · Gave up {s.gaveUp} · Fastest fix {fastest(s.fastestFixSeconds)}
      </p>
      <Week s={s} />
      <p style={muted}>Clean weeks: {s.cleanWeeks}</p>
    </>
  )
}
