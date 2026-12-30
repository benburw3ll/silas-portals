// The body's bulbs and rules (ADR-0037 decisions 1, 3 and 5; docs/design/v1-screens.md section 8;
// the console's Red Light pane, #701): the alarm's rule as three chips, then the rules as a table,
// one row per bulb's rule (its goal, when, the bulb and room, its state as a chip, and its
// controls), then every colour bulb by room as a small lamp: lit red while red, a violet edge
// with a rule, plain when free, and picking a free one opens the box for it; bulbs that can't show
// red sit behind one quiet line; an old room rule is one quiet row. The pause of every rule
// (ADR-0097) is one switch in the alarm's card; while it is on, an armed rule reads Paused. Core's
// owner actions are called only from click handlers here, never on mount or from an effect
// (condition 3). Every name is rendered as text.
import { CoreError, type CoreClient } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Button, Num, Toggle, useWidgetPage } from '@silas/ui'
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { z } from 'zod'
import { draftRule, RuleGoal } from '../contract.ts'
import { elapsedSeconds, redTime } from '../line.ts'

/** What the Rules section reads of core's nudge list. */
export interface RuleNudge {
  name: string
  /** The portal's name. */
  title: string
  /** The goal: the nudge's own, or an owner goal's title (ADR-0094). */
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
  /** An owner goal's key (#1476): one view per goal of an `ownerGoals` nudge; null for the rest. */
  key: string | null
  /** A goal's view: its rule is set on the item in its own portal, never from the bulb box. */
  ownerGoals: boolean
}

/**
 * Core's view of a run, matched on its nudge and goal key (#1476): a goal's run by its goal's
 * view, a nudge's own run (no key) by the nudge's.
 */
export const viewOf = <N extends RuleNudge>(
  run: { nudge: string; key?: string | undefined },
  nudges: readonly N[] | null,
): N | undefined => nudges?.find((n) => n.name === run.nudge && n.key === (run.key ?? null))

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
/** A rule's table row: goal, when, bulb and room, state, Delete; wide on one line, else two. */
const tableRow = (wide: boolean): CSSProperties => ({
  display: 'grid',
  gridTemplateColumns: wide
    ? 'minmax(0, 1fr) auto minmax(0, 1.3fr) auto auto'
    : 'minmax(0, 1fr) auto auto',
  gridTemplateAreas: wide ? '"goal when bulb chip del"' : '"goal when when" "bulb chip del"',
  alignItems: 'center',
  columnGap: 10,
  rowGap: 2,
  minHeight: 32,
})
/** A plain chip: the alarm's rule, a rule's state word, and a recent run's outcome. */
export const plainChip: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  minHeight: 22,
  padding: '0 8px',
  borderRadius: 5,
  border: '1px solid var(--wb-control-border)',
  fontSize: 12,
  color: 'var(--wb-text-secondary)',
  minWidth: 0,
}
/** The room's name over its lamps, or beside them when wide. */
const cap: CSSProperties = {
  color: 'var(--wb-text-muted)',
  fontSize: 10.5,
  fontWeight: 600,
  letterSpacing: '0.09em',
  textTransform: 'uppercase',
}
// No <style> element: core's content security policy allows only the page's own style blocks by
// their hashes, so one rendered here was refused and never applied (#701). Delete and the
// come-back line always show.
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
/**
 * To-do's Daily items (ADR-0094): the bulb box offers each as a goal, a rule for it being a goal of
 * `nudge` keyed by the item's id. No `nudge` (an older To-do) offers none.
 */
const DailyItems = z.object({
  output: z.object({
    choices: z.array(z.object({ id: z.string(), label: z.string() })),
    nudge: z.string().optional(),
  }),
})

/** A goal the bulb box offers: a nudge's own, or a Daily item's (its nudge and the item's key). */
interface BoxGoal {
  nudge: string
  key?: string
  goal: string
  /** Its time and bulbs now, when it has a rule: a drafted new time moves its bulbs too. */
  time: string | null
  lights: readonly string[]
}

/** POST /v1/actions/<name> for another's action Red Light `uses`, as its widget may. */
const callUsed = <S extends z.ZodType>(
  client: CoreClient,
  action: string,
  body: object,
  schema: S,
): Promise<z.output<S>> => client.request('POST', `/v1/actions/${action}`, schema, { body })

const plain = (err: unknown) =>
  err instanceof CoreError ? err.message : 'That didn’t work. Try again in a moment.'

/**
 * The lights portal's bulbs, read again whenever `refreshKey` changes or after `reread`: null
 * while loading or before there is a key, 'none' when the lights portal can't list them (not set
 * up, off, or failing). The body reads them once for the alarm and the rules (#1496).
 */
export function useBulbs(refreshKey: string | null): [Bulbs, () => void] {
  const [round, setRound] = useState(0)
  const bulbs = useRead(
    refreshKey === null ? null : 'hue.lights',
    Lights,
    `${refreshKey ?? ''}|${String(round)}`,
  )
  return [
    bulbs,
    () => {
      setRound((r) => r + 1)
    },
  ]
}
export type Bulbs = z.output<typeof Lights>['output'] | 'none' | null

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

export type BulbState = 'armed' | 'paused' | 'red' | 'off' | 'unreachable' | 'blocked'
const STATE_WORD: Record<BulbState, string> = {
  armed: 'Armed',
  paused: 'Paused',
  red: 'Red now',
  off: 'Switched off',
  unreachable: 'Unreachable',
  blocked: 'Won’t turn red',
}

/** A bulb's mark: its shape says its state, beside the word, never colour alone. Armed is the
 * rule's violet, never green or amber: nothing waits on the owner. Paused is two quiet bars. */
function Mark({ state }: { state: BulbState | 'free' | 'none' }) {
  const look: Record<typeof state, CSSProperties> = {
    armed: { border: '2px solid var(--wb-tone-info)' },
    paused: { width: 10, borderRadius: 0, borderInline: '3px solid var(--wb-text-muted)' },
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

/**
 * Runs one of core's owner actions on a click, then reads the lists again: `busy` from the click
 * until core answered and what `changed` reads is in.
 */
function useOwnerAction(changed: () => unknown) {
  const client = useCore()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const run = (action: string, body: object, after: () => void) => {
    setError(null)
    setBusy(true)
    callUsed(client, action, body, Done)
      .then(
        async () => {
          after()
          await changed()
        },
        (err: unknown) => {
          setError(plain(err))
        },
      )
      .finally(() => {
        setBusy(false)
      })
  }
  return { error, busy, run }
}

const Alert = ({ error }: { error: string | null }) =>
  error === null ? null : (
    <span role="alert" style={muted}>
      {error}
    </span>
  )

/**
 * The pause of every rule (ADR-0097), at the right of the alarm's first line: "Pause" and its
 * switch, on while paused. One click pauses or resumes (`nudges.pause`), never on mount; it is
 * off limits until the score is read again, and a refusal's line shows under it.
 */
export function PauseSwitch({ paused, changed }: { paused: boolean; changed: () => unknown }) {
  const { error, busy, run } = useOwnerAction(changed)
  return (
    <>
      {/* A label, so the word flips the switch too. */}
      <label
        data-pause=""
        style={{ ...text, display: 'inline-flex', alignItems: 'center', gap: 8, flex: 'none' }}
      >
        Pause
        <Toggle
          label="Pause red lights"
          checked={paused}
          disabled={busy}
          onChange={(on) => {
            run('nudges.pause', { paused: on }, () => undefined)
          }}
        />
      </label>
      {error !== null && (
        <span style={{ flexBasis: '100%', textAlign: 'right' }}>
          <Alert error={error} />
        </span>
      )}
    </>
  )
}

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
 * opens the choices in place; a click saves through `nudges.setBack` and closes them.
 * Every row of the body's table shows it, with Delete (#701).
 */
function BackLine({ row, ring, changed }: { row: Row; ring: boolean; changed: () => void }) {
  const [open, setOpen] = useState(false)
  const { error, run } = useOwnerAction(changed)
  return (
    <span
      data-back=""
      {...(ring ? { 'data-rl-back': '' } : {})}
      style={{ ...line, gap: 4, paddingLeft: 0 }}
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
                  ? { ...quiet, borderColor: 'var(--wb-text-secondary)', color: 'var(--wb-text)' }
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

/** The colour a state chip's word takes: red only for red, amber only for what waits on the owner. */
const CHIP_TONE: Record<BulbState, string> = {
  armed: 'var(--wb-text-secondary)',
  paused: 'var(--wb-text-muted)',
  red: 'var(--wb-tone-bad)',
  off: 'var(--wb-text-muted)',
  unreachable: 'var(--wb-tone-warn)',
  blocked: 'var(--wb-tone-warn)',
}

/** A rule's state as a chip: its mark and its word, with how long while red. */
function StateChip({ state, redFor }: { state: BulbState; redFor: string | null }) {
  const tone = CHIP_TONE[state]
  return (
    <span
      data-chip={state}
      style={{
        ...plainChip,
        gridArea: 'chip',
        whiteSpace: 'nowrap',
        fontSize: 11,
        fontWeight: 600,
        color: tone,
        borderColor: `color-mix(in srgb, ${tone} 40%, transparent)`,
        background:
          state === 'red' ? 'color-mix(in srgb, var(--wb-tone-bad) 10%, transparent)' : undefined,
      }}
    >
      <Mark state={state} />
      {STATE_WORD[state]}
      {state === 'red' && redFor !== null && ` · ${redFor}`}
    </span>
  )
}

/**
 * One rule in the table (a bulb's rule, ADR-0037): its goal, when ("by 10:00 today"), the bulb and
 * its room, its state as a chip and Delete asking once more; under it the come-back time with Back
 * after, and Change time, which moves every bulb of the goal (`nudges.setTime`, as before).
 */
function RuleRow({
  n,
  row,
  day,
  redFor,
  others,
  ring,
  wide,
  changed,
}: {
  n: RuleNudge
  row: Row
  day: string
  redFor: string | null
  others: number
  /** In the gate's disc: the come-back line shows on hover and focus only. */
  ring: boolean
  wide: boolean
  changed: () => void
}) {
  const [asking, setAsking] = useState(false)
  const [editing, setEditing] = useState(false)
  const [time, setTime] = useState(n.time ?? '')
  const { error, run } = useOwnerAction(changed)
  const red = row.state === 'red'
  const bulbs = others + 1
  return (
    <li
      data-bulb-rule={row.state}
      data-rl-row=""
      style={{
        display: 'grid',
        gap: 2,
        padding: '6px 8px',
        borderTop: '1px solid var(--wb-control-border)',
        background: red ? 'color-mix(in srgb, var(--wb-tone-bad) 8%, transparent)' : undefined,
      }}
    >
      <span style={tableRow(wide)}>
        <span
          title={n.goal}
          style={{
            ...ellipsis,
            gridArea: 'goal',
            fontSize: 13,
            fontWeight: row.state === 'off' ? 400 : 600,
            color: row.state === 'off' ? 'var(--wb-text-muted)' : undefined,
          }}
        >
          {n.goal}
        </span>
        <span style={{ ...text, gridArea: 'when', whiteSpace: 'nowrap' }}>
          by{' '}
          <span style={{ fontFamily: 'var(--wb-font-number)', color: 'var(--wb-text)' }}>
            {n.time ?? '--'}
          </span>
          {day !== '' && ` ${day}`}
        </span>
        <span title={row.label} style={{ ...text, ...ellipsis, gridArea: 'bulb' }}>
          {row.label}
          {row.room !== null && ` · ${row.room}`}
        </span>
        <StateChip state={row.state} redFor={redFor} />
        <span style={{ gridArea: 'del' }}>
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
      {!asking && (
        <span style={{ ...line, gap: 4 }}>
          <BackLine row={row} ring={ring} changed={changed} />
          {!editing && (
            <Button
              style={quiet}
              aria-label={`Change time for ${n.goal}`}
              onClick={() => {
                setTime(n.time ?? '')
                setEditing(true)
              }}
            >
              Change time
            </Button>
          )}
        </span>
      )}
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
              // A goal's time is its own: the key says which goal of the nudge (#1476).
              const body = { nudge: n.name, time, ...(n.key === null ? {} : { key: n.key }) }
              run('nudges.setTime', body, () => {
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
 * click of Draft or Enter in the field only), understood (the drafted line, Set rule, Change) and setting (Set rule calls core's
 * `nudges.setLight` from the click only; core checks every value again).
 */
function RuleBox({
  bulb,
  goals,
  elsewhere,
  asks,
  close,
  changed,
}: {
  bulb: Light
  /** The goals a rule set here can use: the nudges' own, and the Daily items (ADR-0094). */
  goals: readonly BoxGoal[]
  /** The portals whose items set their own rules, by name: one quiet line says so. */
  elsewhere: readonly string[]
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
    key?: string | undefined
    time: string
    line: string
  } | null>(null)
  const [setting, setSetting] = useState(false)
  // The goal's other bulbs move with it when the drafted time differs from the goal's own.
  const goal =
    understood === null
      ? undefined
      : goals.find((g) => g.nudge === understood.nudge && g.key === understood.key)
  const moves =
    goal !== undefined && understood !== null && goal.time !== understood.time
      ? goal.lights.length
      : 0
  const set = () => {
    if (understood === null || setting) return
    setSetting(true)
    setFailed(null)
    const { nudge, key, time } = understood
    // A Daily item's rule is a goal keyed by the item, named by its title (ADR-0094).
    const goalOf = key === undefined ? {} : { key, title: goal?.goal ?? '' }
    callUsed(client, 'nudges.setLight', { nudge, time, light: bulb.id, ...goalOf }, Done).then(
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
    // Within the draft's limits: at most 60 goals (the nudges' own and every Daily item), each
    // name at most 80 characters.
    const input = {
      text: typed,
      light: bulb.id,
      goals: goals.slice(0, 60).map((g) => ({
        nudge: g.nudge,
        goal: g.goal.slice(0, 80),
        ...(g.key === undefined ? {} : { key: g.key }),
      })),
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
        // A form, so Enter in the field is the Draft button: one draft for one press (#850).
        <form
          style={{ ...line, margin: 0 }}
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <input
            type="text"
            aria-label={`A rule for ${bulb.label}`}
            placeholder="What must be done, and by when?"
            maxLength={200}
            // The box opens on the owner's pick of a bulb: the next thing typed is its rule.
            autoFocus
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value)
            }}
            style={{ ...field, flex: 1 }}
          />
          <Button type="submit" variant="primary" disabled={busy || goals.length === 0}>
            {busy ? 'Drafting…' : 'Draft'}
          </Button>
        </form>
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
      {/* The goals a rule can use, before a line is typed: no guess, no wasted draft. A failed
          draft names them itself. */}
      {understood === null && failed === null && goals.length > 0 && (
        <p style={{ ...muted, overflowWrap: 'anywhere' }} data-goals="">
          A rule can use:{' '}
          {goals
            .slice(0, MAX_NAMED)
            .map((g) => g.goal)
            .join(', ')}
          {goals.length > MAX_NAMED ? ` and ${String(goals.length - MAX_NAMED)} more` : ''}.
        </p>
      )}
      {goals.length === 0 && <p style={muted}>No goal can turn a light red yet.</p>}
      {understood === null && elsewhere.length > 0 && (
        <p style={{ ...muted, overflowWrap: 'anywhere' }} data-goals-elsewhere="">
          {elsewhereLine(elsewhere)}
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

/** The most goals the rule box names in its hint. */
const MAX_NAMED = 6

/**
 * The box's quiet line for the owner goals it leaves out (#1476), by their portals' names: "Rules
 * for To-do items are set on the item in To-do."
 */
function elsewhereLine(portals: readonly string[]): string {
  const [first = '', ...rest] = portals
  if (rest.length === 0) return `Rules for ${first} items are set on the item in ${first}.`
  const names = `${[first, ...rest.slice(0, -1)].join(', ')} or ${rest.at(-1) ?? ''}`
  return `Rules for ${names} items are set on the item in its portal.`
}

/**
 * "today" or "tomorrow" for a rule's next start. A start at or before now is due now (#1478): a
 * goal set after its time, between midnight and its day's turn, starts at the engine's next tick,
 * and its start, on the calendar day before, never reads "tomorrow".
 */
export const dayOf = (iso: string | null, now: Date, timeZone: string | undefined) => {
  if (iso === null) return ''
  if (Date.parse(iso) <= now.getTime()) return 'today'
  const date = new Intl.DateTimeFormat('en-CA', { timeZone })
  return date.format(new Date(iso)) === date.format(now) ? 'today' : 'tomorrow'
}

const FILTER_FROM = 17

/** A colour bulb's lamp: lit red while red, a violet edge with a rule, plain when free. */
type LampState = 'red' | 'rule' | 'free'

/** The lamp's look: the lens is the small bar at its left, as in the console's Red Light pane. */
function lampLook(state: LampState): { tile: CSSProperties; lens: CSSProperties } {
  const tile: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    // A free lamp is the shared Button, which centres its content: every lamp starts at its lens.
    justifyContent: 'flex-start',
    gap: 10,
    minHeight: 40,
    minWidth: 0,
    padding: '6px 10px',
    borderRadius: 6,
    border: '1px solid var(--wb-control-border)',
    background: 'transparent',
    textAlign: 'left',
    whiteSpace: 'nowrap',
    boxSizing: 'border-box',
  }
  const lens: CSSProperties = {
    width: 6,
    height: 20,
    borderRadius: 2,
    flex: 'none',
    background: 'var(--wb-track)',
  }
  if (state === 'red') {
    return {
      tile: {
        ...tile,
        borderColor: 'color-mix(in srgb, var(--wb-tone-bad) 46%, transparent)',
        background: 'color-mix(in srgb, var(--wb-tone-bad) 8%, transparent)',
      },
      lens: { ...lens, background: 'var(--wb-tone-bad)', boxShadow: '0 0 10px var(--wb-tone-bad)' },
    }
  }
  if (state === 'rule') {
    return {
      tile: { ...tile, borderColor: 'color-mix(in srgb, var(--wb-tone-info) 45%, transparent)' },
      lens: { ...lens, background: 'var(--wb-tone-info)' },
    }
  }
  return { tile, lens }
}

/** A lamp's two lines: the bulb's name, and its rule ("Goal A · 10:00", "Goal A · red") or "Free". */
function LampText({ label, sub, red }: { label: string; sub: string; red: boolean }) {
  return (
    <span style={{ display: 'grid', minWidth: 0 }}>
      <span
        title={label}
        style={{ ...ellipsis, fontSize: 12.5, fontWeight: 500, color: 'var(--wb-text)' }}
      >
        {label}
      </span>
      {/* The rule's goal and time wrap rather than cut its time short (#685). */}
      <span
        style={{
          whiteSpace: 'normal',
          overflowWrap: 'anywhere',
          fontFamily: 'var(--wb-font-number)',
          fontSize: 10,
          letterSpacing: '0.05em',
          textTransform: 'uppercase',
          color: red ? 'var(--wb-tone-bad)' : 'var(--wb-text-muted)',
        }}
      >
        {sub}
      </span>
    </span>
  )
}

export function Rules({
  nudges,
  lock = null,
  paused,
  changed,
  bulbs,
  rereadBulbs,
  refreshKey,
  redSince,
  focus,
  now,
  timeZone,
  wide,
  beforeRules,
}: {
  nudges: readonly RuleNudge[] | null
  /** Whether core's lock can run now; null from an older core (then a rule shows as armed). */
  lock?: RuleLock | null
  /** Every rule is paused (ADR-0097): one that would read Armed reads Paused. */
  paused: boolean
  changed: () => void
  /** The lights portal's bulbs (useBulbs), and the way to read them again after a rule changes. */
  bulbs: Bulbs
  rereadBulbs: () => void
  /** Changes when Red Light's score is read again (on `red-light.updated`). */
  refreshKey: string
  redSince: string | null
  /**
   * The goal the alarm names (its nudge, and an owner goal's key), whose rule shows as three
   * chips under it; or none.
   */
  focus: { nudge: string; key?: string | undefined } | null
  now: Date
  timeZone: string | undefined
  /** The body is wide (the console's pane, the hub page): the table on one line a rule. */
  wide: boolean
  /** What the body shows between the alarm's rule chips and the rules: the score's outcomes. */
  beforeRules?: ReactNode
}) {
  // In the gate's disc (the focus view offers the page): the come-back line on hover only.
  const { page, popOut } = useWidgetPage()
  const ring = !page && popOut !== undefined
  const goals = (nudges ?? []).filter((n) => n.lockStep)
  const [picked, setPicked] = useState<string | null>(null)
  // The Daily items (ADR-0094): the bulb box offers each, so a rule for one is made from a bulb
  // as from its row in To-do. An owner goal's view is never offered as a goal of its own. Read
  // again each time a bulb is picked: To-do's list changes with no Red Light event.
  const dailyRead = useRead('todo.dailyItems', DailyItems, `${refreshKey}|${picked ?? ''}`)
  const daily =
    dailyRead === null || dailyRead === 'none' || dailyRead.nudge === undefined
      ? null
      : { nudge: dailyRead.nudge, choices: dailyRead.choices }
  const dailyGoals: BoxGoal[] =
    daily === null
      ? []
      : daily.choices
          .filter((c) => RuleGoal.shape.key.safeParse(c.id).success && c.label.trim() !== '')
          .map((c) => {
            const view = goals.find((n) => n.name === daily.nudge && n.key === c.id)
            return {
              nudge: daily.nudge,
              key: c.id,
              goal: c.label,
              time: view?.time ?? null,
              lights: view?.lights ?? [],
            }
          })
  const boxGoals: BoxGoal[] = [
    ...goals
      .filter((n) => !n.ownerGoals)
      .map((n) => ({ nudge: n.name, goal: n.goal, time: n.time, lights: n.lights })),
    ...dailyGoals,
  ]
  // The portals whose items set their own rules and that the box can't offer: one quiet line.
  const elsewhere = [
    ...new Set(goals.filter((n) => n.ownerGoals && n.name !== daily?.nudge).map((n) => n.title)),
  ]
  // A goal's view is never an old room rule: its Delete would switch its whole nudge off.
  const roomRules = goals.filter((n) => n.lock && n.room !== null && !n.ownerGoals)
  const rooms = useRead(roomRules.length > 0 ? 'hue.rooms' : null, Rooms, '')
  const [filter, setFilter] = useState('')
  const [quietOpen, setQuietOpen] = useState(false)
  const reload = () => {
    rereadBulbs()
    changed()
  }
  const lights = bulbs === null || bulbs === 'none' ? [] : bulbs.choices
  const byId = new Map(lights.map((l) => [l.id, l]))
  const ruleOf = new Map<string, RuleNudge>()
  for (const n of goals) for (const id of n.lights) ruleOf.set(id, n)

  const redFor = redSince === null ? null : redTime(elapsedSeconds(redSince, now))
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
                : paused
                  ? 'paused'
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

  // The alarm's rule, drawn from the rule itself: the goal, its deadline, the bulbs it holds.
  const focused = focus === null ? undefined : viewOf(focus, goals)
  const chips =
    focused === undefined ? null : (
      <p data-rule-chips="" aria-label="Its rule" style={{ ...line, margin: 0 }}>
        <span style={{ ...plainChip, ...ellipsis, color: 'var(--wb-text)' }}>{focused.goal}</span>
        <span style={{ ...plainChip, whiteSpace: 'nowrap' }}>
          by{' '}
          <span style={{ fontFamily: 'var(--wb-font-number)', color: 'var(--wb-text)' }}>
            {focused.time ?? '--'}
          </span>
        </span>
        {focused.lights.map((id) => {
          const l = byId.get(id)
          return (
            <span key={id} style={{ ...plainChip, ...ellipsis }}>
              {l?.label ?? `Light ${id}`}
              {l?.room != null && ` · ${l.room}`}
            </span>
          )
        })}
      </p>
    )

  const rulesPart = (
    <section aria-label="Rules" data-rules="" style={{ display: 'grid', gap: 8, minWidth: 0 }}>
      <h3 style={heading}>
        Rules{' '}
        <span style={muted}>
          <Num>{ruled}</Num>
        </span>
      </h3>
      {lock !== null && lock.why !== null && (ruled > 0 || roomRules.length > 0) && (
        <LockLine why={lock.why} changed={reload} />
      )}
      {groups.length === 0 && (
        <p style={muted}>No bulb has a rule yet: pick a free bulb to make one.</p>
      )}
      {groups.length > 0 && (
        <ul
          data-table=""
          style={{
            ...list,
            gap: 0,
            border: '1px solid var(--wb-control-border)',
            borderRadius: 8,
            overflow: 'hidden',
          }}
        >
          {groups.flatMap((g) =>
            g.rows.map((r) => (
              <RuleRow
                key={r.light}
                n={g.n}
                row={r}
                day={dayOf(g.n.nextStart, now, timeZone)}
                redFor={redFor}
                others={g.rows.length - 1}
                ring={ring}
                wide={wide}
                changed={reload}
              />
            )),
          )}
        </ul>
      )}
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

  const colour = lights.filter((l) => l.kind === 'color')
  const dull = lights.filter((l) => l.kind !== 'color')
  const needle = filter.trim().toLowerCase()
  const shown = colour.filter(
    (l) => needle === '' || `${l.label} ${l.room ?? ''}`.toLowerCase().includes(needle),
  )
  const free = colour.filter((l) => !ruleOf.has(l.id))
  const roomsShown = [...new Set(shown.map((l) => l.room))].sort((a, b) =>
    a === null ? 1 : b === null ? -1 : a.localeCompare(b),
  )
  const pickedBulb = picked === null ? undefined : free.find((l) => l.id === picked)

  const lamp = (l: Light) => {
    const rule = ruleOf.get(l.id)
    const state: LampState = l.locked ? 'red' : rule !== undefined ? 'rule' : 'free'
    const look = lampLook(state)
    const sub =
      rule === undefined
        ? state === 'red'
          ? 'Red'
          : 'Free'
        : `${rule.goal} · ${state === 'red' ? 'red' : (rule.time ?? '--')}`
    if (rule !== undefined || state === 'red') {
      return (
        <span key={l.id} data-lamp={state} style={look.tile}>
          <span aria-hidden style={look.lens} />
          <LampText label={l.label} sub={sub} red={state === 'red'} />
        </span>
      )
    }
    return (
      <Button
        key={l.id}
        data-lamp="free"
        aria-label={l.label}
        aria-pressed={picked === l.id}
        style={
          picked === l.id
            ? { ...look.tile, borderColor: 'var(--wb-text-secondary)', fontWeight: 400 }
            : { ...look.tile, fontWeight: 400 }
        }
        onClick={() => {
          setPicked(picked === l.id ? null : l.id)
        }}
      >
        <span aria-hidden style={look.lens} />
        <LampText label={l.label} sub={sub} red={false} />
      </Button>
    )
  }

  let lampsBody: ReactNode
  if (bulbs === 'none') {
    lampsBody = <p style={muted}>The lights app can't list its bulbs yet.</p>
  } else if (bulbs === null) {
    lampsBody = null
  } else if (lights.length === 0) {
    lampsBody = <p style={muted}>No bulbs yet.</p>
  } else {
    lampsBody = (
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
        {colour.length > 0 && free.length === 0 && (
          <p style={muted}>Every colour bulb has a rule.</p>
        )}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: wide ? '92px minmax(0, 1fr)' : 'minmax(0, 1fr)',
            gap: wide ? '8px 0' : 4,
            alignItems: 'start',
          }}
        >
          {roomsShown.map((room) => (
            <div key={room ?? ''} data-room={room ?? ''} style={{ display: 'contents' }}>
              <span style={{ ...cap, ...ellipsis, paddingTop: wide ? 13 : 6 }}>
                {room ?? 'No room'}
              </span>
              <div style={{ display: 'grid', gap: 6, minWidth: 0 }}>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))',
                    gap: 6,
                  }}
                >
                  {shown.filter((l) => l.room === room).map(lamp)}
                </div>
                {pickedBulb?.room === room && (
                  <RuleBox
                    // A box per bulb: picking another bulb of the room starts empty, with the
                    // cursor in its field, and never keeps the first bulb's drafted line.
                    key={pickedBulb.id}
                    bulb={pickedBulb}
                    goals={boxGoals}
                    elsewhere={elsewhere}
                    asks={lock?.why === 'ask'}
                    close={() => {
                      setPicked(null)
                    }}
                    changed={reload}
                  />
                )}
              </div>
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
  const counted = bulbs === null || bulbs === 'none' ? null : colour.length
  const lampsPart = (
    <section aria-label="Bulbs" data-lamps="" style={{ display: 'grid', gap: 8, minWidth: 0 }}>
      <h3 style={{ ...heading, ...line, justifyContent: 'space-between' }}>
        <span>
          Bulbs <span style={muted}>{counted ?? ''}</span>
        </span>
        {counted !== null && counted > 0 && (
          <span style={{ ...muted, fontWeight: 400 }}>
            {counted - free.length} with a rule · {free.length} free
          </span>
        )}
      </h3>
      {lampsBody}
    </section>
  )
  return (
    <>
      {chips}
      {beforeRules}
      {rulesPart}
      {lampsPart}
    </>
  )
}
