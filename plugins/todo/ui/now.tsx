// The timer strip, under the add line: while a timer runs, one compact line with the task, the
// countdown and its end, and the moves (Done, Pause or Resume, +5 min, Stop here). Paused, the
// clock stands still in grey. Time's up turns it amber, never red. Once a block ends here it offers the
// next pick with its own Start (#1437), the pause (Break 5 min) and Done for today; a closed or full
// day is one quiet line. Nothing runs and nothing to say: no strip. Also today's trail, one dot
// per block, for the Numbers fold.
import { Button, Num } from '@silas/ui'
import { useState, type CSSProperties, type ReactNode } from 'react'
import {
  closeDay,
  extend,
  pause,
  resume,
  start,
  stop,
  takeBreak,
  type Board,
  type Session,
} from '../contract.ts'
import { useChange, useChime, useClock } from './hooks.ts'
import { areaColor, areaName } from './palette.ts'
import {
  alertLine,
  bar,
  buttons,
  ellipsis,
  heading,
  muted,
  number,
  plainList,
  quiet,
  secondary,
  stack,
} from './styles.ts'
import {
  blocksWord,
  blockTime,
  clockFace,
  durationWords,
  OUTCOME_WORD,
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

/** The words and their moves on one line, the moves on their own where there is no room. */
const wordsAndMoves: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  columnGap: 10,
  rowGap: 6,
  minWidth: 0,
}

const shell = (over: boolean): CSSProperties => ({
  display: 'grid',
  gridTemplateColumns: '3px minmax(0, 1fr)',
  columnGap: 10,
  rowGap: 6,
  alignItems: 'center',
  padding: '8px 10px 8px 8px',
  borderRadius: 8,
  border: `1px solid ${over ? 'color-mix(in srgb, var(--wb-tone-warn) 34%, transparent)' : 'var(--wb-card-border)'}`,
  background: over
    ? 'color-mix(in srgb, var(--wb-tone-warn) 6%, transparent)'
    : 'var(--wb-card-bg)',
  minWidth: 0,
})

/** Where a block's clock stands: now, or where it was paused. */
const clockAt = (s: Session, now: number) => (s.pausedAt === null ? now : Date.parse(s.pausedAt))

/**
 * The countdown (or the count up of an untimed block) and the time it ends or began; paused, the
 * clock stands still and says so.
 */
function Clock({ s, now, timeZone }: { s: Session; now: number; timeZone: string | undefined }) {
  const face: CSSProperties = { ...number, fontSize: 18, lineHeight: '22px' }
  const paused = s.pausedAt !== null
  const at = clockAt(s, now)
  const still = paused ? { color: 'var(--wb-text-muted)' } : undefined
  if (s.untimed) {
    const elapsed = Math.max(0, Math.floor((at - Date.parse(s.startedAt)) / 1000))
    return (
      <span style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}>
        <span role="timer" data-countup="" style={{ ...face, ...still }}>
          {clockFace(elapsed)}
        </span>
        <span style={muted} data-until="">
          {paused ? (
            'paused'
          ) : (
            <>
              since <Num>{timeOfDay(s.startedAt, timeZone)}</Num>
            </>
          )}
        </span>
      </span>
    )
  }
  const t = blockTime(s, at)
  const over = t.left === 0
  return (
    <span style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}>
      <span
        role="timer"
        data-countdown=""
        style={{ ...face, color: over ? 'var(--wb-tone-warn)' : 'var(--wb-text)', ...still }}
      >
        {over ? `+${clockFace(t.over)}` : clockFace(t.left)}
      </span>
      <span style={muted} data-until="">
        {paused ? (
          'paused'
        ) : (
          <>
            {over ? "time's up at" : 'until'} <Num>{timeOfDay(s.endsAt, timeZone)}</Num>
          </>
        )}
      </span>
    </span>
  )
}

/**
 * The strip. Hooks run whether or not it shows, so the chime is right the moment a block ends and
 * the clock ticks only here, never across the whole body.
 */
export function TimerStrip({ b, timeZone }: { b: Board; timeZone: string | undefined }) {
  const now = useClock()
  const s = b.running
  // An untimed block never runs out, and a paused one isn't running: neither chimes.
  useChime(s === null || s.untimed || s.pausedAt !== null ? null : s, now, b.settings.chime)
  const stopping = useChange(stop)
  const extending = useChange(extend)
  const pausing = useChange(pause)
  const resuming = useChange(resume)
  const resting = useChange(takeBreak)
  const closing = useChange(closeDay)
  const starting = useChange(start)
  const calls = [stopping, extending, pausing, resuming, resting, closing, starting]
  // The task To-do picks next, offered once a block ends here; nothing starts without a press.
  const pick = b.tasks.find((t) => t.id === b.next[0])
  const busy = calls.some((c) => c.isPending)
  const failed = calls.find((c) => c.error !== null)?.error ?? null
  // What the last press here did ("Done."), with the pause it offers, until another block starts.
  const [said, setSaid] = useState<string | null>(null)
  const runningId = s?.id ?? null
  const [seen, setSeen] = useState(runningId)
  if (runningId !== seen) {
    // A block started or ended since the last render: a new one clears the line (React's way to
    // reset state from a prop, during render rather than in an effect).
    setSeen(runningId)
    if (runningId !== null) setSaid(null)
  }
  const ended = (line: string) => ({
    onSuccess: () => {
      setSaid(line)
    },
  })

  let over = false
  let color = 'var(--wb-track)'
  let main: ReactNode
  let moves: ReactNode = null
  if (s !== null) {
    over = !s.untimed && clockAt(s, now) >= Date.parse(s.endsAt)
    const brk = s.kind === 'break'
    color = brk ? 'var(--wb-text-muted)' : areaColor(b.areas, s.areaId)
    main = (
      <>
        <span style={{ ...ellipsis, fontSize: 13, fontWeight: 600 }} title={s.title}>
          {brk ? (over ? "Break's over" : 'Break') : s.title}
          {!brk && (
            <span style={{ ...muted, fontWeight: 400 }}> · {areaName(b.areas, s.areaId)}</span>
          )}
        </span>
        <Clock s={s} now={now} timeZone={timeZone} />
      </>
    )
    moves = (
      <>
        {!brk && (
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => {
              stopping.mutate({ outcome: 'done' }, ended('Done. One less.'))
            }}
          >
            Done
          </Button>
        )}
        <Button
          disabled={busy}
          onClick={() => {
            if (s.pausedAt === null) pausing.mutate({})
            else resuming.mutate({})
          }}
        >
          {s.pausedAt === null ? 'Pause' : 'Resume'}
        </Button>
        {!s.untimed && (
          <Button
            style={quiet}
            disabled={busy}
            onClick={() => {
              extending.mutate({ minutes: 5 })
            }}
          >
            +5 min
          </Button>
        )}
        <Button
          disabled={busy}
          onClick={() => {
            stopping.mutate(
              { outcome: 'stopped' },
              ended(brk ? 'Break ended.' : 'Timer stopped. It stays on the list.'),
            )
          }}
        >
          {brk ? 'End break' : 'Stop here'}
        </Button>
      </>
    )
  } else if (b.today.closed) {
    main = (
      <span style={secondary} data-day-line="">
        Done for today. <Num>{b.today.done}</Num> done, <Dur minutes={b.today.focusMinutes} /> on
        the timer. Rest counts too.
      </span>
    )
  } else if (said !== null) {
    main = (
      <span role="status" data-said="" style={secondary}>
        {said}
        {pick !== undefined && (
          <>
            {' '}
            Next: <span title={pick.title}>{pick.title}</span>
          </>
        )}
      </span>
    )
    moves = (
      <>
        {pick !== undefined && (
          <Button
            variant="primary"
            disabled={busy}
            aria-label={`Start ${pick.title}, ${durationWords(pick.blockMinutes)}`}
            onClick={() => {
              starting.mutate({ id: pick.id, minutes: pick.blockMinutes })
            }}
          >
            Start · <Dur minutes={pick.blockMinutes} />
          </Button>
        )}
        <Button
          style={quiet}
          disabled={busy}
          onClick={() => {
            resting.mutate({})
          }}
        >
          Break <Num>{b.settings.breakMinutes}</Num> min
        </Button>
        <Button
          style={quiet}
          disabled={busy}
          onClick={() => {
            closing.mutate({})
          }}
        >
          Done for today
        </Button>
        <Button
          style={quiet}
          aria-label="Close this line"
          onClick={() => {
            setSaid(null)
          }}
        >
          ×
        </Button>
      </>
    )
  } else if (b.today.full) {
    main = (
      <span style={secondary}>
        That&rsquo;s a full day: {blocksWord(workBlocks(b.today.blocks).length)},{' '}
        <Dur minutes={b.today.focusMinutes} />. Close it out?
      </span>
    )
    moves = (
      <Button
        style={quiet}
        disabled={busy}
        onClick={() => {
          closing.mutate({})
        }}
      >
        Close out
      </Button>
    )
  } else {
    return null
  }

  return (
    <section
      aria-label="Timer"
      data-timer={s === null ? 'idle' : s.pausedAt !== null ? 'paused' : over ? 'over' : s.kind}
      style={shell(over)}
    >
      <span aria-hidden style={{ ...bar(color), minHeight: 22 }} />
      <div style={wordsAndMoves}>
        <div style={{ display: 'grid', gap: 2, minWidth: 0, flex: '1 1 220px' }}>{main}</div>
        <div style={{ ...buttons, gap: 4, justifyContent: 'flex-end', marginLeft: 'auto' }}>
          {moves}
        </div>
      </div>
      {failed !== null && (
        <p role="alert" style={{ ...alertLine, gridColumn: '2 / -1' }}>
          {failed.message}
        </p>
      )}
    </section>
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

/** Today's trail: one dot per block in its area's colour, with the day's totals. */
export function Trail({ b }: { b: Board }) {
  const blocks = b.today.blocks
  const work = workBlocks(blocks).length
  return (
    <section aria-label="Today's blocks" style={stack(8)}>
      <h3 style={{ ...heading, justifyContent: 'space-between' }}>
        <span>Today&rsquo;s blocks</span>
        {work > 0 && (
          <span style={{ ...number, letterSpacing: 0, textTransform: 'none' }} data-totals="">
            {blocksWord(work)} · {durationWords(b.today.focusMinutes)}
          </span>
        )}
      </h3>
      {blocks.length === 0 ? (
        <p style={muted}>No timers yet today.</p>
      ) : (
        <ul style={{ ...plainList, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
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
