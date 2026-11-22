// The timer card (one task on a timer, or the task that is up next with Start timer), and, on
// the portal's page, today's trail with today's areas. One thing at a time, the main move always
// in the same place, and nothing that reads as a telling-off: overtime is amber, never red, and a block that
// ended early is a ring on the trail, never a failure.
import { Button, Num, ProgressBar } from '@silas/ui'
import { useState, type CSSProperties, type ReactNode } from 'react'
import {
  closeDay,
  extend,
  MAX_LANES,
  setLanes,
  skip,
  start,
  stop,
  type Board,
  type Session,
  type Task,
} from '../contract.ts'
import { useChange, useChime, useClock } from './hooks.ts'
import { AREA_HEX, areaColor, areaName } from './palette.ts'
import {
  alertLine,
  bar,
  buttons,
  cap,
  chip,
  ellipsis,
  heading,
  muted,
  number,
  plainList,
  quiet,
  secondary,
  square,
  stack,
  warnText,
} from './styles.ts'
import {
  blockMinutes,
  blocksWord,
  blockTime,
  clockFace,
  durationWords,
  OUTCOME_WORD,
  picksOf,
  timeOfDay,
  workBlocks,
} from './time.ts'

/** "1 h 40 min" with its numbers in the number face. */
function Dur({ minutes }: { minutes: number }) {
  const words = durationWords(minutes).split(' ')
  return (
    <>
      {words.map((w, i) => (
        <span key={i}>
          {i > 0 && ' '}
          {/^\d+$/.test(w) ? <Num>{w}</Num> : w}
        </span>
      ))}
    </>
  )
}

const RING = 120
const RING_STROKE = 8
const RING_R = (RING - RING_STROKE) / 2
const RING_C = 2 * Math.PI * RING_R

/** The page's ring: Dial's arc, drawn bigger, in the fill colour (amber once over). Never Dial. */
function Ring({ fraction, over }: { fraction: number; over: boolean }) {
  const f = over ? 1 : fraction
  return (
    <div
      role="meter"
      aria-label="This timer"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(f * 100)}
      data-ring=""
      style={{ flex: 'none', width: RING, height: RING }}
    >
      <svg
        width={RING}
        height={RING}
        viewBox={`0 0 ${String(RING)} ${String(RING)}`}
        aria-hidden
        style={{ display: 'block', transform: 'rotate(-90deg)' }}
      >
        <circle
          cx={RING / 2}
          cy={RING / 2}
          r={RING_R}
          fill="none"
          stroke="var(--wb-track)"
          strokeWidth={RING_STROKE}
        />
        {f > 0 && (
          <circle
            cx={RING / 2}
            cy={RING / 2}
            r={RING_R}
            fill="none"
            stroke={over ? 'var(--wb-tone-warn)' : 'var(--wb-fill)'}
            strokeWidth={RING_STROKE}
            strokeLinecap="round"
            strokeDasharray={`${String(f * RING_C)} ${String(RING_C)}`}
            style={{ transition: 'stroke-dasharray var(--wb-motion-bar) var(--wb-ease-out)' }}
          />
        )}
      </svg>
    </div>
  )
}

/**
 * The countdown in Red Light's number face, the end time beside it, and the block's bar (the ring
 * on the page). Over time it reads "over +03:12" in amber and the bar fills amber.
 */
function TimerFace(props: {
  s: Session
  now: number
  wide: boolean
  ring: boolean
  timeZone: string | undefined
}) {
  const { s, now, wide, ring, timeZone } = props
  // An untimed block counts up from its start: no end, no bar, never over.
  if (s.untimed) {
    const elapsed = Math.max(0, Math.floor((now - Date.parse(s.startedAt)) / 1000))
    return (
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '4px 12px' }}>
        <p
          role="timer"
          data-countup=""
          style={{ ...number, margin: 0, fontSize: wide ? 44 : 34, lineHeight: 1 }}
        >
          {clockFace(elapsed)}
        </p>
        <p style={muted} data-until="">
          since <Num>{timeOfDay(s.startedAt, timeZone)}</Num>
        </p>
      </div>
    )
  }
  const t = blockTime(s, now)
  const over = t.left === 0
  const planned = Math.max(1, Math.round((Date.parse(s.endsAt) - Date.parse(s.startedAt)) / 60_000))
  const used = Math.min(planned, Math.max(0, Math.floor((now - Date.parse(s.startedAt)) / 60_000)))
  const face: CSSProperties = {
    ...number,
    margin: 0,
    fontSize: wide ? 44 : 34,
    lineHeight: 1,
    color: over ? 'var(--wb-tone-warn)' : 'var(--wb-text)',
  }
  const pre: CSSProperties = { ...number, fontSize: 15, marginRight: 8 }
  const clock = (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '4px 12px' }}>
      <p role="timer" data-countdown="" style={face}>
        {over ? (
          <>
            <span style={pre}>over</span>+{clockFace(t.over)}
          </>
        ) : (
          clockFace(t.left)
        )}
      </p>
      <p style={muted} data-until="">
        {over ? 'since' : 'until'} <Num>{timeOfDay(s.endsAt, timeZone)}</Num>
      </p>
    </div>
  )
  if (ring)
    return (
      <div
        style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 18, minWidth: 0 }}
      >
        <Ring fraction={t.fraction} over={over} />
        {clock}
      </div>
    )
  return (
    <>
      {clock}
      <ProgressBar
        value={over ? 100 : t.fraction * 100}
        label="This timer"
        valueText={
          <>
            <Num>{used}</Num> of <Num>{planned}</Num> min
          </>
        }
        tone={over ? 'warn' : 'neutral'}
      />
    </>
  )
}

type View =
  | { kind: 'work'; s: Session; over: boolean }
  | { kind: 'break'; s: Session; over: boolean }
  | { kind: 'closed' }
  | { kind: 'full' }
  | { kind: 'pick'; task: Task }
  | { kind: 'clear' }
  | { kind: 'empty' }

function viewOf(b: Board, now: number, pick: Task | undefined): View {
  const s = b.running
  if (s !== null) {
    const over = !s.untimed && now >= Date.parse(s.endsAt)
    return s.kind === 'break' ? { kind: 'break', s, over } : { kind: 'work', s, over }
  }
  if (b.today.closed) return { kind: 'closed' }
  if (b.today.full) return { kind: 'full' }
  if (pick !== undefined) return { kind: 'pick', task: pick }
  return b.tasks.some((t) => t.status === 'open') ? { kind: 'clear' } : { kind: 'empty' }
}

/**
 * The timer card. While a timer runs: the task, the countdown, and three moves that say what they
 * do (Task done, Stop timer, +5 min). With none running: the task that is up next, with Start
 * timer and Skip, and one line saying what the last press did. Never more than two choices at rest.
 */
export function NowCard(props: {
  b: Board
  wide: boolean
  ring: boolean
  timeZone: string | undefined
}) {
  const { b, wide, ring, timeZone } = props
  const now = useClock()
  // An untimed block never runs out, so it never chimes.
  useChime(b.running?.untimed === true ? null : b.running, now, b.settings.chime)
  const starting = useChange(start)
  const stopping = useChange(stop)
  const extending = useChange(extend)
  const skipping = useChange(skip)
  const closing = useChange(closeDay)
  const [failed, setFailed] = useState<string | null>(null)
  // What the last press did ("Timer stopped."), until the next one.
  const [said, setSaid] = useState<string | null>(null)
  const busy = [starting, stopping, extending, skipping, closing].some((m) => m.isPending)
  const after = (line: string | null) => ({
    onSuccess: () => {
      setFailed(null)
      setSaid(line)
    },
    onError: (err: Error) => {
      setFailed(err.message)
    },
  })
  const pick = picksOf(b)[0]
  const view = viewOf(b, now, pick)
  const blocks = workBlocks(b.today.blocks).length
  const minutesOf = (t: Task) => blockMinutes(t, b.areas, b.settings)

  const title: CSSProperties = {
    margin: 0,
    fontSize: wide ? 19 : 17,
    fontWeight: 600,
    lineHeight: 1.25,
    overflowWrap: 'anywhere',
  }
  const startButton = (t: Task, primary: boolean, words?: string) => (
    <Button
      variant={primary ? 'primary' : 'default'}
      disabled={busy}
      onClick={() => {
        starting.mutate({ id: t.id }, after(null))
      }}
    >
      {words ?? `Start timer · ${String(minutesOf(t))} min`}
    </Button>
  )
  const stopButton = (words: string, line: string) => (
    <Button
      disabled={busy}
      onClick={() => {
        stopping.mutate({ outcome: 'stopped' }, after(line))
      }}
    >
      {words}
    </Button>
  )
  const moreTime = (
    <Button
      style={quiet}
      disabled={busy}
      onClick={() => {
        extending.mutate({ minutes: 5 }, after(null))
      }}
    >
      +5 min
    </Button>
  )

  let color = 'var(--wb-track)'
  let over = false
  let body: ReactNode
  switch (view.kind) {
    case 'work': {
      color = areaColor(b.areas, view.s.areaId)
      over = view.over
      body = (
        <>
          <p style={over ? { ...cap, ...warnText } : cap}>{over ? "Time's up" : 'Timer running'}</p>
          <h2 style={title}>{view.s.title}</h2>
          <p style={muted}>{areaName(b.areas, view.s.areaId)}</p>
          <TimerFace s={view.s} now={now} wide={wide} ring={ring} timeZone={timeZone} />
          <div style={buttons}>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => {
                stopping.mutate({ outcome: 'done' }, after('Done. One less.'))
              }}
            >
              Task done
            </Button>
            {stopButton('Stop timer', 'Timer stopped. The task stays on your list.')}
            {!view.s.untimed && moreTime}
          </div>
        </>
      )
      break
    }
    case 'break': {
      color = 'var(--wb-text-muted)'
      over = view.over
      body = (
        <>
          <p style={over ? { ...cap, ...warnText } : cap}>{over ? "Break's over" : 'Break'}</p>
          <h2 style={title}>{over ? 'Back to it when ready' : 'Rest a moment'}</h2>
          <TimerFace s={view.s} now={now} wide={wide} ring={ring} timeZone={timeZone} />
          <div style={buttons}>
            {stopButton('End break', 'Break ended.')}
            {moreTime}
          </div>
        </>
      )
      break
    }
    case 'closed':
      body = (
        <>
          <p style={cap}>Today</p>
          <h2 style={title}>Done for today.</h2>
          <p style={secondary} data-day-line="">
            <Num>{b.today.done}</Num> done, <Dur minutes={b.today.focusMinutes} /> on the timer.
            Rest counts too.
          </p>
          {pick !== undefined && (
            <div style={buttons}>
              <Button
                style={quiet}
                disabled={busy}
                onClick={() => {
                  starting.mutate({ id: pick.id }, after(null))
                }}
              >
                One more
              </Button>
            </div>
          )}
        </>
      )
      break
    case 'full':
      body = (
        <>
          <p style={cap}>Today</p>
          <h2 style={title}>That&rsquo;s a full day. Close it out?</h2>
          <p style={secondary}>
            {blocksWord(blocks)}, <Dur minutes={b.today.focusMinutes} />.
          </p>
          <div style={buttons}>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => {
                closing.mutate({}, after(null))
              }}
            >
              Close out
            </Button>
            {pick !== undefined && startButton(pick, false, 'One more')}
          </div>
        </>
      )
      break
    case 'pick': {
      const t = view.task
      color = areaColor(b.areas, t.areaId)
      body = (
        <>
          <p style={cap}>Up next</p>
          <h2 style={title}>{t.title}</h2>
          <p style={muted}>{areaName(b.areas, t.areaId)}</p>
          <div style={buttons}>
            {startButton(t, true)}
            <Button
              style={quiet}
              disabled={busy}
              title="Shows another task. This one stays on your list."
              onClick={() => {
                skipping.mutate({ id: t.id }, after(null))
              }}
            >
              Skip
            </Button>
          </div>
        </>
      )
      break
    }
    case 'clear':
      body = (
        <>
          <p style={cap}>Up next</p>
          <h2 style={title}>All clear.</h2>
          <p style={secondary}>Everything&rsquo;s done or resting till later.</p>
        </>
      )
      break
    case 'empty':
      body = (
        <>
          <p style={cap}>Up next</p>
          <h2 style={title}>Nothing here yet.</h2>
          <p style={secondary}>Add your first task above.</p>
        </>
      )
      break
  }
  const running = view.kind === 'work' || view.kind === 'break'

  return (
    <section
      aria-label="Timer"
      data-now={view.kind}
      style={{
        display: 'grid',
        gridTemplateColumns: '3px minmax(0, 1fr)',
        columnGap: 12,
        padding: '14px 14px 14px 12px',
        borderRadius: 8,
        border: `1px solid ${over ? 'color-mix(in srgb, var(--wb-tone-warn) 34%, transparent)' : 'var(--wb-card-border)'}`,
        background: over
          ? 'color-mix(in srgb, var(--wb-tone-warn) 6%, transparent)'
          : 'var(--wb-card-bg)',
        minWidth: 0,
      }}
    >
      <span aria-hidden style={bar(color)} />
      <div style={stack(8)}>
        {body}
        {said !== null && !running && failed === null && (
          <p role="status" data-said="" style={secondary}>
            {said}
          </p>
        )}
        {failed !== null && (
          <p role="alert" style={alertLine}>
            {failed}
          </p>
        )}
      </div>
    </section>
  )
}

/**
 * Today's lanes: the one to three areas the rotation draws from today, and "change" to pick them
 * (at most three; none hands the pick back to the rotation).
 */
function Lanes({ b }: { b: Board }) {
  const [editing, setEditing] = useState<string[] | null>(null)
  const setting = useChange(setLanes)
  if (b.areas.length === 0) return null
  const save = (areas: string[]) => {
    setting.mutate(
      { areas },
      {
        onSuccess: () => {
          setEditing(null)
        },
      },
    )
  }
  if (editing === null) {
    const lanes = b.lanes.flatMap((id) => b.areas.filter((a) => a.id === id))
    return (
      <p
        data-lanes=""
        style={{ ...secondary, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}
      >
        <span>Today:</span>
        {lanes.length === 0 ? (
          <span style={muted}>any area</span>
        ) : (
          lanes.map((a) => (
            <span
              key={a.id}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}
            >
              <span aria-hidden style={square(AREA_HEX[a.color])} />
              <span style={ellipsis}>{a.name}</span>
            </span>
          ))
        )}
        <Button
          style={quiet}
          aria-label="Change today's areas"
          onClick={() => {
            setEditing([...b.lanes])
          }}
        >
          · change
        </Button>
      </p>
    )
  }
  return (
    <div
      role="group"
      aria-label="Today's areas"
      style={stack(8)}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.preventDefault()
        setEditing(null)
      }}
    >
      <p style={muted}>Pick up to {MAX_LANES} areas for today, or let the rotation pick.</p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, minWidth: 0 }}>
        {b.areas.map((a) => {
          const on = editing.includes(a.id)
          return (
            <Button
              key={a.id}
              aria-pressed={on}
              disabled={!on && editing.length >= MAX_LANES}
              style={chip(on)}
              onClick={() => {
                setEditing(on ? editing.filter((id) => id !== a.id) : [...editing, a.id])
              }}
            >
              <span aria-hidden style={square(AREA_HEX[a.color])} />
              <span style={ellipsis}>{a.name}</span>
            </Button>
          )
        })}
      </div>
      <div style={buttons}>
        <Button
          disabled={setting.isPending}
          onClick={() => {
            save(editing)
          }}
        >
          Use these
        </Button>
        <Button
          style={quiet}
          disabled={setting.isPending}
          onClick={() => {
            save([])
          }}
        >
          Let it pick
        </Button>
        <Button
          style={quiet}
          onClick={() => {
            setEditing(null)
          }}
        >
          Cancel
        </Button>
      </div>
      {setting.error !== null && (
        <p role="alert" style={alertLine}>
          {setting.error.message}
        </p>
      )}
    </div>
  )
}

/** A block on the trail: filled when done, a ring otherwise, a grey ring for a break. */
function dot(color: string, filled: boolean): CSSProperties {
  return {
    display: 'block',
    width: 10,
    height: 10,
    boxSizing: 'border-box',
    borderRadius: '50%',
    border: `2px solid ${color}`,
    background: filled ? color : 'transparent',
  }
}

/** Today: the lanes, then one dot per block in its area's colour, with the day's totals. */
export function Today({ b }: { b: Board }) {
  const blocks = b.today.blocks
  const work = workBlocks(blocks).length
  return (
    <section aria-label="Today" style={stack(8)}>
      <h2 style={{ ...heading, justifyContent: 'space-between' }}>
        <span>Today</span>
        {work > 0 && (
          <span style={{ ...number, letterSpacing: 0, textTransform: 'none' }} data-totals="">
            {blocksWord(work)} · {durationWords(b.today.focusMinutes)}
          </span>
        )}
      </h2>
      <Lanes b={b} />
      {blocks.length === 0 ? (
        <p style={muted}>No timers yet today.</p>
      ) : (
        <ul
          aria-label="Today's blocks"
          style={{ ...plainList, display: 'flex', flexWrap: 'wrap', gap: 6 }}
        >
          {blocks.map((block) => {
            const brk = block.kind === 'break'
            const what = brk ? 'Break' : areaName(b.areas, block.areaId)
            const how = OUTCOME_WORD[block.outcome ?? 'running']
            const words = `${what}, ${durationWords(block.minutes)}, ${how}`
            return (
              <li key={block.id} title={words} data-block={block.outcome ?? 'running'}>
                <span
                  role="img"
                  aria-label={words}
                  style={dot(
                    brk ? 'var(--wb-text-muted)' : areaColor(b.areas, block.areaId),
                    !brk && block.outcome === 'done',
                  )}
                />
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
