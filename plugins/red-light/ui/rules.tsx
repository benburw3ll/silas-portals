// The body's bulbs and rules (ADR-0037 decisions 1, 3 and 5; docs/design/v1-screens.md section 8,
// the switchboard): every bulb the lights portal lists, each in one place. Rules are grouped by
// goal (the time is the goal's, written once on its head), each bulb on the rail under it with a
// mark and a word for its state; free colour bulbs are chips by room, and picking one opens the
// box for that bulb; bulbs that can't show red sit behind one quiet line; an old room rule is one
// quiet row. Core's owner actions are called only from click handlers here, never on mount or
// from an effect (condition 3). Every name is rendered as text.
import { CoreError, type CoreClient } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Button, useWidgetPage } from '@silas/ui'
import { Fragment, useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { z } from 'zod'
import { draftRule } from '../contract.ts'
import { duration, elapsedMinutes } from '../line.ts'

/** What the Rules section reads of core's nudge list. */
export interface RuleNudge {
  name: string
  title: string
  goal: string
  lock: boolean
  lockStep: boolean
  time: string | null
  room: string | null
  /** The bulbs whose rule is this goal ([] from an older core). */
  lights: readonly string[]
  /** Each bulb's come-back minutes, or null for never ({} from an older core: then 5). */
  backAfter?: Readonly<Record<string, number | null>>
  nextStart: string | null
}

/** The choices a bulb's "Back after" opens (#674): minutes, or null for never. */
const BACK_CHOICES: readonly [string, number | null][] = [
  ['At once', 0],
  ['5 min', 5],
  ['15 min', 15],
  ['30 min', 30],
  ['Never', null],
]

/** A bulb's come-back time in words: "back after 5 min", "back at once", "stays off". */
export const backWords = (minutes: number | null): string =>
  minutes === null
    ? 'stays off'
    : minutes === 0
      ? 'back at once'
      : `back after ${String(minutes)} min`

/**
 * Whether core's lock could run now, and why not (#673): its action asks first, is set to Never,
 * or the lights portal is off or can't lock. A rule turns a bulb red only when it is ready.
 */
export interface RuleLock {
  ready: boolean
  why: 'ask' | 'never' | 'missing' | null
}

/** The line above the rules when the lock can't run (#673); Ask has an Allow button beside it. */
const LOCK_LINE: Record<'ask' | 'never' | 'missing', string> = {
  ask: 'The lights can’t be held red yet: the lights portal’s lock still asks first.',
  never:
    'The lights portal’s lock is set to Never on its page in the hub, so no rule can hold a light red.',
  missing: 'The lights portal is off or can’t lock a light.',
}

/** The lock line, with Allow for Ask: `nudges.allowLock` from the click only, then a reload. */
function LockLine({ why, changed }: { why: 'ask' | 'never' | 'missing'; changed: () => void }) {
  const { error, run } = useOwnerAction(changed)
  return (
    <p
      role="status"
      data-lock-blocked={why}
      style={{
        ...muted,
        color: 'var(--wb-tone-warn)',
        borderLeft: '2px solid var(--wb-tone-warn)',
        paddingLeft: 8,
        overflowWrap: 'anywhere',
      }}
    >
      {LOCK_LINE[why]}
      {why === 'ask' && (
        <>
          {' '}
          <Button
            style={quiet}
            onClick={() => {
              // Allowing twice writes nothing more: a ready lock answers without a write.
              run('nudges.allowLock', {}, () => undefined)
            }}
          >
            Allow
          </Button>
        </>
      )}
      <Alert error={error} />
    </p>
  )
}

const muted: CSSProperties = { color: 'var(--wb-text-muted)', margin: 0, fontSize: 12 }
const heading: CSSProperties = {
  color: 'var(--wb-text-secondary)',
  fontSize: 12,
  fontWeight: 600,
  margin: '0 0 4px',
}
const line: CSSProperties = { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }
/** A text or time field in the widget's look, as the other widgets set theirs. */
const field: CSSProperties = {
  padding: '5px 8px',
  borderRadius: 8,
  border: '1px solid var(--wb-control-border)',
  background: 'var(--wb-track)',
  color: 'var(--wb-text)',
  font: 'inherit',
  fontSize: 12,
  minWidth: 0,
}
const text: CSSProperties = { color: 'var(--wb-text-secondary)', fontSize: 12 }
const name: CSSProperties = { overflowWrap: 'anywhere', minWidth: 0 }
const list: CSSProperties = { margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 6 }
/** A plain text control (the shared Button, drawn quiet): Change time, Delete, the quiet lines. */
export const quiet: CSSProperties = {
  background: 'transparent',
  borderColor: 'transparent',
  padding: '2px 4px',
  fontSize: 12,
  color: 'var(--wb-text-secondary)',
}
/** A free bulb's chip: outlined, round, with the small bulb mark. */
const chip: CSSProperties = {
  background: 'transparent',
  borderRadius: 999,
  padding: '3px 10px',
  fontSize: 12,
  fontWeight: 500,
  minHeight: 28,
}
/** A bulb's row in the ledger: mark, name, room, state word, Delete; one 32 px line. */
const ledgerRow: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '14px minmax(0, 1fr) auto auto auto',
  alignItems: 'center',
  gap: 8,
  minHeight: 32,
}
/**
 * Delete shows on hover and keyboard focus, and always where there is no hover. A style element
 * because a hover can't be an inline style; it touches only this body's own marked elements.
 */
export const HOVER_CSS =
  '@media (hover: hover) { [data-rl-row] [data-rl-del] { opacity: 0 } ' +
  '[data-rl-row]:hover [data-rl-del], [data-rl-row]:focus-within [data-rl-del] { opacity: 1 } ' +
  // In the gate's 32 px rows a bulb's come-back line shows with Delete only (#674).
  // (over the line's own inline display, hence !important).
  '[data-rl-row]:not(:hover):not(:focus-within) [data-rl-back] { display: none !important } }'
const ellipsis: CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const Light = z.object({
  id: z.string(),
  label: z.string(),
  room: z.string().nullable(),
  kind: z.enum(['color', 'ambiance', 'dimmable']),
  reachable: z.boolean(),
  locked: z.boolean(),
})
type Light = z.infer<typeof Light>
const Lights = z.object({ output: z.object({ choices: z.array(Light) }) })

const Rooms = z.object({
  output: z.object({ choices: z.array(z.object({ id: z.string(), label: z.string() })) }),
})
const Done = z.object({ output: z.unknown() })

/** POST /v1/actions/<name> for another's action Red Light `uses`, as its widget may. */
const callUsed = <S extends z.ZodType>(
  client: CoreClient,
  action: string,
  body: object,
  schema: S,
): Promise<z.output<S>> => client.request('POST', `/v1/actions/${action}`, schema, { body })

const plain = (err: unknown) =>
  err instanceof CoreError ? err.message : 'That didn’t work. Try again in a moment.'

/** A read of another portal on mount and on every `key` change: null while loading, or 'none'. */
function useRead<T>(action: string | null, schema: z.ZodType<{ output: T }>, key: string) {
  const client = useCore()
  const [value, setValue] = useState<T | 'none' | null>(null)
  useEffect(() => {
    if (action === null) return
    let live = true
    callUsed(client, action, {}, schema).then(
      (v) => {
        if (live) setValue(v.output)
      },
      () => {
        // A failed refresh keeps the last good list.
        if (live) setValue((was) => (was === null || was === 'none' ? 'none' : was))
      },
    )
    return () => {
      live = false
    }
  }, [client, action, schema, key])
  return value
}

export type BulbState = 'armed' | 'red' | 'off' | 'unreachable' | 'blocked'
const STATE_WORD: Record<BulbState, string> = {
  armed: 'Armed',
  red: 'Red now',
  off: 'Switched off',
  unreachable: 'Unreachable',
  blocked: 'Won’t turn red',
}

/** A bulb's mark: its shape says its state, beside the word, never colour alone. */
function Mark({ state }: { state: BulbState | 'free' | 'none' }) {
  const look: Record<typeof state, CSSProperties> = {
    armed: { border: '2px solid var(--wb-tone-warn)' },
    red: {
      background: 'var(--wb-tone-bad)',
      boxShadow: '0 0 8px var(--wb-tone-bad)',
      border: '2px solid var(--wb-tone-bad)',
    },
    off: { border: '2px solid var(--wb-text-muted)', opacity: 0.6 },
    unreachable: { border: '2px dashed var(--wb-tone-warn)' },
    blocked: { border: '2px dashed var(--wb-tone-warn)', opacity: 0.8 },
    free: { border: '1px solid var(--wb-control-border)' },
    none: { background: 'var(--wb-track)', border: '2px solid var(--wb-track)' },
  }
  return (
    <span
      aria-hidden
      data-mark={state}
      style={{
        width: 12,
        height: 12,
        borderRadius: 6,
        flex: 'none',
        boxSizing: 'border-box',
        ...look[state],
      }}
    />
  )
}

/** Runs one of core's owner actions on a click, then reads the lists again. */
function useOwnerAction(changed: () => void) {
  const client = useCore()
  const [error, setError] = useState<string | null>(null)
  const run = (action: string, body: object, after: () => void) => {
    setError(null)
    callUsed(client, action, body, Done).then(
      () => {
        after()
        changed()
      },
      (err: unknown) => {
        setError(plain(err))
      },
    )
  }
  return { error, run }
}

const Alert = ({ error }: { error: string | null }) =>
  error === null ? null : (
    <span role="alert" style={muted}>
      {error}
    </span>
  )

interface Row {
  light: string
  label: string
  room: string | null
  state: BulbState
  /** Its come-back minutes, or null for never. */
  back: number | null
}

/**
 * A ruled bulb's second line (#674): its come-back time in words and one quiet "Back after" that
 * opens the choices in place; a click saves through `nudges.setBack` and closes them. In the
 * gate's 32 px rows it shows only on hover and focus, with Delete (BACK_CSS).
 */
function BackLine({ row, ring, changed }: { row: Row; ring: boolean; changed: () => void }) {
  const [open, setOpen] = useState(false)
  const { error, run } = useOwnerAction(changed)
  return (
    <span
      data-back=""
      {...(ring ? { 'data-rl-back': '' } : {})}
      style={{ ...line, gap: 4, paddingLeft: 22 }}
    >
      <span style={muted}>{backWords(row.back)}</span>
      {!open && (
        <Button
          style={quiet}
          aria-expanded={false}
          aria-label={`Back after, for ${row.label}`}
          onClick={() => {
            setOpen(true)
          }}
        >
          Back after
        </Button>
      )}
      {open && (
        <span role="group" aria-label={`Back after, for ${row.label}`} style={{ ...line, gap: 2 }}>
          {BACK_CHOICES.map(([word, minutes]) => (
            <Button
              key={word}
              style={
                minutes === row.back
                  ? { ...quiet, borderColor: 'var(--wb-tone-warn)', color: 'var(--wb-text)' }
                  : quiet
              }
              aria-pressed={minutes === row.back}
              onClick={() => {
                run('nudges.setBack', { light: row.light, minutes }, () => {
                  setOpen(false)
                })
              }}
            >
              {word}
            </Button>
          ))}
        </span>
      )}
      {open && row.state === 'red' && (
        <span style={muted}>Applies from the next time it turns red.</span>
      )}
      <Alert error={error} />
    </span>
  )
}

/** One bulb on its goal's rail: mark, name, room, state word, and Delete asking once more. */
function BulbRow({
  row,
  redFor,
  others,
  ring,
  changed,
}: {
  row: Row
  redFor: string | null
  others: number
  /** In the gate's disc: the come-back line shows on hover and focus only. */
  ring: boolean
  changed: () => void
}) {
  const [asking, setAsking] = useState(false)
  const { error, run } = useOwnerAction(changed)
  const red = row.state === 'red'
  return (
    <li
      data-bulb-rule={row.state}
      data-rl-row=""
      style={{
        display: 'grid',
        gap: 2,
        padding: '0 4px',
        borderRadius: 6,
        background: red ? 'color-mix(in srgb, var(--wb-tone-bad) 14%, transparent)' : undefined,
      }}
    >
      <span style={ledgerRow}>
        <Mark state={row.state} />
        <span
          title={row.label}
          style={{
            ...ellipsis,
            fontSize: 13,
            fontWeight: row.state === 'off' ? 400 : 600,
            color: row.state === 'off' ? 'var(--wb-text-muted)' : undefined,
          }}
        >
          {row.label}
        </span>
        <span style={{ ...text, ...ellipsis, maxWidth: 90 }}>{row.room ?? ''}</span>
        <span
          style={{
            ...text,
            whiteSpace: 'nowrap',
            color:
              row.state === 'unreachable' || row.state === 'blocked'
                ? 'var(--wb-tone-warn)'
                : red
                  ? 'var(--wb-text)'
                  : undefined,
          }}
        >
          {STATE_WORD[row.state]}
          {red && redFor !== null && ` · ${redFor}`}
        </span>
        <span>
          {!asking && (
            <Button
              data-rl-del=""
              style={quiet}
              aria-label={`Delete the rule for ${row.label}`}
              onClick={() => {
                setAsking(true)
              }}
            >
              Delete
            </Button>
          )}
        </span>
      </span>
      {!asking && <BackLine row={row} ring={ring} changed={changed} />}
      {asking && (
        <span style={line}>
          <span style={text}>
            Delete this bulb’s rule?
            {red &&
              others > 0 &&
              ` Its goal’s other ${others === 1 ? 'light goes' : 'lights go'} back for today too.`}
          </span>
          <Button
            onClick={() => {
              run('nudges.clearLight', { light: row.light }, () => {
                setAsking(false)
              })
            }}
          >
            Yes, delete
          </Button>
          <Button
            autoFocus
            onClick={() => {
              setAsking(false)
            }}
          >
            Keep it
          </Button>
        </span>
      )}
      <Alert error={error} />
    </li>
  )
}

/** A goal's head: name, how many bulbs, its time once with today or tomorrow, Change time. */
function GoalHead({
  n,
  bulbs,
  day,
  changed,
}: {
  n: RuleNudge
  bulbs: number
  day: string
  changed: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [time, setTime] = useState(n.time ?? '')
  const { error, run } = useOwnerAction(changed)
  return (
    <div style={{ display: 'grid', gap: 4 }}>
      <span style={{ ...line, flexWrap: 'nowrap', minHeight: 30 }}>
        <Mark state="free" />
        <span title={n.goal} style={{ ...ellipsis, fontWeight: 600, fontSize: 13 }}>
          {n.goal}
        </span>
        <span style={{ ...text, whiteSpace: 'nowrap' }}>
          {bulbs} {bulbs === 1 ? 'bulb' : 'bulbs'}
        </span>
        <span style={{ marginLeft: 'auto', ...line, flexWrap: 'nowrap', whiteSpace: 'nowrap' }}>
          <strong style={{ fontSize: 13 }}>by {n.time ?? '--'}</strong>
          {day !== '' && <span style={text}>{day}</span>}
          {!editing && (
            <Button
              style={quiet}
              onClick={() => {
                setTime(n.time ?? '')
                setEditing(true)
              }}
            >
              Change time
            </Button>
          )}
        </span>
      </span>
      {editing && (
        <span style={line}>
          <input
            type="time"
            aria-label={`New time for ${n.goal}`}
            value={time}
            style={field}
            onChange={(e) => {
              setTime(e.target.value)
            }}
          />
          {bulbs > 1 && <span style={text}>Moves all {bulbs} bulbs of this goal.</span>}
          <Button
            onClick={() => {
              run('nudges.setTime', { nudge: n.name, time }, () => {
                setEditing(false)
              })
            }}
          >
            Save
          </Button>
          <Button
            onClick={() => {
              setEditing(false)
            }}
          >
            Cancel
          </Button>
        </span>
      )}
      <Alert error={error} />
    </div>
  )
}

/** The old room rule: one quiet row with its Delete (`nudges.switchOff`). */
function RoomRuleRow({ n, room, changed }: { n: RuleNudge; room: string; changed: () => void }) {
  const [asking, setAsking] = useState(false)
  const { error, run } = useOwnerAction(changed)
  return (
    <p data-room-rule="" style={{ ...muted, ...line }}>
      <span style={name}>
        Old room rule · {n.goal} by {n.time ?? '--'}, or the {room} turns red
      </span>
      {asking ? (
        <>
          <Button
            onClick={() => {
              run('nudges.switchOff', { nudge: n.name }, () => {
                setAsking(false)
              })
            }}
          >
            Yes, delete
          </Button>
          <Button
            autoFocus
            onClick={() => {
              setAsking(false)
            }}
          >
            Keep it
          </Button>
        </>
      ) : (
        <Button
          style={quiet}
          onClick={() => {
            setAsking(true)
          }}
        >
          Delete
        </Button>
      )}
      <Alert error={error} />
    </p>
  )
}

/**
 * The box for a picked bulb, three states: typing (the line goes to Red Light's own draft, on the
 * click only), understood (the drafted line, Set rule, Change) and setting (Set rule calls core's
 * `nudges.setLight` from the click only; core checks every value again).
 */
function RuleBox({
  bulb,
  goals,
  asks,
  close,
  changed,
}: {
  bulb: Light
  goals: readonly RuleNudge[]
  /** Whether the lock still asks first: then Set rule also allows it (#673), and says so. */
  asks: boolean
  close: () => void
  /** Reads core's list and the bulbs again, after a rule is set. */
  changed: () => void
}) {
  const client = useCore()
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const [understood, setUnderstood] = useState<{
    nudge: string
    time: string
    line: string
  } | null>(null)
  const [setting, setSetting] = useState(false)
  // The goal's other bulbs move with it when the drafted time differs from the goal's own.
  const goal = understood === null ? undefined : goals.find((g) => g.name === understood.nudge)
  const moves =
    goal !== undefined && understood !== null && goal.time !== understood.time
      ? goal.lights.length
      : 0
  const set = () => {
    if (understood === null || setting) return
    setSetting(true)
    setFailed(null)
    const { nudge, time } = understood
    callUsed(client, 'nudges.setLight', { nudge, time, light: bulb.id }, Done).then(
      () => {
        close()
        changed()
      },
      (err: unknown) => {
        setFailed(plain(err))
        setSetting(false)
      },
    )
  }
  const submit = () => {
    if (busy || typed.trim() === '' || goals.length === 0) return
    setBusy(true)
    setFailed(null)
    // Within the draft's limits: at most 20 goals, each name at most 80 characters.
    const input = {
      text: typed,
      light: bulb.id,
      goals: goals.slice(0, 20).map((g) => ({ nudge: g.name, goal: g.goal.slice(0, 80) })),
    }
    client
      .call(draftRule, input)
      .then(
        (out) => {
          if (out.rule === null) setFailed(out.line)
          else setUnderstood({ ...out.rule, line: out.line })
        },
        (err: unknown) => {
          setFailed(plain(err))
        },
      )
      .finally(() => {
        setBusy(false)
      })
  }
  return (
    <div
      data-box=""
      style={{
        display: 'grid',
        gap: 6,
        padding: 8,
        borderRadius: 8,
        border: '1px solid var(--wb-control-border)',
      }}
    >
      <span style={line}>
        <strong style={{ ...name, flex: 1 }}>Rule for {bulb.label}</strong>
        <Button style={quiet} onClick={close}>
          Cancel
        </Button>
      </span>
      {understood === null ? (
        <span style={line}>
          <input
            type="text"
            aria-label={`A rule for ${bulb.label}`}
            placeholder="What must be done, and by when?"
            maxLength={200}
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value)
            }}
            style={{ ...field, flex: 1 }}
          />
          <Button variant="primary" disabled={busy || goals.length === 0} onClick={submit}>
            {busy ? 'Drafting…' : 'Draft'}
          </Button>
        </span>
      ) : (
        <>
          <p data-draft="understood" style={{ margin: 0, fontSize: 13, overflowWrap: 'anywhere' }}>
            {understood.line}
          </p>
          {moves > 0 && (
            <p style={muted}>
              This moves {moves} other {moves === 1 ? 'bulb' : 'bulbs'} to {understood.time} too.
            </p>
          )}
          {asks && (
            <p style={muted} data-allows-lock="">
              Setting it also lets the lights portal lock a light without asking.
            </p>
          )}
          <span style={line}>
            <Button variant="primary" disabled={setting} onClick={set}>
              {setting ? 'Setting…' : 'Set rule'}
            </Button>
            <Button
              style={quiet}
              disabled={setting}
              onClick={() => {
                setUnderstood(null)
                setFailed(null)
              }}
            >
              Change
            </Button>
          </span>
        </>
      )}
      {goals.length === 0 && (
        <p style={muted}>
          No goal ships a lock nudge yet, so there is nothing to make a rule with.
        </p>
      )}
      {failed !== null && (
        <p role="alert" style={muted} data-draft="none">
          {failed}
        </p>
      )}
    </div>
  )
}

const dayOf = (iso: string | null, now: Date, timeZone: string | undefined) => {
  if (iso === null) return ''
  const date = new Intl.DateTimeFormat('en-CA', { timeZone })
  return date.format(new Date(iso)) === date.format(now) ? 'today' : 'tomorrow'
}

const FILTER_FROM = 17

export function Rules({
  nudges,
  lock = null,
  changed,
  refreshKey,
  redSince,
  now,
  timeZone,
  wide,
}: {
  nudges: readonly RuleNudge[] | null
  /** Whether core's lock can run now; null from an older core (then a rule shows as armed). */
  lock?: RuleLock | null
  changed: () => void
  /** Changes when Red Light's score is read again (on `red-light.updated`), to read the bulbs. */
  refreshKey: string
  redSince: string | null
  now: Date
  timeZone: string | undefined
  wide: boolean
}) {
  const [round, setRound] = useState(0)
  // In the gate's disc (the focus view offers the page): rows stay 32 px (section 8).
  const { page, popOut } = useWidgetPage()
  const ring = !page && popOut !== undefined
  const bulbs = useRead('hue.lights', Lights, `${refreshKey}|${String(round)}`)
  const goals = (nudges ?? []).filter((n) => n.lockStep)
  const roomRules = goals.filter((n) => n.lock && n.room !== null)
  const rooms = useRead(roomRules.length > 0 ? 'hue.rooms' : null, Rooms, '')
  const [picked, setPicked] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const [quietOpen, setQuietOpen] = useState(false)
  const reload = () => {
    setRound((r) => r + 1)
    changed()
  }
  const lights = bulbs === null || bulbs === 'none' ? [] : bulbs.choices
  const byId = new Map(lights.map((l) => [l.id, l]))
  const ruleOf = new Map<string, RuleNudge>()
  for (const n of goals) for (const id of n.lights) ruleOf.set(id, n)

  const redMinutes = redSince === null ? null : duration(elapsedMinutes(redSince, now))
  // A lock runs only when core says it can (#673): otherwise no rule is armed.
  const blocked = lock !== null && !lock.ready
  const groups = goals
    .filter((n) => n.lights.length > 0)
    .map((n) => {
      const rows: Row[] = n.lights.map((id) => {
        const l = byId.get(id)
        const state: BulbState = !n.lock
          ? 'off'
          : l?.locked === true
            ? 'red'
            : l !== undefined && !l.reachable
              ? 'unreachable'
              : blocked
                ? 'blocked'
                : 'armed'
        const saved = n.backAfter ?? {}
        const back = Object.hasOwn(saved, id) ? (saved[id] ?? null) : 5
        return { light: id, label: l?.label ?? `Light ${id}`, room: l?.room ?? null, state, back }
      })
      return { n, rows, red: rows.some((r) => r.state === 'red') }
    })
    .sort(
      (a, b) =>
        Number(b.red) - Number(a.red) || (a.n.nextStart ?? '9').localeCompare(b.n.nextStart ?? '9'),
    )
  const ruled = groups.reduce((sum, g) => sum + g.rows.length, 0)

  const colour = lights.filter((l) => l.kind === 'color')
  const dull = lights.filter((l) => l.kind !== 'color')
  const needle = filter.trim().toLowerCase()
  const free = colour.filter(
    (l) =>
      !ruleOf.has(l.id) &&
      (needle === '' || `${l.label} ${l.room ?? ''}`.toLowerCase().includes(needle)),
  )
  const roomsOfFree = [...new Set(free.map((l) => l.room))].sort((a, b) =>
    a === null ? 1 : b === null ? -1 : a.localeCompare(b),
  )
  const pickedBulb = picked === null ? undefined : free.find((l) => l.id === picked)

  const rulesPart = (
    <section aria-label="Rules" data-rules="" style={{ display: 'grid', gap: 8, minWidth: 0 }}>
      <h3 style={heading}>
        Rules <span style={muted}>{ruled}</span>
      </h3>
      {lock !== null && lock.why !== null && (ruled > 0 || roomRules.length > 0) && (
        <LockLine why={lock.why} changed={reload} />
      )}
      {groups.length === 0 && (
        <p style={muted}>No bulb has a rule yet: pick a free bulb to make one.</p>
      )}
      {groups.map((g) => (
        <div key={g.n.name} data-goal-rules="" style={{ display: 'grid', gap: 4 }}>
          <GoalHead
            n={g.n}
            bulbs={g.rows.length}
            day={dayOf(g.n.nextStart, now, timeZone)}
            changed={reload}
          />
          <ul
            style={{
              ...list,
              gap: 2,
              borderLeft: '1px solid var(--wb-control-border)',
              paddingLeft: 8,
              marginLeft: 4,
            }}
          >
            {g.rows.map((r) => (
              <BulbRow
                key={r.light}
                row={r}
                redFor={redMinutes}
                others={g.rows.length - 1}
                ring={ring}
                changed={reload}
              />
            ))}
          </ul>
        </div>
      ))}
      {roomRules.map((n) => (
        <RoomRuleRow
          key={n.name}
          n={n}
          room={
            rooms === null || rooms === 'none'
              ? 'room'
              : (rooms.choices.find((r) => r.id === n.room)?.label ?? 'room')
          }
          changed={reload}
        />
      ))}
    </section>
  )

  let freeBody: ReactNode
  if (bulbs === 'none') {
    freeBody = <p style={muted}>The lights app can't list its bulbs yet.</p>
  } else if (bulbs === null) {
    freeBody = null
  } else if (lights.length === 0) {
    freeBody = <p style={muted}>No bulbs yet.</p>
  } else {
    freeBody = (
      <>
        {lights.length >= FILTER_FROM && (
          <input
            type="search"
            aria-label="Find a bulb or room"
            placeholder="Find a bulb or room"
            value={filter}
            style={field}
            onChange={(e) => {
              setFilter(e.target.value)
            }}
          />
        )}
        {free.length === 0 && <p style={muted}>Every colour bulb has a rule.</p>}
        <div
          style={{
            display: 'grid',
            gap: 8,
            gridTemplateColumns: wide ? 'repeat(auto-fill, minmax(196px, 1fr))' : '1fr',
          }}
        >
          {roomsOfFree.map((room) => (
            <div key={room ?? ''} data-room={room ?? ''} style={{ display: 'grid', gap: 4 }}>
              <span style={text}>{room ?? 'No room'}</span>
              <span style={line}>
                {free
                  .filter((l) => l.room === room)
                  .map((l) => (
                    <Button
                      key={l.id}
                      aria-pressed={picked === l.id}
                      style={
                        picked === l.id ? { ...chip, borderColor: 'var(--wb-tone-warn)' } : chip
                      }
                      onClick={() => {
                        setPicked(picked === l.id ? null : l.id)
                      }}
                    >
                      <Mark state="free" />
                      {l.label}
                    </Button>
                  ))}
              </span>
              {pickedBulb?.room === room && (
                <RuleBox
                  bulb={pickedBulb}
                  goals={goals}
                  asks={lock?.why === 'ask'}
                  close={() => {
                    setPicked(null)
                  }}
                  changed={reload}
                />
              )}
            </div>
          ))}
        </div>
        {dull.length > 0 && (
          <div style={{ display: 'grid', gap: 4 }}>
            <span>
              <Button
                aria-expanded={quietOpen}
                style={quiet}
                onClick={() => {
                  setQuietOpen(!quietOpen)
                }}
              >
                {dull.length} {dull.length === 1 ? 'bulb' : 'bulbs'} can't show red
              </Button>
            </span>
            {quietOpen && (
              <ul style={list}>
                {dull.map((l) => (
                  <li key={l.id} data-quiet="" style={{ ...line, ...muted }}>
                    <Mark state="none" />
                    <span style={name}>{l.label}</span>
                    {l.room !== null && <span>{l.room}</span>}
                    <span>{l.kind === 'ambiance' ? 'whites only' : 'brightness only'}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </>
    )
  }
  const freePart = (
    <section aria-label="Free bulbs" data-free="" style={{ display: 'grid', gap: 8, minWidth: 0 }}>
      <h3 style={heading}>
        Free bulbs{' '}
        <span style={muted}>{bulbs === null || bulbs === 'none' ? '' : free.length}</span>
      </h3>
      {freeBody}
    </section>
  )
  return wide ? (
    <div
      style={{ display: 'grid', gridTemplateColumns: '46fr 54fr', gap: 24, alignItems: 'start' }}
    >
      <style>{HOVER_CSS}</style>
      {rulesPart}
      {freePart}
    </div>
  ) : (
    <Fragment>
      <style>{HOVER_CSS}</style>
      {rulesPart}
      {freePart}
    </Fragment>
  )
}
