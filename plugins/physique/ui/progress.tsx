// Physique's Progress section (#942): how the body changes week by week, read passively from the
// check-ins. The trend line, a chart of the weeks' Overall score, the score changes over 1, 4 and
// 12 weeks and since the first, Claude's newest read with the earlier ones folded, the compared
// check-ins' photos side by side with the weight on their days, Read now and the automatic weekly
// read's switch. No weight chart or change: the Weight portal has them. Scores going up are good,
// down bad.
import type { CoreError } from '@silas/sdk/client'
import { useAction, useOwner, useQuery } from '@silas/sdk/react'
import {
  Button,
  Card,
  Chip,
  dayLabel,
  daysBetween,
  Num,
  shortDate,
  Toggle,
  type Tone,
} from '@silas/ui'
import { useState, type CSSProperties } from 'react'
import type { z } from 'zod'
import {
  CATEGORIES,
  progress,
  progressRead,
  readProgress,
  setProgressAuto,
  updated,
  type Checkin as CheckinSchema,
  type ProgressChangeT,
  type ProgressReadT,
  type ProgressT,
  type ProgressWeekT,
} from '../contract.ts'
import { signed } from '../format.ts'
import { ChartBox, count, Fold, inZone, muted, row, Thumb } from './pieces.tsx'

type Checkin = z.output<typeof CheckinSchema>
type Note = { text: string; tone: Tone } | null

/** The line before the first check-in or weigh-in: what will appear, and that it fills itself. */
export const PROGRESS_EMPTY_LINE =
  'Your body change week by week will show here: scores and a weekly read of your photos. It fills itself from your check-ins.'

/** What Read now says when there was nothing to read (readProgress's `reason`). */
export const READ_REASON: Record<'no-photos' | 'no-earlier', string> = {
  'no-photos': 'No check-in photos to read yet. Add a check-in with photos, then read again.',
  'no-earlier':
    'Nothing earlier to compare with yet: the read needs an earlier check-in with photos.',
}

const TREND: Record<ProgressReadT['regions'][number]['trend'], [string, Tone]> = {
  better: ['better', 'good'],
  worse: ['worse', 'bad'],
  same: ['same', 'neutral'],
  unclear: ['unclear', 'neutral'],
}

/** A score's change: up is good, down bad, under a twentieth either way the same. */
export function deltaTone(v: number): Tone {
  if (v >= 0.05) return 'good'
  if (v <= -0.05) return 'bad'
  return 'neutral'
}

/** No week has a check-in: nothing to show but the empty line (weigh-ins alone are Weight's). */
export const isEmpty = (p: ProgressT) => p.weeks.every((w) => w.checkin === null)

/** A change's name: "1 week", "4 weeks", and the last one "Since 11/3" (since the first week). */
const changeName = (c: ProgressChangeT, last: boolean) =>
  last ? `Since ${shortDate(c.from)}` : count(c.weeks, 'week')

/**
 * The check-ins to compare, newest first, each with photos: the newest read's compared ones, or
 * before any read the newest week's, the one about four weeks before it and the first.
 */
export function compareSet(p: ProgressT, checkins: readonly Checkin[]): Checkin[] {
  const withPhotos = checkins.filter((c) => c.photos.length > 0)
  let picked: (Checkin | undefined)[]
  if (p.read !== null) {
    picked = p.read.compared.map((d) => withPhotos.filter((c) => c.date.slice(0, 10) === d).at(-1))
  } else {
    const weeks = p.weeks.filter((w) => w.checkin !== null && w.photos > 0)
    // A week's `checkin` is its newest, photos or not: take the week's newest one with photos.
    const at = (w: ProgressWeekT | undefined) =>
      w === undefined
        ? undefined
        : withPhotos.findLast((c) => {
            const d = daysBetween(w.weekOf, c.date.slice(0, 10))
            return d >= 0 && d <= 6
          })
    const newest = weeks[0]
    const month =
      newest === undefined
        ? undefined
        : weeks.find((w) => daysBetween(w.weekOf, newest.weekOf) >= 28)
    // The first is the first check-in with photos, as the read takes it, even when it is older
    // than the weeks shown (12 by default): the oldest week shown isn't "the first" (#942).
    const first = withPhotos.reduce<Checkin | undefined>(
      (a, c) => (a === undefined || c.date.slice(0, 10) < a.date.slice(0, 10) ? c : a),
      undefined,
    )
    picked = [at(newest), at(month), first]
  }
  const seen = new Set<number>()
  return picked.filter((c): c is Checkin => {
    if (c === undefined || seen.has(c.index)) return false
    seen.add(c.index)
    return true
  })
}

/** The Progress section: its own query, so the rest of the body never waits on it. */
export function ProgressSection({ checkins }: { checkins: readonly Checkin[] }) {
  const query = useQuery(progress, {}, { refreshOn: [updated, progressRead] })
  const p = query.data
  if (p === undefined) {
    return (
      <p style={muted}>
        {query.error === null ? 'Loading…' : `Progress isn't available: ${query.error.message}`}
      </p>
    )
  }
  if (isEmpty(p)) return <p style={{ ...muted, margin: '2px' }}>{PROGRESS_EMPTY_LINE}</p>
  return <Body p={p} checkins={checkins} />
}

function Body({ p, checkins }: { p: ProgressT; checkins: readonly Checkin[] }) {
  const timeZone = useOwner()?.timeZone
  const read = useAction(readProgress, { invalidates: [progress] })
  const auto = useAction(setProgressAuto, { invalidates: [progress] })
  const [note, setNote] = useState<Note>(null)

  const readNow = () => {
    setNote({ text: 'Reading the newest check-in’s photos against earlier ones…', tone: 'neutral' })
    read.mutate(
      {},
      {
        onSuccess: (r) => {
          if (r.reason !== null) setNote({ text: READ_REASON[r.reason], tone: 'warn' })
          else if (r.read !== null) setNote({ text: `Read by ${r.read.model}.`, tone: 'good' })
          else setNote(null)
        },
        onError: (err: CoreError) => {
          setNote({ text: `Claude couldn't read the progress: ${err.message}`, tone: 'bad' })
        },
      },
    )
  }

  return (
    <section aria-label="Progress">
      {p.line !== '' && (
        <p style={{ margin: '0 2px 8px', fontSize: 15, fontWeight: 600, lineHeight: 1.3 }}>
          {p.line}
        </p>
      )}
      <ChartBox fallback={300}>{(w) => <WeeksChart weeks={p.weeks} width={w} />}</ChartBox>
      {p.changes.length > 0 && <Changes changes={p.changes} />}
      <ComparePhotos
        key={p.read?.judgedAt ?? 'none'}
        sets={compareSet(p, checkins)}
        unit={p.unit}
      />
      <div style={{ ...row, alignItems: 'center' }}>
        <Button variant="primary" disabled={read.isPending} onClick={readNow}>
          {read.isPending ? 'Reading…' : 'Read now'}
        </Button>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Toggle
            label="Automatic weekly read"
            checked={p.auto}
            disabled={auto.isPending}
            onChange={(on) => {
              auto.mutate({ on })
            }}
          />
          <span style={muted} aria-hidden>
            Automatic weekly read
          </span>
        </span>
      </div>
      {/* The switch snaps back when the change fails: the line under it says why (#1496). */}
      {auto.error !== null && (
        <p
          role="alert"
          style={{ color: 'var(--wb-tone-bad-to)', fontSize: 11, margin: '6px 2px 0' }}
        >
          Couldn't change the weekly read: {auto.error.message}
        </p>
      )}
      {note !== null && (
        <p
          role="status"
          style={{ color: `var(--wb-tone-${note.tone}-to)`, fontSize: 11, margin: '8px 2px 0' }}
        >
          {note.text}
        </p>
      )}
      {p.read === null ? (
        <p style={muted}>No read yet: Silas reads the week’s photos against earlier ones.</p>
      ) : (
        <ReadCard read={p.read} timeZone={timeZone} />
      )}
      {p.reads.length > 0 && (
        <Fold title={`Earlier reads  (${String(p.reads.length)})`}>
          {p.reads.map((r) => (
            <ReadCard key={r.judgedAt} read={r} timeZone={timeZone} />
          ))}
        </Fold>
      )}
    </section>
  )
}

const H = 140
const LEFT = 22
const RIGHT = 8
const TOP = 18
const AXIS = 16

/** Runs of consecutive weeks with a value, so an empty week leaves a gap in the line. */
function runs(values: readonly (number | null)[]): { i: number; v: number }[][] {
  const out: { i: number; v: number }[][] = []
  let cur: { i: number; v: number }[] = []
  values.forEach((v, i) => {
    if (v === null) {
      if (cur.length > 0) out.push(cur)
      cur = []
    } else cur.push({ i, v })
  })
  if (cur.length > 0) out.push(cur)
  return out
}

const axisText: CSSProperties = {
  fill: 'var(--wb-text-muted)',
  fontFamily: 'var(--wb-font-number)',
  fontSize: 9,
}

/**
 * The weeks, oldest left and newest right: the Overall score as dots joined by a line, 0 to 10.
 * A week without a judged check-in is a gap. No weight here: the Weight portal charts it, and
 * the check-ins show the weight on their own days.
 */
export function WeeksChart(props: { weeks: readonly ProgressWeekT[]; width: number }) {
  const weeks = [...props.weeks].reverse()
  const width = Math.max(200, props.width)
  const n = Math.max(1, weeks.length)
  const pw = width - LEFT - RIGHT
  const ph = H - TOP - AXIS
  const slot = pw / n
  const x = (i: number) => LEFT + slot * i + slot / 2
  const overall = weeks.map((w) => w.scores?.Overall ?? null)
  const yS = (v: number) => TOP + ph * (1 - Math.min(10, Math.max(0, v)) / 10)
  const points = (rs: { i: number; v: number }[]) =>
    rs.map((r) => `${x(r.i).toFixed(1)},${yS(r.v).toFixed(1)}`).join(' ')
  // Dates under the slots, anchored on the newest, about 56 px apart.
  const step = Math.max(1, Math.ceil(56 / slot))
  const label = `Overall score by week, ${count(weeks.length, 'week')}`
  return (
    <figure style={{ margin: '0 0 4px' }}>
      <svg
        width={width}
        height={H}
        viewBox={`0 0 ${String(width)} ${String(H)}`}
        role="img"
        aria-label={label}
        style={{ display: 'block', overflow: 'visible' }}
      >
        <text x={0} y={6} style={axisText}>
          /10
        </text>
        {[0, 0.5, 1].map((f) => {
          const gy = Math.round(TOP + ph * f) + 0.5
          return (
            <g key={f}>
              <line
                x1={LEFT}
                x2={LEFT + pw}
                y1={gy}
                y2={gy}
                style={{ stroke: 'var(--wb-chart-grid)' }}
              />
              <text x={0} y={gy} dominantBaseline="middle" style={axisText}>
                {(10 - 10 * f).toFixed(0)}
              </text>
            </g>
          )
        })}
        {weeks.map((w, i) =>
          (weeks.length - 1 - i) % step === 0 ? (
            <text key={w.weekOf} x={x(i)} y={H - 3} textAnchor="middle" style={axisText}>
              {shortDate(w.weekOf)}
            </text>
          ) : null,
        )}
        {runs(overall).map((r) =>
          r.length > 1 ? (
            <polyline
              key={`s${String(r[0]?.i)}`}
              points={points(r)}
              style={{
                fill: 'none',
                stroke: 'var(--wb-chart-series-2)',
                strokeWidth: 2,
                strokeLinejoin: 'round',
              }}
            />
          ) : null,
        )}
        {overall.map((v, i) =>
          v === null ? null : (
            <circle
              key={`sd${String(i)}`}
              cx={x(i)}
              cy={yS(v)}
              r={3}
              style={{ fill: 'var(--wb-chart-series-2)' }}
            >
              <title>{`Week of ${shortDate(weeks[i]?.weekOf ?? '')}: Overall ${v.toFixed(1)}/10`}</title>
            </circle>
          ),
        )}
      </svg>
      <figcaption style={muted}>
        <span aria-hidden style={{ color: 'var(--wb-chart-series-2)' }}>
          ●{' '}
        </span>
        Overall score by week
      </figcaption>
    </figure>
  )
}

/** The changes in score, one span at a time, by category in state colours. */
function Changes({ changes }: { changes: readonly ProgressChangeT[] }) {
  const four = changes.findIndex((c) => c.weeks === 4)
  const [pick, setPick] = useState(four === -1 ? 0 : four)
  const c = changes[Math.min(pick, changes.length - 1)]
  if (c === undefined) return null
  const cats = ['Overall', ...CATEGORIES.filter((k) => k !== 'Overall')].filter(
    (k) => c.scores?.[k] !== undefined,
  )
  return (
    <div style={{ marginTop: 6 }}>
      <div
        role="group"
        aria-label="Change over"
        style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}
      >
        {changes.map((ch, i) => (
          <Button
            key={`${String(i)}-${String(ch.weeks)}-${ch.from}`}
            aria-pressed={i === pick}
            onClick={() => {
              setPick(i)
            }}
          >
            {changeName(ch, i === changes.length - 1)}
          </Button>
        ))}
      </div>
      <ul
        aria-label={`Change over ${changeName(c, pick === changes.length - 1)}`}
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 6,
          margin: '6px 0 0',
          padding: 0,
          listStyle: 'none',
        }}
      >
        {cats.map((k) => {
          const v = c.scores?.[k] ?? 0
          return (
            <li key={k} data-tone={deltaTone(v)}>
              <Chip tone={deltaTone(v)}>
                {`${k} `}
                <Num>{signed(v)}</Num>
              </Chip>
            </li>
          )
        })}
      </ul>
      {cats.length === 0 && (
        <p style={muted}>No judged check-in at both ends of this span to compare.</p>
      )}
    </div>
  )
}

/** A read: the summary, the regions with their trend, the weight's fit, confidence and what next. */
function ReadCard(props: { read: ProgressReadT; timeZone: string | undefined }) {
  const r = props.read
  const at = new Date(r.judgedAt).toLocaleString(undefined, {
    ...inZone(props.timeZone),
    dateStyle: 'medium',
    timeStyle: 'short',
  })
  return (
    <Card title={`Read · week of ${dayLabel(r.weekOf)}`}>
      <p style={{ margin: '0 0 6px' }}>{r.summary}</p>
      {r.regions.length > 0 && (
        <ul
          aria-label="Regions"
          style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 4 }}
        >
          {r.regions.map((g) => {
            const [word, t] = TREND[g.trend]
            return (
              <li key={g.region} data-tone={t}>
                <Chip tone={t}>{`${g.region} ${word}`}</Chip>
                {g.note !== '' && <span style={{ ...muted, marginLeft: 6 }}>{g.note}</span>}
              </li>
            )
          })}
        </ul>
      )}
      {r.withWeight !== null && (
        <p style={{ margin: '6px 0 0' }}>
          <span style={{ fontWeight: 600 }}>With the weight: </span>
          {r.withWeight}
        </p>
      )}
      {r.next.length > 0 && (
        <>
          <p style={{ ...muted, fontWeight: 700, margin: '8px 2px 2px' }}>Next</p>
          <ol aria-label="Next" style={{ margin: 0, paddingLeft: 18 }}>
            {r.next.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ol>
        </>
      )}
      <p style={muted}>{`Confidence ${r.confidence} · read ${at} · ${r.model}`}</p>
    </Card>
  )
}

const pair: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  gap: 6,
  // Two tiles at most 200 px wide each, so the wide hub page doesn't blow them up.
  maxWidth: 406,
  marginTop: 8,
}

/**
 * The compared check-ins' photos side by side: an earlier one on the left, the newest on the
 * right. Buttons pick which earlier one and which pose (the photo's place in its check-in).
 */
function ComparePhotos({ sets, unit }: { sets: readonly Checkin[]; unit: ProgressT['unit'] }) {
  const [other, setOther] = useState(sets.length > 2 ? 1 : sets.length - 1)
  const [pose, setPose] = useState(0)
  const now = sets[0]
  // Clamped, as the set can shrink under a kept choice before the first read.
  const at = Math.max(1, Math.min(other, sets.length - 1))
  const then = sets[at]
  if (now === undefined || then === undefined || sets.length < 2) return null
  const first = sets.at(-1)
  const nameOf = (c: Checkin) =>
    c === first && sets.length > 2
      ? 'The first'
      : `${count(Math.round(daysBetween(c.date.slice(0, 10), now.date.slice(0, 10)) / 7), 'week')} before`
  const poses = Math.min(3, now.photos.length, then.photos.length)
  const side = (c: Checkin, name: string) => {
    const ph = c.photos[Math.min(pose, c.photos.length - 1)]
    return (
      <figure style={{ margin: 0, minWidth: 0 }}>
        {ph !== undefined && (
          <Thumb photo={ph} size="tall" title={`${name} · ${dayLabel(c.date.slice(0, 10))}`} />
        )}
        <figcaption style={{ ...muted, margin: '2px 2px 0' }}>
          {`${name} · ${dayLabel(c.date.slice(0, 10))}${c.weighIn === null ? '' : ` · ${c.weighIn.weight.toFixed(1)} ${unit}`}`}
        </figcaption>
      </figure>
    )
  }
  return (
    <div style={{ marginTop: 8 }}>
      <div role="group" aria-label="Compare photos" style={pair}>
        {side(then, nameOf(then))}
        {side(now, 'Now')}
      </div>
      <div style={{ ...row, marginTop: 4 }}>
        {sets.length > 2 &&
          sets.slice(1).map((c, i) => (
            <Button
              key={c.index}
              aria-pressed={i + 1 === at}
              onClick={() => {
                setOther(i + 1)
              }}
            >
              {nameOf(c)}
            </Button>
          ))}
        {poses > 1 &&
          Array.from({ length: poses }, (_, i) => (
            <Button
              key={`pose${String(i)}`}
              aria-pressed={i === pose}
              onClick={() => {
                setPose(i)
              }}
            >
              {`Pose ${String(i + 1)}`}
            </Button>
          ))}
      </div>
    </div>
  )
}
