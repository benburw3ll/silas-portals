// Patterns: the one finding card the body shows (its line, plain and kind, and a button or two
// that act on it), what the list review found (under the numbers), and the full page's right
// column: up to three findings, time per area, the best hours, the notes kept about how the owner
// works, and "What am I missing?".
import { useAction, useOwner, useQuery } from '@silas/sdk/react'
import { addDays, Button, Num } from '@silas/ui'
import { useState, type ReactElement } from 'react'
import {
  askInsights,
  board,
  forget,
  insights,
  muteFinding,
  notes as notesAction,
  patterns,
  remember,
  remove,
  review,
  setArea,
  setSettings,
  shrink,
  snooze,
  start,
  update,
  updated,
  type Area,
  type Finding,
  type Insights,
  type Task,
} from '../contract.ts'
import { areaColor, areaName } from './palette.ts'
import {
  count,
  cut,
  failure,
  field,
  heading,
  list,
  messageOf,
  minutesText,
  muted,
  quiet,
  row,
  Square,
  text,
  todayIn,
} from './panel-shared.tsx'

const REFRESH = { invalidates: [board, patterns, review] }
/** How long "Park a week" rests a stuck task. */
const PARK_DAYS = 7
/** "Start a 10-minute one" on a quiet area. */
const QUIET_BLOCK = 10
/** The days the patterns panel looks back over. */
const DAYS = 28
/** Under this many blocks, the best hours aren't worth a line. */
const BEST_HOURS_FROM = 5

const findingKey = (f: Finding) =>
  [f.kind, f.areaId ?? '', f.taskId ?? '', String(f.value ?? ''), f.text].join('|')

/** The one finding in the body, with its buttons (Shrink, Park a week, Use 30 min, Not useful…). */
export function FindingCard(props: {
  finding: Finding
  areas: Area[]
  tasks: Task[]
  /** The owner's day (the board's), for "Park a week"; their time zone's today when not given. */
  day?: string
}): ReactElement {
  // A new finding starts fresh: no confirm step or answer carried over from the last one.
  return <FindingBody key={findingKey(props.finding)} {...props} />
}

function FindingBody(props: {
  finding: Finding
  areas: Area[]
  tasks: Task[]
  day?: string
}): ReactElement | null {
  const { finding: f, areas, tasks } = props
  const owner = useOwner()
  const [said, setSaid] = useState<string | null>(null)
  const [confirmDrop, setConfirmDrop] = useState(false)
  const [kept, setKept] = useState(false)
  const shrinkIt = useAction(shrink, REFRESH)
  const park = useAction(snooze, REFRESH)
  const drop = useAction(remove, REFRESH)
  const setBlock = useAction(setArea, REFRESH)
  const repeat = useAction(update, REFRESH)
  const begin = useAction(start, REFRESH)
  const settings = useAction(setSettings, REFRESH)
  const mute = useAction(muteFinding, REFRESH)
  const calls = [shrinkIt, park, drop, setBlock, repeat, begin, settings, mute]
  const busy = calls.some((c) => c.isPending)
  const error = calls.find((c) => c.error !== null)?.error ?? null
  if (kept) return null

  const day = props.day ?? todayIn(owner?.timeZone)
  const task = f.taskId === null ? undefined : tasks.find((t) => t.id === f.taskId)
  const area = f.areaId === null ? undefined : areas.find((a) => a.id === f.areaId)
  // A quiet area's oldest task the rotation could take now.
  const oldest =
    f.kind === 'quiet' && f.areaId !== null
      ? tasks
          .filter(
            (t) =>
              t.areaId === f.areaId &&
              t.status === 'open' &&
              !t.stuck &&
              (t.notBefore === null || t.notBefore <= day),
          )
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0]
      : undefined
  const after = (line: string) => () => {
    setSaid(line)
  }

  const buttons: ReactElement[] = []
  switch (f.kind) {
    case 'stuck': {
      const id = f.taskId
      if (id === null) break
      if (confirmDrop) {
        buttons.push(
          <span key="ask" style={text}>
            Drop {task === undefined ? 'it' : `"${task.title}"`} for good?
          </span>,
          <Button
            key="drop"
            disabled={busy}
            onClick={() => {
              drop.mutate({ id }, { onSuccess: after('Dropped.') })
            }}
          >
            Drop
          </Button>,
          <Button
            key="keep"
            style={quiet}
            onClick={() => {
              setConfirmDrop(false)
            }}
          >
            Keep it
          </Button>,
        )
        break
      }
      buttons.push(
        <Button
          key="shrink"
          disabled={busy}
          onClick={() => {
            shrinkIt.mutate(
              { id },
              {
                onSuccess: (r) => {
                  setSaid(`Split into ${count(r.steps.length, 'step')}.`)
                },
              },
            )
          }}
        >
          {shrinkIt.isPending ? 'Shrinking…' : 'Shrink'}
        </Button>,
        <Button
          key="park"
          disabled={busy}
          onClick={() => {
            park.mutate(
              { id, until: addDays(day, PARK_DAYS) },
              { onSuccess: after('Parked for a week.') },
            )
          }}
        >
          Park a week
        </Button>,
        <Button
          key="drop"
          disabled={busy}
          onClick={() => {
            setConfirmDrop(true)
          }}
        >
          Drop
        </Button>,
      )
      break
    }
    case 'drift': {
      const { areaId, value } = f
      if (areaId === null || value === null) break
      buttons.push(
        <Button
          key="use"
          disabled={busy}
          onClick={() => {
            setBlock.mutate(
              { area: areaId, minutes: value },
              {
                onSuccess: after(
                  area === undefined
                    ? `Blocks there are ${String(value)} min now.`
                    : `${area.name} blocks are ${String(value)} min now.`,
                ),
              },
            )
          }}
        >
          Use {value} min
        </Button>,
        <Button
          key="keep"
          disabled={busy}
          onClick={() => {
            setKept(true)
          }}
        >
          Keep
        </Button>,
      )
      break
    }
    case 'repeats': {
      const { taskId, value } = f
      if (taskId === null || value === null) break
      buttons.push(
        <Button
          key="repeat"
          disabled={busy}
          onClick={() => {
            repeat.mutate(
              { id: taskId, repeatDays: value },
              { onSuccess: after(`It comes back every ${count(value, 'day')} now.`) },
            )
          }}
        >
          Repeat every {count(value, 'day')}
        </Button>,
      )
      break
    }
    case 'quiet': {
      if (oldest === undefined) break
      buttons.push(
        <Button
          key="start"
          disabled={busy}
          onClick={() => {
            begin.mutate(
              { id: oldest.id, minutes: QUIET_BLOCK },
              { onSuccess: after(`Started ${String(QUIET_BLOCK)} min on "${oldest.title}".`) },
            )
          }}
        >
          Start a {QUIET_BLOCK}-minute one
        </Button>,
      )
      break
    }
    case 'choppy': {
      const minutes = f.value ?? 15
      buttons.push(
        <Button
          key="block"
          disabled={busy}
          onClick={() => {
            settings.mutate(
              { blockMinutes: minutes },
              { onSuccess: after(`Blocks are ${String(minutes)} min now.`) },
            )
          }}
        >
          Use {minutes} min
        </Button>,
      )
      break
    }
    // The best hours, and what the list review found: a line to read, with only Not useful.
    case 'bestHours':
    case 'comesBack':
    case 'backlog':
    case 'split':
    case 'loose':
    case 'merge':
    case 'mostDropped':
    case 'mostDone':
      break
  }

  return (
    <div
      data-finding={f.kind}
      style={{
        display: 'grid',
        gap: 6,
        minWidth: 0,
        padding: '8px 10px',
        borderRadius: 10,
        border: '1px solid var(--wb-card-border)',
        // An area's finding carries its 3 px bar: identity, never alarm.
        ...(f.areaId === null ? {} : { borderLeft: `3px solid ${areaColor(areas, f.areaId)}` }),
      }}
    >
      <p style={{ margin: 0, fontSize: 13, overflowWrap: 'anywhere' }}>{f.text}</p>
      {said === null ? (
        <div style={row}>
          {buttons}
          {!confirmDrop && (
            <Button
              style={quiet}
              disabled={busy}
              onClick={() => {
                mute.mutate(
                  { kind: f.kind },
                  { onSuccess: after('Got it. That kind stays hidden for 30 days.') },
                )
              }}
            >
              Not useful
            </Button>
          )}
        </div>
      ) : (
        <p role="status" style={text}>
          {said}
        </p>
      )}
      {error !== null && (
        <p role="alert" style={failure}>
          {messageOf(error)}
        </p>
      )}
    </div>
  )
}

/**
 * What the list review found, under the numbers: its first findings whose kind is not muted, at
 * most `most` (one or two: the body stays short). Nothing at all when nothing stands out.
 */
export function ListReview(props: {
  areas: Area[]
  tasks: Task[]
  muted: readonly { kind: string; until: string }[]
  day: string
  most: number
}): ReactElement | null {
  const q = useQuery(review, {}, { refreshOn: [updated] })
  const hidden = new Set(props.muted.filter((m) => m.until >= props.day).map((m) => m.kind))
  const shown = (q.data?.findings ?? []).filter((f) => !hidden.has(f.kind)).slice(0, props.most)
  if (shown.length === 0) return null
  return (
    <section aria-label="About your list" data-review="" style={{ display: 'grid', gap: 8 }}>
      {shown.map((f) => (
        <FindingCard
          key={findingKey(f)}
          finding={f}
          areas={props.areas}
          tasks={props.tasks}
          day={props.day}
        />
      ))}
    </section>
  )
}

/** The full page's right column: findings, time per area, best hours, notes and insights. */
export function PatternsPanel({ areas }: { areas: Area[] }): ReactElement {
  const q = useQuery(patterns, { days: DAYS }, { refreshOn: [updated] })
  const b = useQuery(board, {}, { refreshOn: [updated] })
  const p = q.data
  // "Not useful" mutes a kind for 30 days here too, not only on the body's one card.
  const today = b.data?.day ?? ''
  const mutedKinds = new Set(
    (b.data?.settings.muted ?? []).filter((m) => m.until >= today).map((m) => m.kind),
  )
  const shown = (p?.findings ?? []).filter((f) => !mutedKinds.has(f.kind))
  const findings = shown.filter((f) => f.kind !== 'bestHours').slice(0, 3)
  const best = shown.find((f) => f.kind === 'bestHours')
  const byArea = [...(p?.byArea ?? [])]
    .filter((a) => a.minutes > 0)
    .sort((x, y) => y.minutes - x.minutes)
  return (
    <section
      aria-labelledby="todo-patterns-title"
      style={{ display: 'grid', gap: 14, minWidth: 0 }}
    >
      <div style={{ display: 'grid', gap: 6, minWidth: 0 }}>
        <h3 id="todo-patterns-title" style={{ ...heading, margin: 0 }}>
          Patterns
        </h3>
        {p === undefined ? (
          <p style={muted}>{q.error === null ? 'Loading…' : messageOf(q.error)}</p>
        ) : (
          <>
            <p style={muted}>
              Last <Num>{p.days}</Num> days: <Num>{p.totals.blocks}</Num>{' '}
              {p.totals.blocks === 1 ? 'block' : 'blocks'},{' '}
              <Num>{minutesText(p.totals.minutes)}</Num>, <Num>{p.totals.done}</Num> done.
            </p>
            {findings.map((f) => (
              <FindingCard
                key={findingKey(f)}
                finding={f}
                areas={areas}
                tasks={b.data?.tasks ?? []}
                {...(b.data === undefined ? {} : { day: b.data.day })}
              />
            ))}
            {byArea.length > 0 && (
              <ul style={{ ...list, gap: 4 }} aria-label="Time per area">
                {byArea.map((a) => (
                  <li key={a.areaId ?? 'none'} style={{ ...row, flexWrap: 'nowrap' }}>
                    <Square color={areaColor(areas, a.areaId)} />
                    <span style={{ ...cut, ...text, flex: 1 }}>{areaName(areas, a.areaId)}</span>
                    <span style={{ ...muted, flex: 'none' }}>
                      <Num>{minutesText(a.minutes)}</Num>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p style={text}>{best?.text ?? bestHoursLine(p.byHour)}</p>
          </>
        )}
      </div>
      <NotesPart notes={p?.notes ?? []} />
      <InsightsPart />
    </section>
  )
}

/** The two-hour band most blocks start in, as one line. */
function bestHoursLine(byHour: readonly number[]): string {
  const total = byHour.reduce((s, n) => s + n, 0)
  if (total < BEST_HOURS_FROM) return 'Your best hours show after a few more blocks.'
  let from = 0
  let most = -1
  for (let h = 0; h < 24; h++) {
    const n = (byHour[h] ?? 0) + (byHour[(h + 1) % 24] ?? 0)
    if (n > most) {
      most = n
      from = h
    }
  }
  const hour = (h: number) =>
    new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).format(new Date(2000, 0, 1, h % 24))
  return `Most blocks start between ${hour(from)} and ${hour(from + 2)}.`
}

function NotesPart({ notes }: { notes: { id: string; text: string }[] }): ReactElement {
  const [typed, setTyped] = useState('')
  const keep = useAction(remember, { invalidates: [patterns, notesAction] })
  const drop = useAction(forget, { invalidates: [patterns, notesAction] })
  const error = keep.error ?? drop.error
  return (
    <div style={{ display: 'grid', gap: 6, minWidth: 0 }}>
      <h3 style={{ ...heading, margin: 0 }}>Notes</h3>
      {notes.length === 0 ? (
        <p style={muted}>Notes on how you work best, such as "admin goes better before noon".</p>
      ) : (
        <ul style={{ ...list, gap: 2 }}>
          {notes.map((n) => (
            <li key={n.id} style={{ ...row, flexWrap: 'nowrap', alignItems: 'flex-start' }}>
              <span style={{ ...text, flex: 1, overflowWrap: 'anywhere', paddingTop: 3 }}>
                {n.text}
              </span>
              <Button
                style={quiet}
                aria-label={`Delete the note: ${n.text}`}
                disabled={drop.isPending}
                onClick={() => {
                  drop.mutate({ id: n.id })
                }}
              >
                ×
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form
        style={{ ...row, flexWrap: 'nowrap' }}
        onSubmit={(e) => {
          e.preventDefault()
          const note = typed.trim()
          if (note === '') return
          keep.mutate(
            { text: note },
            {
              onSuccess: () => {
                setTyped('')
              },
            },
          )
        }}
      >
        <input
          type="text"
          aria-label="A new note"
          placeholder="Add a note"
          maxLength={300}
          value={typed}
          onChange={(e) => {
            setTyped(e.currentTarget.value)
          }}
          style={{ ...field, flex: 1 }}
        />
        <Button type="submit" disabled={keep.isPending || typed.trim() === ''}>
          Add
        </Button>
      </form>
      {error !== null && (
        <p role="alert" style={failure}>
          {messageOf(error)}
        </p>
      )}
    </div>
  )
}

function InsightsPart(): ReactElement {
  const owner = useOwner()
  const last = useQuery(insights, {})
  const ask = useAction(askInsights, { invalidates: [insights] })
  const shown: Insights | null = ask.data ?? last.data ?? null
  const when =
    shown === null
      ? ''
      : new Date(shown.at).toLocaleDateString(undefined, {
          day: 'numeric',
          month: 'short',
          ...(owner === undefined ? {} : { timeZone: owner.timeZone }),
        })
  const empty =
    shown !== null &&
    shown.missing.length === 0 &&
    shown.timeSavers.length === 0 &&
    shown.tryNext.length === 0
  return (
    <div style={{ display: 'grid', gap: 6, minWidth: 0 }}>
      <h3 style={{ ...heading, margin: 0 }}>What am I missing?</h3>
      <div style={row}>
        <Button
          disabled={ask.isPending}
          onClick={() => {
            ask.mutate({})
          }}
        >
          {ask.isPending ? 'Reading…' : 'Ask'}
        </Button>
        <span style={muted}>Uses Claude, about 1¢ an ask.</span>
      </div>
      {ask.error !== null && (
        <p role="alert" style={failure}>
          {messageOf(ask.error)}
        </p>
      )}
      {shown !== null && (
        <>
          <p style={muted}>From {when}.</p>
          {empty ? (
            <p style={text}>Nothing stands out yet.</p>
          ) : (
            <>
              <Points title="Looks missed" items={shown.missing} />
              <Points title="Time savers" items={shown.timeSavers} />
              <Points title="Try next" items={shown.tryNext} />
            </>
          )}
        </>
      )}
    </div>
  )
}

function Points({
  title,
  items,
}: {
  title: string
  items: readonly string[]
}): ReactElement | null {
  if (items.length === 0) return null
  return (
    <div style={{ minWidth: 0 }}>
      <h4 style={{ ...muted, fontWeight: 600, margin: '0 0 2px' }}>{title}</h4>
      <ul style={{ ...text, margin: 0, paddingLeft: 18, display: 'grid', gap: 2 }}>
        {items.map((item, i) => (
          <li key={i} style={{ overflowWrap: 'anywhere' }}>
            {item}
          </li>
        ))}
      </ul>
    </div>
  )
}
