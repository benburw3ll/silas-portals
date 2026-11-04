// Gratitude's widget, laid out as v0.1's: the day, the tracker, three slots with today's prompts
// (a saved one can be rewritten, which saves a correction), the done card, the reflection and
// a day from the past, and the countdown to the next day. In shadow mode nothing can be saved
// and the footer shows the parity check.
import type { CoreError } from '@widgetbutler/sdk/client'
import { useAction, useConnection, useQuery } from '@widgetbutler/sdk/react'
import { Button, Card, StaleBadge, WidgetFrame } from '@widgetbutler/ui'
import { useEffect, useState, type CSSProperties, type SyntheticEvent } from 'react'
import type { z } from 'zod'
import { add, pastDay, reflect, today, updated, type SavedReflection } from '../contract.ts'

type Today = z.output<(typeof today)['output']>
type Saved = z.output<typeof SavedReflection>

const DOT = ' · '
const muted: CSSProperties = { color: 'var(--wb-text-muted)', fontSize: 11 }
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

export default function Widget() {
  const query = useQuery(today, {}, { refreshOn: [updated] })
  const offline = useConnection() === 'offline'
  const data = query.data
  const done = data?.slots.every((s) => s !== null) === true
  return (
    <WidgetFrame
      family="glass"
      title={data === undefined ? 'Gratitude' : done ? 'Done for today 💛' : 'Enter your 3 ✨'}
      width={340}
      subtitle={
        data === undefined
          ? 'Loading…'
          : longDay(data.today) + (data.promptsForToday && !done ? `${DOT}✨ today's prompts` : '')
      }
      actions={
        <StaleBadge
          updatedAt={data === undefined ? null : new Date(data.updatedAt)}
          staleAfterMs={30 * 60_000}
          offline={offline}
        />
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
  const writable = data.mode === 'write'
  const done = data.slots.every((s) => s !== null)
  const t = data.tracker
  return (
    <>
      <p style={{ ...muted, margin: '0 0 8px' }}>
        📝 {t.lists} lists{DOT}
        {t.things} things{DOT}
        {t.full} full
        {t.streak > 0 && `${DOT}🔥 ${String(t.streak)}-day streak`}
      </p>
      {done ? (
        <Card accent="gold">
          {data.slots.map((s, i) => (
            <p key={i} style={{ margin: '3px 0' }}>
              {i + 1}. {s}
            </p>
          ))}
        </Card>
      ) : (
        data.slots.map((s, i) => (
          <Slot key={i} n={i + 1} saved={s} prompt={data.prompts[i] ?? ''} writable={writable} />
        ))
      )}
      <ReflectionArea data={data} writable={writable} />
      <Footer data={data} onNewDay={onNewDay} />
    </>
  )
}

/** One slot: a saved entry (click to rewrite it) or the prompt with a box to answer it. */
function Slot({
  n,
  saved,
  prompt,
  writable,
}: {
  n: number
  saved: string | null
  prompt: string
  writable: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const save = useAction(add, { invalidates: [today] })
  const [error, setError] = useState<string | null>(null)
  if (saved !== null && !editing) {
    return (
      <Card accent="good">
        <button
          type="button"
          disabled={!writable}
          aria-label={`Entry ${String(n)}: ${saved}. Rewrite it`}
          onClick={() => {
            setText(saved)
            setEditing(true)
          }}
          style={{ all: 'unset', cursor: writable ? 'text' : 'default', display: 'block' }}
        >
          {n}. {saved}
        </button>
      </Card>
    )
  }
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
    <Card>
      <form onSubmit={submit} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <span style={muted}>{n}.</span>
        <input
          aria-label={`Entry ${String(n)}`}
          placeholder={prompt}
          value={text}
          disabled={!writable || save.isPending}
          style={input}
          onChange={(e) => {
            setText(e.currentTarget.value)
          }}
        />
        <Button
          type="submit"
          disabled={!writable || save.isPending}
          aria-label={`Save entry ${String(n)}`}
        >
          ✓
        </Button>
      </form>
      {error !== null && (
        <p role="alert" style={{ ...muted, color: 'var(--wb-tone-warn-to)' }}>
          {error}
        </p>
      )}
    </Card>
  )
}

/** v0.1's "Reflect on my journey": shown inside the widget instead of a second window. */
function ReflectionArea({ data, writable }: { data: Today; writable: boolean }) {
  const [open, setOpen] = useState(false)
  const run = useAction(reflect, { invalidates: [today] })
  const done = data.slots.every((s) => s !== null)
  const reflectedToday = data.reflection?.date === data.today
  // As v0.1: once the third entry is in, reflect by itself once a day.
  useEffect(() => {
    if (
      writable &&
      done &&
      !reflectedToday &&
      !run.isPending &&
      run.data === undefined &&
      run.error === null
    ) {
      run.mutate({})
    }
  }, [writable, done, reflectedToday, run])

  const label = run.isPending
    ? '✨ Reflecting on your entries…'
    : run.error !== null
      ? "Couldn't reflect right now, tap to retry"
      : reflectedToday
        ? '✨ Your reflection is ready'
        : '✨ Reflect on my journey'
  const shown = run.data ?? data.reflection
  return (
    <>
      <Button
        disabled={run.isPending || (!writable && data.reflection === null)}
        onClick={() => {
          if (reflectedToday || (!writable && data.reflection !== null)) setOpen((o) => !o)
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
        style={{ width: '100%', marginTop: 10 }}
      >
        {label}
      </Button>
      {open && shown !== null && (
        <ReflectionView
          saved={shown}
          canReflect={writable && !run.isPending}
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

const SECTIONS = [
  ['going_for_you', '💪', 'What you have going for you', 'orange'],
  ['patterns_to_be_proud_of', '🌱', 'Patterns to be proud of', 'green'],
  ['suggestions', '🧭', 'Small next steps', 'blue'],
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
  const at = new Date(saved.savedAt).toLocaleString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
  return (
    <section aria-label="Your reflection" style={{ marginTop: 10 }}>
      <Card
        accent="gold"
        title="Your reflection 💛"
        aside={
          <Button onClick={onClose} aria-label="Close the reflection">
            ✕
          </Button>
        }
      >
        <p style={muted}>
          Saved {at}
          {DOT}from {saved.count} entries
        </p>
        <p style={{ fontWeight: 600, fontSize: 15 }}>{r.headline}</p>
        {r.note !== undefined && <p style={{ ...muted, fontStyle: 'italic' }}>{r.note}</p>}
      </Card>
      {SECTIONS.map(([key, icon, title, accent]) => (
        <Card key={key} title={`${icon} ${title}`} accent={accent}>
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

function Footer({ data, onNewDay }: { data: Today; onNewDay: () => void }) {
  const [past, setPast] = useState<z.output<(typeof pastDay)['output']> | null>(null)
  const pick = useAction(pastDay)
  return (
    <>
      <div
        style={{ display: 'flex', justifyContent: 'space-between', margin: '12px 4px 0', ...muted }}
      >
        <button
          type="button"
          style={{
            all: 'unset',
            cursor: 'pointer',
            color: 'var(--wb-accent-gold, #ffd27a)',
            fontWeight: 600,
          }}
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
                <p key={e.number} style={{ margin: '3px 0' }}>
                  {e.number}. {e.text}
                </p>
              ))}
            </>
          )}
        </Card>
      )}
      {data.mode === 'shadow' && <ShadowLine parity={data.parity} />}
    </>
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
  const two = (n: number) => String(n).padStart(2, '0')
  return (
    <span>⏳ New day in {h >= 1 ? `${String(h)}h ${two(m)}m` : `${String(m)}m ${two(s)}s`}</span>
  )
}

/** Shadow mode: read-only until the cutover, and how the parity check stands. */
function ShadowLine({ parity }: { parity: Today['parity'] }) {
  const state =
    parity === null
      ? 'not checked yet'
      : parity.state === 'match'
        ? 'matches v0.1'
        : parity.state === 'missing'
          ? "v0.1's journal isn't there"
          : parity.days.length === 0
            ? 'differs from v0.1 in layout only'
            : `${String(parity.days.length)} day${parity.days.length === 1 ? '' : 's'} differ from v0.1: ${parity.days.join(', ')}`
  return (
    <p style={{ ...muted, fontSize: 10, margin: '8px 4px 0' }}>
      Shadow mode: read-only until cutover{DOT}
      {state}
    </p>
  )
}
