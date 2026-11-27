// Gratitude's widget (#363, docs/design/v1-screens.md section 2): a still title, the weekday and
// the day's count, the streak as a chip, then the three prompts with their answers under them (a
// saved one can be rewritten, which saves a correction) and the primary Reflect button. The
// tracker's other counts, a day from the past and the countdown fold under "More".
import type { CoreError } from '@silas/sdk/client'
import { useAction, useConnection, useOwner, useQuery } from '@silas/sdk/react'
import {
  Button,
  Card,
  Chip,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  LineText,
  StaleBadge,
  WidgetFrame,
  type CompactLine,
} from '@silas/ui'
import { useEffect, useState, type CSSProperties, type SyntheticEvent } from 'react'
import type { z } from 'zod'
import { add, pastDay, reflect, today, updated, type SavedReflection } from '../contract.ts'

type Today = z.output<(typeof today)['output']>
type Saved = z.output<typeof SavedReflection>

const DOT = ' · '
const muted: CSSProperties = { color: 'var(--wb-text-muted)', fontSize: 11 }
// Long answers wrap inside the 340 px column instead of widening it.
const wrap: CSSProperties = { overflowWrap: 'anywhere', whiteSpace: 'normal' }
/**
 * A button drawn as its text. Unlike `all: unset` it keeps the browser's focus ring, so Tab shows
 * where it is (#834).
 */
const textButton: CSSProperties = {
  display: 'block',
  padding: 0,
  border: 0,
  background: 'none',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
}
const input: CSSProperties = {
  flex: 1,
  minWidth: 0,
  padding: '6px 10px',
  borderRadius: 10,
  border: '1px solid var(--wb-control-border)',
  background: 'var(--wb-track)',
  color: 'var(--wb-text)',
  font: 'inherit',
}

const longDay = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  })

const weekday = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long' })

const filled = (data: Today) => data.slots.filter((s) => s !== null).length
/** No entry yet, today or ever: nothing to reflect on. */
const nothingYet = (data: Today) => data.tracker.things === 0 && filled(data) === 0
/** "1 entry", "5 entries". */
const counted = (n: number, one: string, many: string) => `${String(n)} ${n === 1 ? one : many}`

/** The compact line (#295): entries today and the streak; "--" before the first entry ever. */
function compactLine(data: Today | undefined, failed: boolean, offline: boolean): CompactLine {
  if (offline) {
    return { value: '--', state: COMPACT_STATE_TEXT.offline, tone: COMPACT_STATE_TONE.offline }
  }
  if (data === undefined) {
    return failed
      ? { value: '--', state: COMPACT_STATE_TEXT.failing, tone: COMPACT_STATE_TONE.failing }
      : { value: '--' }
  }
  const n = filled(data)
  if (n === 0 && data.tracker.things === 0) {
    return { value: '--', state: COMPACT_STATE_TEXT.empty, tone: COMPACT_STATE_TONE.empty }
  }
  const streak = data.tracker.streak
  return {
    value: `${String(n)} of 3`,
    state: streak > 0 ? `${String(streak)}-day streak` : "Start today's three",
    tone: streak > 0 ? 'good' : 'info',
  }
}

export default function Widget() {
  const query = useQuery(today, {}, { refreshOn: [updated] })
  const offline = useConnection() === 'offline'
  const data = query.data
  const streak = data?.tracker.streak ?? 0
  return (
    <WidgetFrame
      family="glass"
      title="Gratitude"
      width={340}
      compact={compactLine(data, query.error !== null, offline)}
      subtitle={
        data === undefined ? (
          'Loading…'
        ) : (
          // Its numbers in the number face, as every number in a body (desktop-console.md, 3).
          <LineText text={`${weekday(data.today)}${DOT}${String(filled(data))} of 3 today`} />
        )
      }
      actions={
        <>
          {/* No streak, no chip: "0 days" says nothing (#836). */}
          {streak > 0 && <Chip tone="good">{counted(streak, 'day', 'days')}</Chip>}
          <StaleBadge
            updatedAt={data === undefined ? null : new Date(data.updatedAt)}
            staleAfterMs={30 * 60_000}
            offline={offline}
          />
        </>
      }
    >
      {query.error !== null && <p role="alert">{query.error.message}</p>}
      {data !== undefined && (
        <Body
          data={data}
          onNewDay={() => {
            void query.refetch()
          }}
        />
      )}
    </WidgetFrame>
  )
}

function Body({ data, onNewDay }: { data: Today; onNewDay: () => void }) {
  return (
    <>
      {data.slots.map((s, i) => (
        <Prompt key={i} n={i + 1} saved={s} prompt={data.prompts[i] ?? ''} />
      ))}
      <ReflectionArea data={data} />
      <More data={data} onNewDay={onNewDay} />
    </>
  )
}

/**
 * One prompt block: a thin rule on the left (good once answered, info while open), the prompt
 * in one line, and under it the saved answer (click to rewrite it) or a box to answer it. The
 * block looks the same before and after the day is done.
 */
function Prompt({ n, saved, prompt }: { n: number; saved: string | null; prompt: string }) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const save = useAction(add, { invalidates: [today] })
  const [error, setError] = useState<string | null>(null)
  const submit = (e: SyntheticEvent) => {
    e.preventDefault()
    if (text.trim() === '') return
    save.mutate(
      { text, number: n },
      {
        onSuccess: () => {
          setEditing(false)
          setText('')
          setError(null)
        },
        onError: (err: CoreError) => {
          setError(err.message)
        },
      },
    )
  }
  return (
    <section
      aria-label={`Prompt ${String(n)}`}
      data-answered={saved === null ? undefined : ''}
      style={{
        borderLeft: `2px solid var(--wb-tone-${saved === null ? 'info' : 'good'})`,
        padding: '2px 0 2px 10px',
        margin: '0 0 10px',
        minWidth: 0,
      }}
    >
      <p
        title={prompt}
        style={{
          ...muted,
          fontWeight: 600,
          margin: '0 0 4px',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        <span aria-hidden>✨ </span>
        {prompt === '' ? `Entry ${String(n)}` : prompt}
      </p>
      {saved !== null && !editing ? (
        <button
          type="button"
          // One full stop: an entry that ends in its own punctuation gets none added (#909).
          aria-label={`Entry ${String(n)}: ${saved}${/[.!?…]$/.test(saved) ? '' : '.'} Rewrite it`}
          title="Rewrite this entry"
          onClick={() => {
            setText(saved)
            setEditing(true)
          }}
          style={{ ...textButton, width: '100%', ...wrap }}
        >
          {saved}
        </button>
      ) : (
        <form onSubmit={submit} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input
            aria-label={`Entry ${String(n)}`}
            placeholder="Your answer"
            // A rewrite starts with the cursor in the box, so typing or Escape works at once.
            autoFocus={editing}
            value={text}
            disabled={save.isPending}
            style={input}
            onChange={(e) => {
              setText(e.currentTarget.value)
            }}
            onKeyDown={(e) => {
              // Escape leaves a rewrite without saving; the saved entry stays as it was.
              if (e.key === 'Escape' && editing) setEditing(false)
            }}
          />
          <Button type="submit" disabled={save.isPending} aria-label={`Save entry ${String(n)}`}>
            ✓
          </Button>
        </form>
      )}
      {error !== null && (
        <p role="alert" style={{ ...muted, ...wrap, color: 'var(--wb-tone-warn-to)' }}>
          {error}
        </p>
      )}
    </section>
  )
}

/**
 * "Reflect on my journey", the view's one primary action: a button of its own size, at the left
 * under the prompts (#1303), so it never outweighs them; the reflection opens under it.
 */
function ReflectionArea({ data }: { data: Today }) {
  const [open, setOpen] = useState(false)
  const run = useAction(reflect, { invalidates: [today] })
  const done = data.slots.every((s) => s !== null)
  const reflectedToday = data.reflection?.date === data.today
  // As v0.1: once the third entry is in, reflect by itself once a day.
  useEffect(() => {
    if (done && !reflectedToday && !run.isPending && run.data === undefined && run.error === null) {
      run.mutate({})
    }
  }, [done, reflectedToday, run])

  // Before the first entry ever the server refuses a reflection, so the button says why (#836).
  const empty = nothingYet(data)
  const label = empty
    ? 'Reflect after your first entry'
    : run.isPending
      ? 'Reflecting…'
      : run.error !== null
        ? "Couldn't reflect right now, tap to retry"
        : reflectedToday
          ? 'Your reflection is ready'
          : 'Reflect on my journey'
  const shown = run.data ?? data.reflection
  return (
    <>
      <div style={{ marginTop: 2 }}>
        <Button
          // Nothing to reflect on yet: a plain button, so no gold sits on what can't be pressed.
          {...(empty ? {} : { variant: 'primary' as const })}
          disabled={run.isPending || empty}
          onClick={() => {
            if (reflectedToday) setOpen((o) => !o)
            else
              run.mutate(
                {},
                {
                  onSuccess: () => {
                    setOpen(true)
                  },
                },
              )
          }}
        >
          {label}
        </Button>
      </div>
      {run.error !== null && (
        <p role="alert" style={{ ...muted, ...wrap, color: 'var(--wb-tone-warn-to)' }}>
          {run.error.message}
        </p>
      )}
      {open && shown !== null && (
        <ReflectionView
          saved={shown}
          canReflect={!run.isPending}
          onAgain={() => {
            run.mutate({})
          }}
          onClose={() => {
            setOpen(false)
          }}
        />
      )}
    </>
  )
}

// No colour dots: colour carries state, and these cards are names, not states (#908).
const SECTIONS = [
  ['going_for_you', '💪', 'What you have going for you'],
  ['patterns_to_be_proud_of', '🌱', 'Patterns to be proud of'],
  ['suggestions', '🧭', 'Small next steps'],
] as const

function ReflectionView({
  saved,
  canReflect,
  onAgain,
  onClose,
}: {
  saved: Saved
  canReflect: boolean
  onAgain: () => void
  onClose: () => void
}) {
  const r = saved.reflection
  // On the owner's clock, as the journal's days are the owner's, not this screen's.
  const timeZone = useOwner()?.timeZone
  const at = new Date(saved.savedAt).toLocaleString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(timeZone === undefined ? {} : { timeZone }),
  })
  return (
    <section aria-label="Your reflection" style={{ marginTop: 10 }}>
      <Card
        title="Your reflection 💛"
        aside={
          <Button onClick={onClose} aria-label="Close the reflection">
            ✕
          </Button>
        }
      >
        <p style={muted}>
          <LineText text={`Saved ${at}${DOT}from ${String(saved.count)} entries`} />
        </p>
        <p style={{ fontWeight: 600, fontSize: 15 }}>{r.headline}</p>
        {r.note !== undefined && <p style={{ ...muted, fontStyle: 'italic' }}>{r.note}</p>}
      </Card>
      {SECTIONS.map(([key, icon, title]) => (
        <Card key={key} title={`${icon} ${title}`}>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {r[key].map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </Card>
      ))}
      {canReflect && (
        <Button onClick={onAgain} style={{ marginTop: 6 }}>
          Reflect again
        </Button>
      )}
    </section>
  )
}

/** Folded under "More": the tracker's counts, a day from the past and the countdown. */
function More({ data, onNewDay }: { data: Today; onNewDay: () => void }) {
  const [past, setPast] = useState<z.output<(typeof pastDay)['output']> | null>(null)
  const pick = useAction(pastDay)
  const t = data.tracker
  return (
    <details style={{ marginTop: 10 }}>
      <summary style={{ ...muted, cursor: 'pointer', fontWeight: 700 }}>More</summary>
      <p style={{ ...muted, margin: '6px 4px 0' }}>
        <LineText
          text={`📝 ${counted(t.lists, 'day', 'days')}${DOT}${counted(t.things, 'entry', 'entries')}${DOT}${counted(t.full, 'full day', 'full days')}`}
        />
      </p>
      <div
        style={{
          ...muted,
          display: 'flex',
          flexWrap: 'wrap',
          gap: 6,
          justifyContent: 'space-between',
          margin: '6px 4px 0',
        }}
      >
        <button
          type="button"
          style={{ ...textButton, display: 'inline', color: 'var(--wb-text)', fontWeight: 600 }}
          onClick={() => {
            if (past !== null) setPast(null)
            else pick.mutate({}, { onSuccess: setPast })
          }}
        >
          📖 A day from the past
        </button>
        <Countdown nextDayAt={data.nextDayAt} onNewDay={onNewDay} />
      </div>
      {past !== null && (
        <Card>
          {past.day === null ? (
            <p style={muted}>
              No past days yet. Come back tomorrow and this will start to fill up.
            </p>
          ) : (
            <>
              <p style={muted}>{longDay(past.day.date)}</p>
              {past.day.items.map((e) => (
                <p key={e.number} style={{ margin: '3px 0', ...wrap }}>
                  {e.number}. {e.text}
                </p>
              ))}
            </>
          )}
        </Card>
      )}
    </details>
  )
}

/** "⏳ New day in 3h 05m", then minutes and seconds in the last hour, as v0.1 counts down. */
function Countdown({ nextDayAt, onNewDay }: { nextDayAt: string; onNewDay: () => void }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => {
      setNow(Date.now())
    }, 1000)
    return () => {
      clearInterval(id)
    }
  }, [])
  const left = Math.max(0, Date.parse(nextDayAt) - now)
  useEffect(() => {
    if (left === 0) onNewDay()
  }, [left, onNewDay])
  const h = Math.floor(left / 3_600_000)
  const m = Math.floor((left % 3_600_000) / 60_000)
  const s = Math.floor((left % 60_000) / 1000)
  const time =
    h >= 1
      ? `${String(h)}h ${String(m).padStart(2, '0')}m`
      : `${String(m)}m ${String(s).padStart(2, '0')}s`
  return (
    <span>
      <LineText text={`⏳ New day in ${time}`} />
    </span>
  )
}
