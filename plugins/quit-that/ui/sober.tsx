// Quit That's sober counter in the body (quit-that.soberBoard). Above the habits, a card a
// counter: its clock ticking by the second, the sober date, a bar to the next milestone, the
// longest and average streak and the resets, and Reset, which asks once more and may name when.
// The day after a reset the card asks "Still not sober?" with its two answers, and a reset not yet
// answered can be taken back. With no counter the card is the way to start one: a date, one press.
// "Graphs and history" opens the rest (SoberDetails): the patterns in sentences, the numbers,
// every streak as a bar, twelve weeks of days, when resets fall, the milestones, the history and
// the counter's own settings. In the pane it opens under the card; in the grown console it stands
// in the right column (index.tsx). Days come from the server's `today`; the clock is the window's.
import { useAction, useOwner, useQuery } from '@silas/sdk/react'
import { addDays, Button, Chip, ProgressBar, useNow, weekStart } from '@silas/ui'
import { useState, type CSSProperties, type ReactNode } from 'react'
import type { z } from 'zod'
import {
  answerSober,
  archiveSober,
  MAX_SOBER_COUNTERS,
  renameSober,
  resetSober,
  setSoberDate,
  SOBER_DEFAULT_NAME,
  soberBoard,
  startSober,
  undoSoberReset,
  updated,
} from '../contract.ts'
import {
  clockParts,
  DAY_PARTS,
  dayCount,
  dayWords,
  milestoneAt,
  milestoneLabel,
  milestonesReached,
  minutesBetween,
  momentWords,
  nextMilestone,
  pad2,
  resetsByDayPart,
  soberDays,
  spanShort,
  spanWords,
  STILL_NO,
  STILL_QUESTION,
  STILL_YES,
  WEEKDAYS,
  type SoberDayKind,
} from '../sober.ts'

export type SoberBoardData = z.output<(typeof soberBoard)['output']>
export type CounterData = SoberBoardData['counters'][number]
type StreakData = CounterData['streaks'][number]

/**
 * The counters, read again on every change, at the owner's midnight (the question's day) and each
 * minute, so the words and numbers beside the ticking clock keep up with it.
 */
export function useSoberBoard() {
  return useQuery(
    soberBoard,
    {},
    { refreshOn: [updated], refreshOnDayTurn: true, refetchIntervalMs: 60_000 },
  )
}

/** The owner's time zone for a time of day; the window's until the profile is read. */
export function useTimeZone(): string {
  return useOwner()?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
}

// ── Styles ──────────────────────────────────────────────────────────────────────────────────

const numberFace: CSSProperties = {
  fontFamily: 'var(--wb-font-number)',
  fontVariantNumeric: 'tabular-nums',
}
const muted: CSSProperties = { color: 'var(--wb-text-muted)', fontSize: 11, margin: 0 }
const secondary: CSSProperties = { color: 'var(--wb-text-secondary)', fontSize: 12, margin: 0 }
const cap: CSSProperties = {
  margin: 0,
  fontSize: 10.5,
  fontWeight: 600,
  letterSpacing: '0.09em',
  textTransform: 'uppercase',
  color: 'var(--wb-text-muted)',
}
const row: CSSProperties = { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }
const panel: CSSProperties = {
  minWidth: 0,
  background: 'var(--wb-card-bg)',
  border: '1px solid var(--wb-card-border)',
  borderRadius: 'var(--wb-card-radius)',
  padding: 'var(--wb-card-padding)',
}
const field: CSSProperties = {
  padding: '5px 8px',
  borderRadius: 8,
  border: '1px solid var(--wb-control-border)',
  background: 'var(--wb-track)',
  color: 'var(--wb-text)',
  font: 'inherit',
  fontSize: 12,
  minWidth: 0,
  colorScheme: 'dark',
}
const alert: CSSProperties = { ...muted, color: 'var(--wb-tone-warn-to)' }
const heading: CSSProperties = { margin: 0, fontSize: 12, fontWeight: 600 }
const chart = { width: '100%', role: 'img', style: { display: 'block', height: 'auto' } } as const

// ── Small pieces ────────────────────────────────────────────────────────────────────────────

/**
 * A counter in a few words, for the frame's subtitle: "Sober 12d 4h" while it runs, the question
 * while it asks, and that it was reset on the day of one. A counter with a name of its own leads
 * with it.
 */
export function headerWords(c: Pick<CounterData, 'name' | 'state' | 'minutes'>): string {
  const lead = c.name === SOBER_DEFAULT_NAME ? '' : `${c.name}: `
  if (c.state === 'asking') return `${lead}${STILL_QUESTION}`
  if (c.state === 'waiting') return `${lead}${lead === '' ? 'Reset' : 'reset'} today`
  return `${lead}${lead === '' ? 'Sober' : 'sober'} ${spanWords(c.minutes)}`
}

/** A date-time field's value for a moment, in the window's own time. */
export const localInput = (d: Date): string =>
  `${String(d.getFullYear())}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`

/** The moment a date-time field holds, as UTC ISO; null when it is empty or unreadable. */
export function fromLocalInput(value: string): string | null {
  const d = new Date(value)
  return value === '' || Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/** "Mon, Dec 28" for a moment, on the owner's day it falls on. */
const dateWords = (d: Date, timeZone: string): string =>
  new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
  }).format(d)

/**
 * The clock: the time since `since`, ticking by the second. Days lead once there is one; the
 * units are small and quiet beside the figures.
 */
export function Clock({
  since,
  size = 30,
  line,
}: {
  since: string
  size?: number
  /** The line's height in pixels, where a tile has only so many; else by the size. */
  line?: number
}) {
  const now = useNow(1000)
  const p = clockParts(since, now)
  const unit: CSSProperties = {
    fontSize: Math.round(size * 0.4),
    color: 'var(--wb-text-muted)',
    margin: '0 7px 0 1px',
  }
  const part = (figure: string, letter: string, last = false) => (
    <>
      <span>{figure}</span>
      <span style={last ? { ...unit, marginRight: 0 } : unit}>{letter}</span>
    </>
  )
  return (
    <span
      role="timer"
      data-testid="sober-clock"
      aria-label={`${dayCount(p.days)}, ${String(p.hours)} hours, ${String(p.minutes)} minutes`}
      style={{
        ...numberFace,
        fontSize: size,
        lineHeight: line === undefined ? 1.15 : `${String(line)}px`,
        fontWeight: 500,
        color: 'var(--wb-text)',
        whiteSpace: 'nowrap',
      }}
    >
      {p.days > 0 && part(p.days.toLocaleString('en-US'), 'd')}
      {part(pad2(p.hours), 'h')}
      {part(pad2(p.minutes), 'm')}
      {part(pad2(p.seconds), 's', true)}
    </span>
  )
}

/** One labelled figure in a row of them. */
function Figure({ label, value, sub }: { label: string; value: ReactNode; sub?: string }) {
  return (
    <div style={{ minWidth: 0 }}>
      <p style={cap}>{label}</p>
      <p style={{ ...numberFace, margin: '2px 0 0', fontSize: 15, color: 'var(--wb-text)' }}>
        {value}
      </p>
      {sub !== undefined && <p style={muted}>{sub}</p>}
    </div>
  )
}

/** A date-time field with its label, never later than now. */
function WhenField({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <label style={{ ...row, ...muted, gap: 6 }}>
      {label}
      <input
        type="datetime-local"
        aria-label={label}
        style={field}
        value={value}
        max={localInput(new Date())}
        onChange={(e) => {
          onChange(e.currentTarget.value)
        }}
      />
    </label>
  )
}

// ── Starting a counter ──────────────────────────────────────────────────────────────────────

/**
 * The way to start a counter: the sober date, now until the owner picks another, and one press.
 * `named` asks for a name too (a second counter); the first is called "Sober".
 */
function StartCounter({ named, onDone }: { named: boolean; onDone?: () => void }) {
  const start = useAction(startSober, { invalidates: [soberBoard] })
  const [when, setWhen] = useState<string | null>(null)
  const [name, setName] = useState('')
  const at = when === null ? null : fromLocalInput(when)
  return (
    <div role="group" aria-label="Start a sober counter" data-testid="sober-start" style={panel}>
      <p style={cap}>Sober counter</p>
      <p style={{ ...secondary, margin: '4px 0 8px' }}>
        {named
          ? 'Another counter, with its own sober date and history.'
          : 'Count the time since your sober date. Every streak between resets is kept, with its graphs and patterns.'}
      </p>
      <div style={{ ...row, gap: 8 }}>
        {named && (
          <input
            aria-label="Counter name"
            placeholder="What it counts"
            style={{ ...field, width: 130 }}
            value={name}
            maxLength={40}
            onChange={(e) => {
              setName(e.currentTarget.value)
            }}
          />
        )}
        <WhenField label="Sober since" value={when ?? localInput(new Date())} onChange={setWhen} />
        <Button
          variant="primary"
          // A date cleared or half typed is no date: never "now" by accident.
          disabled={
            start.isPending || (named && name.trim() === '') || (when !== null && at === null)
          }
          onClick={() => {
            start.mutate(
              {
                ...(named ? { name: name.trim() } : {}),
                // Untouched, the date is now: core's own clock says when.
                ...(at === null ? {} : { at }),
              },
              { onSuccess: () => onDone?.() },
            )
          }}
        >
          Start counting
        </Button>
        {onDone !== undefined && (
          <Button
            onClick={() => {
              onDone()
            }}
          >
            Cancel
          </Button>
        )}
      </div>
      {start.error !== null && (
        <p role="alert" style={{ ...alert, marginTop: 6 }}>
          {start.error.message}
        </p>
      )}
    </div>
  )
}

// ── A counter's card ────────────────────────────────────────────────────────────────────────

/** What the card's chip says, or nothing. */
function chipOf(c: CounterData): { tone: 'good' | 'warn' | 'neutral'; text: string } | null {
  if (c.state === 'asking') return { tone: 'warn', text: 'Waiting on you' }
  if (c.state === 'waiting') return { tone: 'neutral', text: 'Asks tomorrow' }
  return c.stats.resets > 0 && c.stats.bestIsCurrent ? { tone: 'good', text: 'Longest yet' } : null
}

function CounterCard({
  c,
  today,
  detailsOpen,
  onDetails,
  children,
}: {
  c: CounterData
  today: string
  detailsOpen: boolean
  onDetails: () => void
  children?: ReactNode
}) {
  const timeZone = useTimeZone()
  const now = useNow()
  const minutes = minutesBetween(c.since, now)
  const next = nextMilestone(minutes)
  const [confirming, setConfirming] = useState(false)
  const [when, setWhen] = useState<string | null>(null)
  const reset = useAction(resetSober, { invalidates: [soberBoard] })
  const answer = useAction(answerSober, { invalidates: [soberBoard] })
  const undo = useAction(undoSoberReset, { invalidates: [soberBoard] })
  const busy = reset.isPending || answer.isPending || undo.isPending
  const error = reset.error ?? answer.error ?? undo.error
  const since = momentWords(c.since, c.sinceDay, today, timeZone)
  const chip = chipOf(c)
  const longest = Math.max(c.stats.bestEndedMinutes ?? 0, minutes)
  const at = when === null ? null : fromLocalInput(when)
  return (
    <div
      role="region"
      aria-label={`${c.name} counter`}
      data-testid="sober-card"
      data-sober-state={c.state}
      style={{ ...panel, marginBottom: 8 }}
    >
      <div style={{ ...row, justifyContent: 'space-between', marginBottom: 4 }}>
        <p style={cap}>{c.name}</p>
        {chip !== null && <Chip tone={chip.tone}>{chip.text}</Chip>}
      </div>

      {c.state === 'asking' && (
        <div
          role="group"
          aria-label={STILL_QUESTION}
          data-testid="sober-question"
          style={{
            margin: '6px 0 10px',
            padding: '8px 10px',
            borderRadius: 10,
            border: '1px solid var(--wb-tone-warn)',
            background: 'var(--wb-control-bg)',
          }}
        >
          <p style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>{STILL_QUESTION}</p>
          <p style={{ ...muted, margin: '2px 0 8px' }}>
            {c.undoable ? `You reset the counter ${since}.` : `You were not sober ${since}.`}
          </p>
          <div style={{ ...row, gap: 8 }}>
            <Button
              disabled={busy}
              onClick={() => {
                answer.mutate({ counter: c.id, sober: false })
              }}
            >
              {STILL_YES}
            </Button>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => {
                answer.mutate({ counter: c.id, sober: true })
              }}
            >
              {STILL_NO}
            </Button>
          </div>
          <p style={{ ...muted, marginTop: 8 }}>
            Yes starts the count again from now and asks again tomorrow. No keeps it counting from{' '}
            {since}.
          </p>
        </div>
      )}

      <Clock since={c.since} />
      <p data-testid="sober-since" style={{ ...secondary, margin: '2px 0 10px' }}>
        {c.state === 'sober'
          ? `Sober since ${since}`
          : c.state === 'waiting'
            ? `${c.undoable ? 'Reset' : 'Not sober'} ${since}. Tomorrow it asks whether you are still not sober.`
            : `Counting from ${since}`}
      </p>

      <ProgressBar
        value={next.fraction * 100}
        label={`Next milestone: ${next.label}`}
        caption={
          <>
            Next: <b>{next.label}</b>
          </>
        }
        valueText={`in ${spanWords(next.minutesLeft)}`}
        tone={c.state === 'sober' ? 'good' : 'info'}
      />

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
          gap: 8,
          margin: '12px 0 10px',
        }}
      >
        <Figure
          label="Longest"
          value={spanShort(longest)}
          {...(c.stats.resets > 0 && longest === minutes ? { sub: 'this one' } : {})}
        />
        <Figure
          label="Average"
          value={c.stats.averageMinutes === null ? '--' : spanShort(c.stats.averageMinutes)}
        />
        <Figure label="Resets" value={c.stats.resets} />
      </div>

      {confirming ? (
        <div role="group" aria-label="Reset the counter" data-testid="sober-reset-confirm">
          <p style={{ ...secondary, margin: '0 0 6px' }}>
            Reset the counter? This streak of <b>{spanWords(minutes)}</b> ends and stays in the
            history. Tomorrow it asks whether you are still not sober.
          </p>
          <WhenField label="When" value={when ?? localInput(new Date())} onChange={setWhen} />
          <div style={{ ...row, gap: 8, marginTop: 8 }}>
            <Button
              variant="primary"
              disabled={busy || (when !== null && at === null)}
              onClick={() => {
                reset.mutate(
                  { counter: c.id, ...(at === null ? {} : { at }) },
                  {
                    onSuccess: () => {
                      setConfirming(false)
                      setWhen(null)
                    },
                  },
                )
              }}
            >
              Yes, reset
            </Button>
            <Button
              onClick={() => {
                setConfirming(false)
                setWhen(null)
                reset.reset()
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div style={{ ...row, gap: 8 }}>
          {c.state === 'sober' && (
            <Button
              onClick={() => {
                setConfirming(true)
              }}
            >
              Reset
            </Button>
          )}
          {c.undoable && (
            <Button
              disabled={busy}
              title="Takes the reset back: the streak it ended runs again"
              onClick={() => {
                undo.mutate({ counter: c.id })
              }}
            >
              Undo the reset
            </Button>
          )}
          <Button aria-expanded={detailsOpen} aria-pressed={detailsOpen} onClick={onDetails}>
            Graphs and history
          </Button>
        </div>
      )}
      {error !== null && (
        <p role="alert" style={{ ...alert, marginTop: 6 }}>
          {error.message}
        </p>
      )}
      {children}
    </div>
  )
}

// ── The panel above the habits ──────────────────────────────────────────────────────────────

/**
 * The counters above the habits. In the pane a card's "Graphs and history" opens its details
 * under it; grown (`page`), it picks the counter, and the details stand in the right column.
 */
export function SoberPanel({
  page,
  picked,
  onPick,
}: {
  page: boolean
  /** The counter whose details the right column shows; null for a habit's graphs. */
  picked: string | null
  onPick: (id: string | null) => void
}) {
  const q = useSoberBoard()
  const [open, setOpen] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const data = q.data
  // Until the first read lands there is nothing to say; the habits' own line says a failure.
  if (data === undefined) return null
  if (data.counters.length === 0) {
    return (
      <div style={{ marginBottom: 8 }}>
        <StartCounter named={false} />
      </div>
    )
  }
  return (
    <div data-testid="sober-panel">
      {data.counters.map((c) => {
        const shown = page ? picked === c.id : open === c.id
        return (
          <CounterCard
            key={c.id}
            c={c}
            today={data.today}
            detailsOpen={shown}
            onDetails={() => {
              if (page) onPick(shown ? null : c.id)
              else setOpen(shown ? null : c.id)
            }}
          >
            {!page && shown && (
              <div style={{ marginTop: 12, borderTop: '1px solid var(--wb-card-border)' }}>
                <SoberDetails c={c} today={data.today} boxed={false} />
              </div>
            )}
          </CounterCard>
        )
      })}
      {adding ? (
        <div style={{ marginBottom: 8 }}>
          <StartCounter
            named
            onDone={() => {
              setAdding(false)
            }}
          />
        </div>
      ) : (
        data.counters.length < MAX_SOBER_COUNTERS && (
          <p style={{ margin: '0 0 8px', textAlign: 'right' }}>
            <button
              type="button"
              style={{
                all: 'unset',
                cursor: 'pointer',
                fontSize: 11,
                color: 'var(--wb-text-muted)',
              }}
              onClick={() => {
                setAdding(true)
              }}
            >
              + Another counter
            </button>
          </p>
        )
      )}
    </div>
  )
}

// ── Graphs, patterns and history ────────────────────────────────────────────────────────────

/** A titled block of the details: a card of its own when `boxed`, else a part of the card. */
function Section({
  title,
  boxed,
  wide = false,
  note,
  children,
}: {
  title: string
  boxed: boolean
  /** Boxed, it takes the whole row instead of one of the two columns. */
  wide?: boolean
  note?: string | undefined
  children: ReactNode
}) {
  return (
    <div
      role="region"
      aria-label={title}
      style={
        boxed
          ? { ...panel, ...(wide ? { gridColumn: '1 / -1' } : {}) }
          : { padding: '10px 0 2px', minWidth: 0 }
      }
    >
      <div style={{ ...row, justifyContent: 'space-between', marginBottom: 6 }}>
        <h3 style={heading}>{title}</h3>
        {note !== undefined && note !== '' && <span style={muted}>{note}</span>}
      </div>
      {children}
    </div>
  )
}

/** The most streaks the bar chart draws, the newest kept. */
const BARS = 24
const W = 300
const H = 92
const BASE = 76

/**
 * Every streak as a bar, oldest first: the running one in blue, a dashed line at the average
 * (the block's note names it).
 */
function StreakBars({ c, minutes, today }: { c: CounterData; minutes: number; today: string }) {
  const bars = c.streaks.slice(-BARS).map((s) => ({
    ...s,
    minutes: s.endedAt === null ? minutes : s.minutes,
  }))
  const top = Math.max(1440, ...bars.map((b) => b.minutes))
  const slot = W / Math.max(bars.length, 1)
  const width = Math.max(2, Math.min(28, slot - 4))
  const y = (m: number) => BASE - (m / top) * (BASE - 12)
  const avg = c.stats.averageMinutes
  const first = bars[0]
  const last = bars.at(-1)
  return (
    <svg
      {...chart}
      viewBox={`0 0 ${String(W)} ${String(H)}`}
      aria-label="Each streak's length"
      style={{ display: 'block', height: 'auto', maxWidth: 440 }}
    >
      {bars.map((b, i) => {
        const open = b.endedAt === null
        const x = i * slot + (slot - width) / 2
        const h = Math.max(2, BASE - y(b.minutes))
        return (
          <g key={b.id}>
            <title>
              {`${dayWords(b.startDay, today)} to ${b.endDay === null ? 'now' : dayWords(b.endDay, today)}: ${spanWords(b.minutes)}`}
            </title>
            <rect
              x={x}
              y={BASE - h}
              width={width}
              height={h}
              rx={2}
              fill={open ? 'var(--wb-tone-info)' : 'var(--wb-text-muted)'}
              opacity={open ? 1 : 0.55}
            />
            {(open || b.minutes === top) && (
              <text
                x={x + width / 2}
                y={BASE - h - 3}
                textAnchor="middle"
                fontSize={8}
                fill="var(--wb-text-secondary)"
                style={numberFace}
              >
                {spanShort(b.minutes)}
              </text>
            )}
          </g>
        )
      })}
      {avg !== null && (
        <line
          data-average=""
          x1={0}
          x2={W}
          y1={y(avg)}
          y2={y(avg)}
          stroke="var(--wb-text-secondary)"
          strokeDasharray="3 3"
          strokeWidth={0.75}
        />
      )}
      <line x1={0} x2={W} y1={BASE + 0.5} y2={BASE + 0.5} stroke="var(--wb-card-border)" />
      {first !== undefined && (
        <text x={0} y={H - 4} fontSize={8} fill="var(--wb-text-muted)">
          {dayWords(first.startDay, today)}
        </text>
      )}
      {last !== undefined && bars.length > 1 && (
        <text x={W} y={H - 4} textAnchor="end" fontSize={8} fill="var(--wb-text-muted)">
          now
        </text>
      )}
    </svg>
  )
}

const WEEKS = 12
const KIND_FILL: Record<SoberDayKind, string> = {
  none: 'var(--wb-track)',
  sober: 'var(--wb-tone-good)',
  reset: 'var(--wb-tone-bad)',
  lapse: 'var(--wb-tone-warn)',
}
const KIND_WORD: Record<SoberDayKind, string> = {
  none: 'not counted',
  sober: 'sober',
  reset: 'reset',
  lapse: 'not sober',
}

/** Twelve weeks of days, a column a week from Monday: sober, a reset, or not sober after one. */
function Calendar({ c, today }: { c: CounterData; today: string }) {
  const from = addDays(weekStart(today), -7 * (WEEKS - 1))
  const to = addDays(from, 7 * WEEKS - 1)
  const days = soberDays(c.streaks, from, to, today, c.state !== 'sober')
  const cell = 14
  const gap = 3
  const left = 26
  const width = left + WEEKS * (cell + gap)
  const height = 7 * (cell + gap) + 12
  return (
    <>
      <svg
        {...chart}
        viewBox={`0 0 ${String(width)} ${String(height)}`}
        aria-label={`The last ${String(WEEKS)} weeks, day by day`}
        style={{ display: 'block', height: 'auto', maxWidth: 360 }}
      >
        {[0, 2, 4, 6].map((d) => (
          <text
            key={d}
            x={0}
            y={d * (cell + gap) + cell - 3}
            fontSize={9}
            fill="var(--wb-text-muted)"
          >
            {WEEKDAYS[d]}
          </text>
        ))}
        {days.map((d, i) => (
          <rect
            key={d.day}
            data-day={d.day}
            data-kind={d.kind}
            x={left + Math.floor(i / 7) * (cell + gap)}
            y={(i % 7) * (cell + gap)}
            width={cell}
            height={cell}
            rx={3}
            fill={KIND_FILL[d.kind]}
            opacity={d.kind === 'sober' ? 0.8 : d.kind === 'none' ? 0.6 : 1}
            stroke={d.day === today ? 'var(--wb-text)' : 'none'}
            strokeWidth={1}
          >
            <title>{`${dayWords(d.day, today)}: ${KIND_WORD[d.kind]}`}</title>
          </rect>
        ))}
        <text x={left} y={height - 2} fontSize={8} fill="var(--wb-text-muted)">
          {dayWords(from, today)}
        </text>
        <text
          x={width - gap}
          y={height - 2}
          textAnchor="end"
          fontSize={8}
          fill="var(--wb-text-muted)"
        >
          today
        </text>
      </svg>
      <p style={{ ...muted, ...row, gap: 10, marginTop: 4 }}>
        {(['sober', 'reset', 'lapse'] as const).map((k) => (
          <span key={k} style={{ ...row, gap: 4 }}>
            <span
              aria-hidden
              style={{ width: 8, height: 8, borderRadius: 2, background: KIND_FILL[k] }}
            />
            {k === 'sober' ? 'Sober' : k === 'reset' ? 'Reset' : 'Not sober'}
          </span>
        ))}
      </p>
    </>
  )
}

/** Counts as bars in a row, each with its label under it and its count over it. */
function CountBars({
  label,
  names,
  counts,
}: {
  label: string
  names: readonly string[]
  counts: readonly number[]
}) {
  const top = Math.max(1, ...counts)
  return (
    <div
      role="img"
      aria-label={`${label}: ${names.map((n, i) => `${n} ${String(counts[i] ?? 0)}`).join(', ')}`}
      style={{
        display: 'grid',
        gridTemplateColumns: `repeat(${String(names.length)}, minmax(0, 1fr))`,
        gap: 4,
        alignItems: 'end',
      }}
    >
      {names.map((name, i) => {
        const n = counts[i] ?? 0
        return (
          <div key={name} style={{ display: 'grid', gap: 2, justifyItems: 'center', minWidth: 0 }}>
            <span style={{ ...numberFace, fontSize: 10, color: 'var(--wb-text-secondary)' }}>
              {n === 0 ? '' : n}
            </span>
            <span
              style={{
                width: '100%',
                maxWidth: 30,
                height: Math.max(2, Math.round((n / top) * 36)),
                borderRadius: 2,
                background: n === top && n > 0 ? 'var(--wb-tone-warn)' : 'var(--wb-text-muted)',
                opacity: n === 0 ? 0.25 : n === top ? 1 : 0.6,
              }}
            />
            <span style={{ ...muted, fontSize: 10 }}>{name}</span>
          </div>
        )
      })}
    </div>
  )
}

/** How many streaks the history lists before "Show all". */
const HISTORY_SHOWN = 6

function History({ c, minutes, today }: { c: CounterData; minutes: number; today: string }) {
  const [all, setAll] = useState(false)
  const newest = [...c.streaks].reverse()
  const shown = all ? newest : newest.slice(0, HISTORY_SHOWN)
  const line = (s: StreakData) =>
    `${dayWords(s.startDay, today)} to ${s.endDay === null ? 'now' : dayWords(s.endDay, today)}`
  return (
    <>
      <ol aria-label="Streaks, newest first" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {shown.map((s) => {
          const open = s.endedAt === null
          return (
            <li
              key={s.id}
              style={{
                ...row,
                justifyContent: 'space-between',
                flexWrap: 'nowrap',
                padding: '3px 0',
                fontSize: 12,
              }}
            >
              <span style={{ color: 'var(--wb-text-secondary)', minWidth: 0 }}>
                {line(s)}
                {open && <span style={muted}> · running</span>}
              </span>
              <span style={{ ...numberFace, color: 'var(--wb-text)', whiteSpace: 'nowrap' }}>
                {spanWords(open ? minutes : s.minutes)}
              </span>
            </li>
          )
        })}
      </ol>
      {newest.length > HISTORY_SHOWN && (
        <Button
          style={{ marginTop: 4 }}
          onClick={() => {
            setAll((a) => !a)
          }}
        >
          {all ? 'Show fewer' : `Show all ${String(newest.length)}`}
        </Button>
      )}
    </>
  )
}

/** The counter's own settings: its sober date, its name, and removing it. */
function CounterSettings({ c }: { c: CounterData }) {
  const move = useAction(setSoberDate, { invalidates: [soberBoard] })
  const rename = useAction(renameSober, { invalidates: [soberBoard] })
  const remove = useAction(archiveSober, { invalidates: [soberBoard] })
  const [when, setWhen] = useState<string | null>(null)
  const [name, setName] = useState<string | null>(null)
  const [removing, setRemoving] = useState(false)
  const at = when === null ? null : fromLocalInput(when)
  const error = move.error ?? rename.error ?? remove.error
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <div style={{ ...row, gap: 8 }}>
        <WhenField
          label="Sober date"
          value={when ?? localInput(new Date(c.since))}
          onChange={setWhen}
        />
        <Button
          disabled={at === null || move.isPending}
          onClick={() => {
            if (at === null) return
            move.mutate(
              { counter: c.id, at },
              {
                onSuccess: () => {
                  setWhen(null)
                },
              },
            )
          }}
        >
          Save the date
        </Button>
      </div>
      <div style={{ ...row, gap: 8 }}>
        <label style={{ ...row, ...muted, gap: 6 }}>
          Name
          <input
            aria-label="Counter name"
            style={{ ...field, width: 130 }}
            value={name ?? c.name}
            maxLength={40}
            placeholder={SOBER_DEFAULT_NAME}
            onChange={(e) => {
              setName(e.currentTarget.value)
            }}
          />
        </label>
        <Button
          disabled={
            name === null || name.trim() === '' || name.trim() === c.name || rename.isPending
          }
          onClick={() => {
            if (name === null) return
            rename.mutate(
              { counter: c.id, name: name.trim() },
              {
                onSuccess: () => {
                  setName(null)
                },
              },
            )
          }}
        >
          Rename
        </Button>
        {removing ? (
          <>
            <span style={muted}>Remove it? Its history stays in the database.</span>
            <Button
              disabled={remove.isPending}
              onClick={() => {
                remove.mutate({ counter: c.id })
              }}
            >
              Yes, remove
            </Button>
            <Button
              onClick={() => {
                setRemoving(false)
              }}
            >
              Keep it
            </Button>
          </>
        ) : (
          <Button
            onClick={() => {
              setRemoving(true)
            }}
          >
            Remove this counter
          </Button>
        )}
      </div>
      {error !== null && (
        <p role="alert" style={alert}>
          {error.message}
        </p>
      )}
    </div>
  )
}

/**
 * Everything behind a counter's card: the patterns in sentences, the numbers, every streak as a
 * bar, twelve weeks of days, when resets fall, the milestones, the history and its settings.
 * `boxed` draws each block as a card of its own (the grown console's right column).
 */
export function SoberDetails({
  c,
  today,
  boxed,
}: {
  c: CounterData
  today: string
  boxed: boolean
}) {
  const timeZone = useTimeZone()
  const now = useNow()
  const minutes = minutesBetween(c.since, now)
  const s = c.stats
  const reached = milestonesReached(minutes)
  const next = nextMilestone(minutes)
  // The next milestone and the two after it, each with the day it comes.
  const coming = [next.days]
  while (coming.length < 3) {
    coming.push(nextMilestone((coming.at(-1) ?? next.days) * 1440).days)
  }
  const longest = Math.max(s.bestEndedMinutes ?? 0, minutes)
  const share = s.trackedDays === 0 ? null : Math.round((s.soberDays / s.trackedDays) * 100)
  return (
    <div
      data-testid="sober-details"
      style={
        boxed
          ? {
              display: 'grid',
              // Two blocks across in the grown console's column, one where it is narrower.
              gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
              gap: 12,
              alignItems: 'start',
              minWidth: 0,
            }
          : { display: 'grid', gap: 0, minWidth: 0 }
      }
    >
      <Section title="Patterns" boxed={boxed} wide>
        {c.patterns.length === 0 ? (
          <p style={muted}>
            No resets yet, so nothing to compare. Patterns show here once a streak has ended: the
            days and hours resets fall on, where streaks usually end, and whether they are growing.
          </p>
        ) : (
          <ul aria-label="Patterns" style={{ margin: 0, paddingLeft: 16, fontSize: 12 }}>
            {c.patterns.map((line) => (
              <li key={line} style={{ margin: '2px 0', color: 'var(--wb-text-secondary)' }}>
                {line}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Numbers" boxed={boxed} wide>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(92px, 1fr))',
            gap: '10px 8px',
          }}
        >
          <Figure label="Longest streak" value={spanShort(longest)} />
          <Figure
            label="Average streak"
            value={s.averageMinutes === null ? '--' : spanShort(s.averageMinutes)}
          />
          <Figure
            label="Median streak"
            value={s.medianMinutes === null ? '--' : spanShort(s.medianMinutes)}
          />
          <Figure label="Resets" value={s.resets} sub={`${String(s.resets30)} in 30 days`} />
          <Figure
            label="Sober days"
            value={share === null ? '--' : `${String(share)}%`}
            sub={`${String(s.soberDays)} of ${String(s.trackedDays)}`}
          />
          <Figure
            label="Time sober"
            value={spanShort(s.totalMinutes - c.minutes + minutes)}
            sub="every streak"
          />
          <Figure
            label="This streak"
            value={`#${String(s.rank)}`}
            sub={`of ${String(s.resets + 1)} by length`}
          />
          <Figure
            label="A lapse lasts"
            value={s.lapseDays === null ? '--' : dayCount(s.lapseDays)}
            sub="on average"
          />
        </div>
      </Section>

      <Section
        title="Streaks"
        boxed={boxed}
        note={[
          c.streaks.length > BARS ? `the last ${String(BARS)}` : null,
          s.averageMinutes === null ? null : `dashed: average ${spanShort(s.averageMinutes)}`,
        ]
          .filter((w) => w !== null)
          .join(' · ')}
      >
        <StreakBars c={c} minutes={minutes} today={today} />
      </Section>

      <Section title={`Last ${String(WEEKS)} weeks`} boxed={boxed}>
        <Calendar c={c} today={today} />
      </Section>

      {s.resets > 0 && (
        <Section title="When resets happen" boxed={boxed}>
          <div style={{ display: 'grid', gap: 12 }}>
            <CountBars label="Resets by weekday" names={WEEKDAYS} counts={c.byWeekday} />
            <CountBars
              label="Resets by time of day"
              names={DAY_PARTS.map((p) => p.label)}
              counts={resetsByDayPart(c.byHour)}
            />
          </div>
        </Section>
      )}

      <Section title="Milestones" boxed={boxed}>
        {reached.length > 0 && (
          <p style={{ ...row, gap: 6, margin: '0 0 8px' }}>
            {reached.slice(-6).map((d) => (
              <span key={d} title={`Reached ${dateWords(milestoneAt(c.since, d), timeZone)}`}>
                <Chip tone="good">{milestoneLabel(d)}</Chip>
              </span>
            ))}
          </p>
        )}
        <ol aria-label="Coming milestones" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {coming.map((d, i) => (
            <li
              key={d}
              style={{
                ...row,
                justifyContent: 'space-between',
                padding: '3px 0',
                fontSize: 12,
                color: i === 0 ? 'var(--wb-text)' : 'var(--wb-text-secondary)',
              }}
            >
              <span>{milestoneLabel(d)}</span>
              <span style={numberFace}>
                {dateWords(milestoneAt(c.since, d), timeZone)}
                {i === 0 && <span style={muted}> · in {spanWords(next.minutesLeft)}</span>}
              </span>
            </li>
          ))}
        </ol>
      </Section>

      <Section title="History" boxed={boxed}>
        <History c={c} minutes={minutes} today={today} />
      </Section>

      <Section title="This counter" boxed={boxed}>
        <CounterSettings c={c} />
      </Section>
    </div>
  )
}

/** The grown console's right column for a picked counter: its name over its details. */
export function SoberBoard({ c, today }: { c: CounterData; today: string }) {
  return (
    <div role="region" aria-label={`${c.name} counter graphs`} data-testid="sober-board">
      <div style={{ ...row, justifyContent: 'space-between', marginBottom: 12 }}>
        <h2 style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>{c.name} counter</h2>
        <span style={muted}>
          {c.state === 'sober' ? 'Sober' : 'Counting'} {spanWords(c.minutes)}
        </span>
      </div>
      <SoberDetails c={c} today={today} boxed />
    </div>
  )
}
