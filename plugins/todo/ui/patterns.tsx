// Patterns: the finding card (its line, plain and kind, and the button that does what it asks),
// the one finding the body shows (the board's, else the list review's first), and the full page's right
// column: up to three findings, time per area, the best hours, the notes kept about how the owner
// works, and "What am I missing?".
import { useAction, useOwner, useQuery } from '@silas/sdk/react'
import { Button, Num } from '@silas/ui'
import { useState, type ReactElement } from 'react'
import {
  askInsights,
  board,
  DEFAULT_BLOCK_MINUTES,
  forget,
  insights,
  muteFinding,
  notes as notesAction,
  patterns,
  remember,
  review,
  setArea,
  setSettings,
  start,
  update,
  updated,
  type Area,
  type Finding,
  type FindingKind,
  type Insights,
  type Task,
} from '../contract.ts'
import { areaColor, areaName } from './palette.ts'
import {
  choose,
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
/** "Start a 10-minute one" on a quiet area. */
const QUIET_BLOCK = 10
/** The days the patterns panel looks back over. */
const DAYS = 28
/** Under this many blocks, the best hours aren't worth a line. */
const BEST_HOURS_FROM = 5

/**
 * What each finding kind asks the owner to do, as the words of the control that does it; null for
 * a kind that only says something, which keeps only Not useful (#1095). One table, so a new kind
 * has to pick a side, and a finding that asks always carries its button.
 */
export const FINDING_BUTTON: Record<FindingKind, ((f: Finding) => string) | null> = {
  drift: (f) => `Use ${String(f.value ?? DEFAULT_BLOCK_MINUTES)} min`,
  repeats: (f) => `Repeat every ${count(f.value ?? 1, 'day')}`,
  quiet: () => `Start a ${String(QUIET_BLOCK)}-minute one`,
  choppy: (f) => `Use ${String(f.value ?? DEFAULT_BLOCK_MINUTES)} min`,
  loose: () => 'Give it a category',
  bestHours: null,
  comesBack: null,
  waiting: null,
  split: null,
  merge: null,
  mostDropped: null,
  mostDone: null,
}

const findingKey = (f: Finding) =>
  [f.kind, f.areaId ?? '', f.taskId ?? '', String(f.value ?? ''), f.text].join('|')

/** One finding, with the button that does what it asks (Use 30 min…) and Not useful. */
export function FindingCard(props: {
  finding: Finding
  areas: Area[]
  tasks: Task[]
  /** The owner's day (the board's); their time zone's today when not given. */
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
  const [kept, setKept] = useState(false)
  const setBlock = useAction(setArea, REFRESH)
  const change = useAction(update, REFRESH)
  const begin = useAction(start, REFRESH)
  const settings = useAction(setSettings, REFRESH)
  const mute = useAction(muteFinding, REFRESH)
  const calls = [setBlock, change, begin, settings, mute]
  const busy = calls.some((c) => c.isPending)
  const error = calls.find((c) => c.error !== null)?.error ?? null
  if (kept) return null

  const day = props.day ?? todayIn(owner?.timeZone)
  const area = f.areaId === null ? undefined : areas.find((a) => a.id === f.areaId)
  // A quiet area's oldest task the rotation could take now.
  const oldest =
    f.kind === 'quiet' && f.areaId !== null
      ? tasks
          .filter(
            (t) => t.areaId === f.areaId && t.status === 'open' && (t.day === null || t.day <= day),
          )
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0]
      : undefined
  const after = (line: string) => () => {
    setSaid(line)
  }

  // The control that does what the finding asks, worded by the one table; none when the finding
  // only says something, or when what it would act on is gone.
  const words = FINDING_BUTTON[f.kind]?.(f) ?? null
  const controls: ReactElement[] = []
  // The task a finding asks about, named on the card (the "no category" one).
  let named: Task | undefined
  switch (f.kind) {
    case 'drift': {
      const { areaId, value } = f
      if (areaId === null || value === null || words === null) break
      controls.push(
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
          {words}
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
      if (taskId === null || value === null || words === null) break
      controls.push(
        <Button
          key="repeat"
          disabled={busy}
          onClick={() => {
            change.mutate(
              { id: taskId, repeatDays: value },
              { onSuccess: after(`It comes back every ${count(value, 'day')} now.`) },
            )
          }}
        >
          {words}
        </Button>,
      )
      break
    }
    case 'quiet': {
      if (oldest === undefined || words === null) break
      controls.push(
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
          {words}
        </Button>,
      )
      break
    }
    case 'choppy': {
      const minutes = f.value ?? DEFAULT_BLOCK_MINUTES
      if (words === null) break
      controls.push(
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
          {words}
        </Button>,
      )
      break
    }
    case 'loose': {
      // The task with no category, by name, and the categories it could go in.
      const t = f.taskId === null ? undefined : tasks.find((x) => x.id === f.taskId)
      if (t?.status !== 'open' || words === null) break
      const choices = [...areas].filter((a) => a.id !== t.areaId).sort((x, y) => x.sort - y.sort)
      if (choices.length === 0) break
      named = t
      controls.push(
        <select
          key="area"
          aria-label={words}
          value=""
          disabled={busy}
          onChange={(e) => {
            const pick = choices.find((a) => a.id === e.currentTarget.value)
            if (pick === undefined) return
            change.mutate(
              { id: t.id, area: pick.id },
              { onSuccess: after(`"${t.title}" is in ${pick.name} now.`) },
            )
          }}
          style={choose}
        >
          <option value="" disabled>
            {words}…
          </option>
          {choices.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>,
      )
      break
    }
    // The best hours, and what the list review only says: a line to read, with only Not useful.
    case 'bestHours':
    case 'comesBack':
    case 'waiting':
    case 'split':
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
      {named !== undefined && said === null && (
        <p data-finding-task={named.id} style={{ ...row, flexWrap: 'nowrap' }}>
          <Square color={areaColor(areas, named.areaId)} />
          <span style={{ ...cut, ...text, color: 'var(--wb-text)' }}>{named.title}</span>
        </p>
      )}
      {said === null ? (
        <div style={row}>
          {controls}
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
 * The one finding the body shows: the board's, else the list review's first whose kind is not
 * muted; null when nothing stands out.
 */
export function useOneFinding(b: {
  finding: Finding | null
  day: string
  settings: { muted: readonly { kind: string; until: string }[] }
}): Finding | null {
  const q = useQuery(review, {}, { refreshOn: [updated] })
  if (b.finding !== null) return b.finding
  const hidden = new Set(b.settings.muted.filter((m) => m.until >= b.day).map((m) => m.kind))
  return (q.data?.findings ?? []).find((f) => !hidden.has(f.kind)) ?? null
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
