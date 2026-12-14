// A Daily item's red light (#1475, ADR-0094): if the item isn't ticked by its time, a colour bulb
// turns red and stays red until it is; Red Light counts it. A row shows its rule as a quiet chip,
// "by 23:00 · Example Lamp", and its Red light opens in place: a time and the colour bulbs (one
// another rule holds shows taken) with Set, or, once set, Change time, each bulb's Back after and
// Remove light. Every change is one of core's owner actions (`nudges.*`, To-do `uses` them), called
// from a click only, never on mount; the goal's key is the item's id, and core checks every value
// again. The rules come from `nudges.list`, kept to To-do's own nudge, so another portal's rule
// (a weigh-in goal) never shows in Daily. Amber at most: the red is the bulb's
// (docs/design/todo.md, section 13).
import { defineAction, type ActionContract } from '@silas/sdk'
import { useAction, useQuery } from '@silas/sdk/react'
import { Button, Num } from '@silas/ui'
import { useState, type CSSProperties } from 'react'
import { z } from 'zod'
import { updated } from '../contract.ts'
import type { DailyItem } from '../contract.ts'
import { alertLine, buttons, chip, ellipsis, field, muted, quiet, secondary } from './styles.ts'

/** The nudge a Daily item's red light belongs to: To-do's own (its manifest, #1475). */
export const DAILY_NUDGE = 'todo.daily'
/** A goal's longest title (the SDK's MAX_GOAL_TITLE_CHARS, ADR-0094). */
const GOAL_TITLE_CHARS = 80
/** How often core's rules are read again while the body is open: a rule set in Red Light shows. */
const RULES_REFRESH_MS = 60_000

// ---------------------------------------------------------------------------------------------
// Core's lock-rule owner actions and the lights portal's list, as To-do's body reads and calls
// them. Not To-do's contracts: core's and the lights portal's, called by name.

const NudgeRule = z.object({
  name: z.string(),
  goal: z.string(),
  time: z.string().nullable(),
  nextStart: z.string().nullable(),
  on: z.boolean(),
  key: z.string().nullable().default(null),
  lights: z.array(z.string()).default([]),
  /** Each bulb's come-back minutes, when core says them; left out, they aren't shown. */
  backAfter: z.record(z.string(), z.int().nullable()).optional(),
})
type NudgeRule = z.infer<typeof NudgeRule>
const LockReady = z.object({
  ready: z.boolean(),
  why: z.enum(['ask', 'never', 'missing']).nullable(),
})
type LockReady = z.infer<typeof LockReady>

const nudgesList = defineAction({
  name: 'nudges.list',
  description: 'The lock rules, and whether the lights portal can hold a light now.',
  input: z.object({}),
  output: z.object({ rules: z.array(NudgeRule), lock: LockReady.nullable().default(null) }),
})
const setLight = defineAction({
  name: 'nudges.setLight',
  description: 'Makes a Daily item hold a colour bulb red from a time until it is done.',
  input: z.object({
    nudge: z.string(),
    key: z.string(),
    title: z.string(),
    time: z.string(),
    light: z.string(),
  }),
  output: z.unknown(),
  mutates: true,
})
const setTime = defineAction({
  name: 'nudges.setTime',
  description: "Moves one goal's time, and renames it when a title is given.",
  input: z.object({
    nudge: z.string(),
    time: z.string(),
    key: z.string(),
    title: z.string().optional(),
  }),
  output: z.unknown(),
  mutates: true,
})
const clearLight = defineAction({
  name: 'nudges.clearLight',
  description: 'Takes a bulb off the rule that holds it; a goal left with none goes.',
  input: z.object({ light: z.string() }),
  output: z.unknown(),
  mutates: true,
})
const setBack = defineAction({
  name: 'nudges.setBack',
  description: 'How long a bulb held red stays off when switched off.',
  input: z.object({ light: z.string(), minutes: z.int().nullable() }),
  output: z.unknown(),
  mutates: true,
})
const allowLock = defineAction({
  name: 'nudges.allowLock',
  description: "Lets the lights portal's lock run without asking first.",
  input: z.object({}),
  output: z.unknown(),
  mutates: true,
})
const removeGoal = defineAction({
  name: 'nudges.removeGoal',
  description: 'Removes one goal, and lets go of its bulb if it holds one.',
  input: z.object({ nudge: z.string(), key: z.string() }),
  output: z.unknown(),
  mutates: true,
})
const Light = z.object({
  id: z.string(),
  label: z.string(),
  room: z.string().nullable(),
  kind: z.string(),
})
type Light = z.infer<typeof Light>
const hueLights = defineAction({
  name: 'hue.lights',
  description: 'Every light the bridge knows.',
  input: z.object({}),
  output: z.object({ choices: z.array(Light) }),
})

/** A change to a rule: the rules and the bulbs are read again once it lands. */
function useRuleChange<C extends ActionContract>(action: C) {
  return useAction(action, { invalidates: [nudgesList, hueLights] })
}

/** The choices a bulb's "Back after" opens, as Red Light's (#674): minutes, or null for never. */
const BACK_CHOICES: readonly [string, number | null][] = [
  ['At once', 0],
  ['5 min', 5],
  ['15 min', 15],
  ['30 min', 30],
  ['Never', null],
]
/** A bulb's come-back time in words: "back after 5 min", "back at once", "stays off". */
const backWords = (minutes: number | null): string =>
  minutes === null
    ? 'stays off'
    : minutes === 0
      ? 'back at once'
      : `back after ${String(minutes)} min`

/** Red Light's lock lines (#673): why no rule can hold a light red now. */
const LOCK_LINE: Record<'ask' | 'never' | 'missing', string> = {
  ask: 'The lights can’t be held red yet: the lights portal’s lock still asks first.',
  never:
    'The lights portal’s lock is set to Never on its page in the hub, so no rule can hold a light red.',
  missing: 'The lights portal is off or can’t lock a light.',
}

const panel: CSSProperties = {
  display: 'grid',
  gap: 8,
  margin: '0 0 8px 36px',
  padding: 10,
  borderRadius: 8,
  border: '1px solid var(--wb-control-border)',
  minWidth: 0,
}
/** The lock line: amber, the waiting colour, with a hairline at its left. Never red. */
const lockLine: CSSProperties = {
  ...alertLine,
  borderLeft: '2px solid var(--wb-tone-warn)',
  paddingLeft: 8,
  overflowWrap: 'anywhere',
}

/** A failed change's words, in the waiting colour. */
function Refused({ error }: { error: { message: string } | null }) {
  if (error === null) return null
  return (
    <span role="alert" style={{ ...alertLine, fontSize: 11 }}>
      {error.message}
    </span>
  )
}

// ---------------------------------------------------------------------------------------------
// The rules' read

/** The bulbs' read as the picker shows it: loading, failed, or the lights. */
type LightsRead = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; all: Light[] }

/** What the Daily rows need of core's rules and the bulbs. */
export interface DailyRules {
  /** To-do's own goals, by key (the item's id). */
  mine: ReadonlyMap<string, NudgeRule>
  /** Whether the lights portal's lock can run now; null when core didn't say. */
  lock: LockReady | null
  /** The bulbs by id, for their names. */
  lights: ReadonlyMap<string, Light>
  lightsRead: LightsRead
  /** The bulbs every other rule holds: taken for this item. */
  takenFor: (id: string) => ReadonlySet<string>
  /** Reads the bulbs: a row's Red light opened. */
  wantLights: () => void
}

/**
 * Core's rules (on mount, on every todo.updated and every minute while the body is open) and the
 * bulbs, read only once a goal exists or a Red light opens.
 */
export function useDailyRules(): DailyRules {
  const rulesQ = useQuery(
    nudgesList,
    {},
    { refreshOn: [updated], refetchIntervalMs: RULES_REFRESH_MS },
  )
  const rules = rulesQ.data?.rules ?? []
  // Only To-do's own nudge, one goal per item: another portal's rule never shows here.
  const mine = new Map<string, NudgeRule>()
  for (const r of rules) if (r.name === DAILY_NUDGE && r.key !== null) mine.set(r.key, r)
  const [wanted, setWanted] = useState(false)
  const lightsQ = useQuery(hueLights, {}, { enabled: mine.size > 0 || wanted })
  const lightsRead: LightsRead =
    lightsQ.data !== undefined
      ? { state: 'ready', all: lightsQ.data.choices }
      : lightsQ.isError
        ? { state: 'failed' }
        : { state: 'loading' }
  return {
    mine,
    lock: rulesQ.data?.lock ?? null,
    lights: new Map((lightsQ.data?.choices ?? []).map((l) => [l.id, l])),
    lightsRead,
    takenFor: (id) =>
      new Set(
        rules.filter((r) => !(r.name === DAILY_NUDGE && r.key === id)).flatMap((r) => r.lights),
      ),
    wantLights: () => {
      setWanted(true)
    },
  }
}

/** Renames an item's goal with the item (`nudges.setTime` at its own time, with the title). */
export function useRetitleGoal() {
  return useRuleChange(setTime)
}

/** Removes an item's goal (`nudges.removeGoal`): its bulb lets go, before the item goes. */
export function useRemoveGoal() {
  return useRuleChange(removeGoal)
}

// ---------------------------------------------------------------------------------------------
// Parts

/** The lock line, with Allow while the lock still asks first (`nudges.allowLock`, the click only). */
export function DailyLockLine({ rules }: { rules: DailyRules }) {
  const allowing = useRuleChange(allowLock)
  const why = rules.lock?.why ?? null
  if (rules.mine.size === 0 || why === null) return null
  return (
    <p role="status" data-lock-blocked={why} style={lockLine}>
      {LOCK_LINE[why]}
      {why === 'ask' && (
        <>
          {' '}
          <Button
            style={quiet}
            disabled={allowing.isPending}
            onClick={() => {
              allowing.mutate({})
            }}
          >
            Allow
          </Button>
        </>
      )}{' '}
      <Refused error={allowing.error} />
    </p>
  )
}

/** A row's chip, "by 23:00 · Example Lamp", "+1" for each more bulb: it opens the red light. */
export function LightChip({
  item,
  rules,
  open,
  onToggle,
}: {
  item: DailyItem
  rules: DailyRules
  open: boolean
  onToggle: () => void
}) {
  const rule = rules.mine.get(item.id)
  if (rule === undefined) return null
  const names = rule.lights.map((id) => rules.lights.get(id)?.label).filter((n) => n !== undefined)
  const more = rule.lights.length - 1
  return (
    <Button
      data-light-chip=""
      aria-expanded={open}
      aria-label={`Red light for ${item.title}`}
      style={{ ...chip(false), fontWeight: 500, ...ellipsis, maxWidth: 180 }}
      onClick={onToggle}
    >
      by <Num>{rule.time ?? '--'}</Num>
      {names[0] !== undefined && ` · ${names[0]}`}
      {names[0] !== undefined && more > 0 && (
        <>
          {' '}
          +<Num>{more}</Num>
        </>
      )}
      {!rule.on && ' · off'}
    </Button>
  )
}

/** One bulb of a rule: its come-back time with Back after, and Remove light. */
function BulbLine({ rule, light, name }: { rule: NudgeRule; light: string; name: string }) {
  const [open, setOpen] = useState(false)
  const backing = useRuleChange(setBack)
  const clearing = useRuleChange(clearLight)
  // Core's come-back minutes for this bulb (5 when it has none), or unknown when core says none.
  const saved = rule.backAfter
  const back: number | null | undefined =
    saved === undefined ? undefined : Object.hasOwn(saved, light) ? (saved[light] ?? null) : 5
  return (
    <div data-bulb={light} style={{ ...buttons, gap: 4 }}>
      <span style={{ ...secondary, ...ellipsis }} title={name}>
        {name}
      </span>
      {back !== undefined && <span style={muted}>· {backWords(back)}</span>}
      {!open && (
        <Button
          style={quiet}
          aria-expanded={false}
          aria-label={`Back after, for ${name}`}
          onClick={() => {
            setOpen(true)
          }}
        >
          Back after
        </Button>
      )}
      {open && (
        <span role="group" aria-label={`Back after, for ${name}`} style={{ ...buttons, gap: 2 }}>
          {BACK_CHOICES.map(([word, minutes]) => (
            <Button
              key={word}
              style={
                back !== undefined && minutes === back
                  ? { ...quiet, borderColor: 'var(--wb-tone-info)', color: 'var(--wb-text)' }
                  : quiet
              }
              aria-pressed={back !== undefined && minutes === back}
              disabled={backing.isPending}
              onClick={() => {
                backing.mutate(
                  { light, minutes },
                  {
                    onSuccess: () => {
                      setOpen(false)
                    },
                  },
                )
              }}
            >
              {word}
            </Button>
          ))}
        </span>
      )}
      <Button
        style={quiet}
        aria-label={`Remove light ${name}`}
        disabled={clearing.isPending}
        onClick={() => {
          clearing.mutate({ light })
        }}
      >
        Remove light
      </Button>
      <Refused error={backing.error ?? clearing.error} />
    </div>
  )
}

/** An item's red light once set: what it does, Change time, and each bulb's line. */
function RuleControls({
  item,
  rule,
  rules,
}: {
  item: DailyItem
  rule: NudgeRule
  rules: DailyRules
}) {
  const [editing, setEditing] = useState(false)
  const [time, setTimeText] = useState(rule.time ?? '')
  const timing = useRuleChange(setTime)
  const nameOf = (id: string) => rules.lights.get(id)?.label ?? 'A bulb'
  const first = rule.lights[0]
  const one = rule.lights.length <= 1
  const who = one
    ? first === undefined
      ? 'A bulb'
      : nameOf(first)
    : `${String(rule.lights.length)} bulbs`
  return (
    <div data-red-light="set" style={panel}>
      <p style={secondary}>
        {who} {one ? 'turns' : 'turn'} red at <Num>{rule.time ?? '--'}</Num> if this isn’t ticked,
        and {one ? 'stays' : 'stay'} red until it is.
      </p>
      {editing ? (
        <span style={{ ...buttons, gap: 6 }}>
          <input
            type="time"
            aria-label={`New time for ${item.title}`}
            value={time}
            style={{ ...field, padding: '4px 8px' }}
            onChange={(e) => {
              setTimeText(e.currentTarget.value)
            }}
          />
          <Button
            disabled={time === '' || timing.isPending}
            onClick={() => {
              timing.mutate(
                { nudge: DAILY_NUDGE, time, key: item.id },
                {
                  onSuccess: () => {
                    setEditing(false)
                  },
                },
              )
            }}
          >
            Save
          </Button>
          <Button
            style={quiet}
            onClick={() => {
              setEditing(false)
            }}
          >
            Cancel
          </Button>
        </span>
      ) : (
        <span>
          <Button
            style={quiet}
            aria-label={`Change time for ${item.title}`}
            onClick={() => {
              setTimeText(rule.time ?? '')
              setEditing(true)
            }}
          >
            Change time
          </Button>
        </span>
      )}
      <Refused error={timing.error} />
      {rule.lights.map((id) => (
        <BulbLine key={id} rule={rule} light={id} name={nameOf(id)} />
      ))}
    </div>
  )
}

/**
 * An item's red light, not yet set: a time and a colour bulb (one another rule holds shows taken),
 * then Set, which calls `nudges.setLight` from the click with the item's id as the goal's key and
 * shows core's line when it refuses.
 */
function SetLight({
  item,
  rules,
  onDone,
}: {
  item: DailyItem
  rules: DailyRules
  onDone: () => void
}) {
  const [time, setTimeText] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const setting = useRuleChange(setLight)
  const read = rules.lightsRead
  const colour = read.state === 'ready' ? read.all.filter((l) => l.kind === 'color') : []
  const taken = rules.takenFor(item.id)
  const why = rules.lock?.why ?? null
  return (
    <div data-red-light="new" style={panel}>
      <p style={secondary}>
        If it isn’t ticked by this time, the bulb turns red and stays red until it is.
      </p>
      <label style={{ ...buttons, gap: 6, fontSize: 12, color: 'var(--wb-text-secondary)' }}>
        By
        <input
          type="time"
          aria-label={`Time for ${item.title}`}
          value={time}
          style={{ ...field, padding: '4px 8px' }}
          onChange={(e) => {
            setTimeText(e.currentTarget.value)
          }}
        />
      </label>
      {read.state === 'loading' && <p style={muted}>Reading the bulbs…</p>}
      {read.state === 'failed' && <p style={muted}>The lights portal can’t list its bulbs.</p>}
      {read.state === 'ready' && colour.length === 0 && (
        <p style={muted}>No bulb here can show red.</p>
      )}
      {colour.length > 0 && (
        <div role="group" aria-label="Bulb" style={{ ...buttons, gap: 6 }}>
          {colour.map((l) => {
            const held = taken.has(l.id)
            const on = picked === l.id
            return (
              <Button
                key={l.id}
                data-light={l.id}
                aria-pressed={on}
                disabled={held}
                title={held ? 'Another rule holds this bulb.' : undefined}
                style={{
                  ...chip(on),
                  ...(on ? { borderColor: 'var(--wb-tone-info)' } : {}),
                  ...(held ? { opacity: 0.55 } : {}),
                }}
                onClick={() => {
                  setPicked(on ? null : l.id)
                }}
              >
                {l.room === null ? l.label : `${l.label} · ${l.room}`}
                {held && ' · taken'}
              </Button>
            )
          })}
        </div>
      )}
      {why === 'ask' && (
        <p style={muted} data-allows-lock="">
          Setting it also lets the lights portal hold a light red without asking.
        </p>
      )}
      {why !== null && why !== 'ask' && <p style={lockLine}>{LOCK_LINE[why]}</p>}
      <span style={{ ...buttons, gap: 6 }}>
        <Button
          variant="primary"
          disabled={time === '' || picked === null || setting.isPending}
          onClick={() => {
            if (picked === null) return
            setting.mutate(
              {
                nudge: DAILY_NUDGE,
                key: item.id,
                title: item.title.slice(0, GOAL_TITLE_CHARS),
                time,
                light: picked,
              },
              { onSuccess: onDone },
            )
          }}
        >
          {setting.isPending ? 'Setting…' : 'Set'}
        </Button>
        <Button style={quiet} onClick={onDone}>
          Cancel
        </Button>
      </span>
      <Refused error={setting.error} />
    </div>
  )
}

/** A row's Red light, open in place: Set for an item with none, else its rule's controls. */
export function RedLightPanel({
  item,
  rules,
  onDone,
}: {
  item: DailyItem
  rules: DailyRules
  onDone: () => void
}) {
  const rule = rules.mine.get(item.id)
  return rule === undefined ? (
    <SetLight item={item} rules={rules} onDone={onDone} />
  ) : (
    <RuleControls item={item} rule={rule} rules={rules} />
  )
}
