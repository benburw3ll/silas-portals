// The rule builder (#1262, ADR-0068 decisions 3 to 6): a panel under the row that opened it, for
// that light, room or zone, in three parts. When: a time and days, sunrise or sunset, this room
// turned on or off, a Hue motion sensor or button, or another portal's event from those that are
// on (core's automations.eventsFor), by what it says. Only if: dark out, between two times, some
// days, someone home or nobody (Presence's check), this light on or off (hue.isOn). Do: a
// routine (on or off, a brightness and colour, a theme or an animation, then off after a while
// or on an event) or a signal (a colour, steady, pulse or flash, until cleared, for a while or
// until an event). Under the parts, core's automations.checkOwn says the rule in one line and its
// dry run, saving nothing; Save calls automations.saveOwn, with `replaces` from a chip's Change.
// The starting points fill the parts in and save nothing; on a room, "Off after a while" sets
// the room's own timer (#1240) instead of a rule. No AI; every write is a click.
import { CoreError } from '@silas/sdk/client'
import { useAction, useCore, useQuery } from '@silas/sdk/react'
import { Button, Slider, useFocusRing } from '@silas/ui'
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { z } from 'zod'
import { ctRgb, hsRgb } from '../colour.ts'
import { dashboard, sensors, setRoomTimer } from '../contract.ts'
import { EFFECTS } from '../presets.ts'
import {
  DAYS,
  keyOf,
  NO_CONDITIONS,
  partsOf,
  span,
  specOf,
  startsFor,
  SWATCHES,
  titleOf,
  type Act,
  type Colour,
  type Day,
  type OnlyIf,
  type Parts,
  type RuleTarget,
  type Then,
  type When,
} from './rule-spec.ts'
import { muted, plain, rgb, warn } from './shared.tsx'
import { useThemes } from './themes.tsx'
import { keptWarning } from './timer.tsx'

/** An event a rule's When may name, as core's automations.eventsFor lists it. */
export const RuleEvent = z.object({
  topic: z.string(),
  portal: z.string(),
  portalName: z.string(),
  label: z.string().nullable(),
  description: z.string(),
  fields: z.array(z.string()),
})
export type RuleEvent = z.output<typeof RuleEvent>

const Events = z.object({ output: z.object({ events: z.array(RuleEvent) }) })
const CheckAnswer = z.object({
  problems: z.array(z.string()),
  summary: z.string().nullable(),
  on: z.boolean(),
  reason: z.string().nullable(),
  next: z.string().nullable(),
  fires: z.boolean().nullable(),
  verdict: z.string().nullable(),
  warnings: z.array(z.string()),
})
type CheckAnswer = z.output<typeof CheckAnswer>
const Checked = z.object({ output: CheckAnswer })
const Saved = z.object({
  output: z.object({ id: z.string(), on: z.boolean(), reason: z.string().nullable() }),
})

/** How long the parts rest before core is asked what they make. */
export const CHECK_DELAY_MS = 250

const failed = (err: unknown) =>
  err instanceof CoreError ? err.message : 'That didn’t work. Try again in a moment.'

const select: CSSProperties = {
  padding: '4px 6px',
  borderRadius: 'var(--wb-control-radius)',
  border: '1px solid var(--wb-control-border)',
  font: 'inherit',
  fontSize: 12,
  maxWidth: '100%',
}
const panel: CSSProperties = {
  marginTop: 6,
  padding: '8px 10px',
  borderRadius: 10,
  border: '1px solid var(--wb-control-border)',
  background: 'var(--wb-track)',
  fontSize: 12,
}
const heading: CSSProperties = { ...muted, fontWeight: 600, margin: '8px 0 4px' }
const line: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }

const DAY_LETTER: Record<Day, string> = {
  mon: 'M',
  tue: 'T',
  wed: 'W',
  thu: 'T',
  fri: 'F',
  sat: 'S',
  sun: 'S',
}
const DAY_NAME: Record<Day, string> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
}

const OFFSETS = [-60, -30, -15, 0, 15, 30, 60]
const LASTS = [5, 15, 30, 60, 120]
const TIMER_MINUTES = [15, 30, 45, 60, 90, 120, 180]
/** A menu's values with the one in use, which a rule made by Silas may hold, in order. */
const withNow = (values: readonly number[], now: number | null): readonly number[] =>
  now === null || values.includes(now) ? values : [...values, now].sort((a, b) => a - b)

const paint = (c: Colour) => ('ct' in c ? rgb(ctRgb(c.ct)) : rgb(hsRgb(c.hue, c.sat)))
const sameColour = (a: Colour | null, b: Colour) =>
  a !== null && JSON.stringify(a) === JSON.stringify(b)

/** A signal's key of its own, for a new rule: the same key again changes that signal. */
const newKey = (t: RuleTarget) => `rule-${t.kind}${t.id}-${Date.now().toString(36)}`.slice(0, 64)

/** Then encoded for a select: "none", "m:15", "e:<topic>". */
const thenValue = (t: Then) =>
  t.kind === 'none' ? 'none' : t.kind === 'minutes' ? `m:${String(t.minutes)}` : `e:${t.topic}`
const thenFrom = (v: string): Then =>
  v.startsWith('m:')
    ? { kind: 'minutes', minutes: Number(v.slice(2)) }
    : v.startsWith('e:')
      ? { kind: 'event', topic: v.slice(2) }
      : { kind: 'none' }

const routineDefault: Act = {
  kind: 'routine',
  on: true,
  bri: 100,
  colour: null,
  theme: null,
  effect: null,
  then: { kind: 'none' },
}

export interface BuilderRule {
  id: string
  title: string
  spec: Record<string, unknown>
}

export function RuleBuilder(props: {
  target: RuleTarget
  /** "Den", "Desk lamp", "every light". */
  name: string
  /** A Room (not a zone): its own timer is a starting point. */
  isRoom: boolean
  /** The room's own timer, if it has one: a new length keeps its warning as the owner set it. */
  timer?: { warnMinutes: number } | null | undefined
  rule: BuilderRule | null
  onClose: () => void
  onSaved: () => void
}) {
  const { target, rule } = props
  const client = useCore()
  const themes = useThemes()
  const motion = useQuery(sensors, { kind: 'motion' })
  const buttons = useQuery(sensors, { kind: 'button' })
  const timer = useAction(setRoomTimer, { invalidates: [dashboard] })
  const [events, setEvents] = useState<readonly RuleEvent[] | null>(null)
  useEffect(() => {
    let live = true
    client.request('POST', '/v1/actions/automations.eventsFor', Events, { body: {} }).then(
      (v) => {
        if (live) setEvents(v.output.events)
      },
      () => {
        // No list (an older core): another portal's event can't be picked here.
        if (live) setEvents([])
      },
    )
    return () => {
      live = false
    }
  }, [client])
  const others = (events ?? []).filter((e) => e.portal !== 'hue')
  const topics = new Set((events ?? []).map((e) => e.topic))
  const presence = (events ?? []).some((e) => e.portal === 'presence')
  const words = (topic: string) => {
    const e = events?.find((x) => x.topic === topic)
    // A label reads after "When"; a description is cut to the same clause.
    return e === undefined
      ? topic
      : (e.label ?? e.description.replace(/^Sent (?:once )?when /, '').replace(/\.$/, ''))
  }
  const look = (kind: 'theme' | 'effect', id: string) =>
    (kind === 'theme'
      ? themes.find((t) => t.id === id)?.name
      : EFFECTS.find((e) => e.id === id)?.name) ?? id
  const fromRule = rule === null ? null : partsOf(rule.spec, target)
  const [parts, setParts] = useState<Parts>(
    () =>
      fromRule ?? {
        when: { kind: 'time', at: '07:00', days: [] },
        only: NO_CONDITIONS,
        act: routineDefault,
      },
  )
  const [key] = useState(() => (rule === null ? null : keyOf(rule.spec)) ?? newKey(target))
  const [title, setTitle] = useState<string | null>(rule?.title ?? null)
  // The answer with the spec it is for: a changed spec has none until core answers again.
  const [checked, setChecked] = useState<{ spec: string; answer: CheckAnswer } | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [savedOff, setSavedOff] = useState<string | null>(null)
  const shownTitle = title ?? titleOf(parts, words, look)
  const spec = specOf(parts, target, key)
  const specJson = spec === null ? null : JSON.stringify(spec)
  const replaces = rule?.id
  const check = checked !== null && checked.spec === specJson ? checked.answer : null
  useEffect(() => {
    if (specJson === null) return
    let live = true
    const timer = setTimeout(() => {
      const body = {
        spec: JSON.parse(specJson) as unknown,
        ...(replaces === undefined ? {} : { replaces }),
      }
      client.request('POST', '/v1/actions/automations.checkOwn', Checked, { body }).then(
        (v) => {
          if (live) setChecked({ spec: specJson, answer: v.output })
        },
        (err: unknown) => {
          if (live) setError(failed(err))
        },
      )
    }, CHECK_DELAY_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [client, specJson, replaces])

  const change = (next: Partial<Parts>) => {
    setError(null)
    setParts((p) => ({ ...p, ...next }))
  }
  const motionFirst = motion.data?.choices[0]?.id ?? null
  const starts =
    rule === null
      ? startsFor({ target, isRoom: props.isRoom, topics, motionSensor: motionFirst })
      : []

  const save = () => {
    setSaving(true)
    setError(null)
    if (parts.act.kind === 'timer') {
      timer.mutate(
        {
          room: target.id,
          offAfterMinutes: parts.act.minutes,
          ...keptWarning(props.timer, parts.act.minutes),
        },
        {
          onSuccess: () => {
            props.onSaved()
            props.onClose()
          },
          onError: (err) => {
            setError(err.message)
          },
          onSettled: () => {
            setSaving(false)
          },
        },
      )
      return
    }
    const body = {
      title: shownTitle.trim(),
      spec,
      ...(replaces === undefined ? {} : { replaces }),
    }
    client.request('POST', '/v1/actions/automations.saveOwn', Saved, { body }).then(
      (v) => {
        setSaving(false)
        props.onSaved()
        // Saved off (a light action set to Ask, say): say why before the panel goes.
        if (v.output.on) props.onClose()
        else setSavedOff(v.output.reason ?? 'It is off.')
      },
      (err: unknown) => {
        setSaving(false)
        setError(failed(err))
      },
    )
  }

  const blocked =
    saving ||
    savedOff !== null ||
    (spec !== null && (check === null || check.problems.length > 0 || shownTitle.trim() === ''))

  return (
    <div
      role="group"
      aria-label={rule === null ? `New rule for ${props.name}` : `Change ${rule.title}`}
      style={panel}
    >
      <div style={{ ...line, justifyContent: 'space-between' }}>
        <span style={{ fontWeight: 600 }}>
          {savedOff !== null
            ? shownTitle.trim()
            : rule === null
              ? `New rule for ${props.name}`
              : 'Change rule'}
        </span>
        <button
          type="button"
          aria-label="Close the rule builder"
          onClick={props.onClose}
          style={{ ...plain, padding: '0 4px', color: 'var(--wb-text-secondary)' }}
        >
          ×
        </button>
      </div>
      {rule !== null && fromRule === null && (
        <p style={{ ...muted, margin: '4px 0 0' }}>
          Made another way: its parts start fresh here, and Save replaces it.
        </p>
      )}
      {starts.length > 0 && (
        <>
          <div style={heading}>STARTING POINTS</div>
          <div role="group" aria-label="Starting points" style={{ ...line, gap: 4 }}>
            {starts.map((s) => (
              <Button
                key={s.id}
                onClick={() => {
                  setTitle(null)
                  setParts(s.parts)
                }}
              >
                {s.label}
              </Button>
            ))}
          </div>
        </>
      )}
      {parts.act.kind !== 'timer' && (
        <>
          <div style={heading}>WHEN</div>
          <WhenPart
            when={parts.when}
            target={target}
            name={props.name}
            others={others}
            motion={motion.data?.choices ?? []}
            buttons={buttons.data?.choices ?? []}
            onChange={(when) => {
              change({ when })
            }}
          />
          <div style={heading}>ONLY IF</div>
          <OnlyIfPart
            only={parts.only}
            name={props.name}
            presence={presence}
            onChange={(only) => {
              change({ only })
            }}
          />
        </>
      )}
      <div style={heading}>DO</div>
      <DoPart
        act={parts.act}
        room={target.kind === 'room'}
        others={others}
        themes={themes.map((t) => [t.id, t.name] as const)}
        onChange={(act) => {
          change({ act })
        }}
      />
      {parts.act.kind !== 'timer' && (
        <label style={{ ...line, marginTop: 8 }}>
          <span style={muted}>Name</span>
          <input
            value={shownTitle}
            maxLength={100}
            onChange={(e) => {
              setTitle(e.currentTarget.value)
            }}
            style={{ ...select, flex: 1, minWidth: 0 }}
          />
        </label>
      )}
      <div aria-live="polite" style={{ marginTop: 8 }}>
        {parts.act.kind === 'timer' ? (
          <p style={{ ...muted, margin: 0 }}>
            The room’s own timer, not a rule: off {span(parts.act.minutes)} after it comes on, with
            a warning before.
          </p>
        ) : check === null ? (
          <p style={{ ...muted, margin: 0 }}>Checking…</p>
        ) : (
          <>
            {check.summary !== null && <p style={{ margin: 0 }}>{check.summary}</p>}
            {/* A rule that saves off and wouldn't run: the off line below says why, once. */}
            {check.verdict !== null && (check.on || check.fires !== false) && (
              <p style={{ ...muted, margin: '2px 0 0' }}>Dry run: {check.verdict}</p>
            )}
            {check.problems.map((p) => (
              <p key={p} style={{ ...warn, margin: '2px 0 0' }}>
                {p}
              </p>
            ))}
            {check.warnings.map((w) => (
              <p key={w} style={{ ...muted, margin: '2px 0 0' }}>
                {w}
              </p>
            ))}
            {savedOff === null &&
              !check.on &&
              check.problems.length === 0 &&
              check.reason !== null && (
                <p style={{ ...muted, margin: '2px 0 0' }}>Saves off: {check.reason}</p>
              )}
          </>
        )}
      </div>
      {savedOff !== null && (
        <p style={{ ...muted, margin: '6px 0 0' }}>Saved, and off: {savedOff}</p>
      )}
      {error !== null && (
        <p role="alert" style={{ ...warn, margin: '6px 0 0' }}>
          {error}
        </p>
      )}
      <div style={{ ...line, marginTop: 8 }}>
        {savedOff === null ? (
          <>
            <Button disabled={blocked} onClick={save}>
              Save
            </Button>
            <Button onClick={props.onClose}>Cancel</Button>
          </>
        ) : (
          <Button onClick={props.onClose}>Done</Button>
        )}
      </div>
    </div>
  )
}

function Days(props: { days: readonly Day[]; label: string; onChange: (days: Day[]) => void }) {
  return (
    <div role="group" aria-label={props.label} style={{ display: 'flex', gap: 2 }}>
      {DAYS.map((d) => {
        const on = props.days.includes(d)
        return (
          <button
            key={d}
            type="button"
            aria-pressed={on}
            aria-label={DAY_NAME[d]}
            onClick={() => {
              props.onChange(
                on
                  ? props.days.filter((x) => x !== d)
                  : DAYS.filter((x) => x === d || props.days.includes(x)),
              )
            }}
            style={{
              ...plain,
              width: 20,
              height: 20,
              borderRadius: 10,
              textAlign: 'center',
              fontSize: 10,
              lineHeight: '20px',
              border: '1px solid var(--wb-control-border)',
              color: on ? 'var(--wb-text)' : 'var(--wb-text-muted)',
              fontWeight: on ? 700 : 400,
            }}
          >
            {DAY_LETTER[d]}
          </button>
        )
      })}
    </div>
  )
}

function EventSelect(props: {
  label: string
  value: string
  others: readonly RuleEvent[]
  onChange: (topic: string) => void
}) {
  const portals = [...new Set(props.others.map((e) => e.portalName))]
  return (
    <select
      aria-label={props.label}
      value={props.value}
      onChange={(e) => {
        props.onChange(e.currentTarget.value)
      }}
      style={select}
    >
      {portals.map((p) => (
        <optgroup key={p} label={p}>
          {props.others
            .filter((e) => e.portalName === p)
            .map((e) => (
              <option key={e.topic} value={e.topic} title={e.description}>
                {e.label ?? e.description}
              </option>
            ))}
        </optgroup>
      ))}
    </select>
  )
}

/**
 * An event in a few words after "Until": its label, else the first clause of its description
 * without "Sent when". Descriptions are written for Silas, often two sentences; the option's
 * title keeps the whole of it.
 */
function untilWords(e: RuleEvent): string {
  if (e.label !== null) return e.label
  const rest = e.description.replace(/^Sent (?:once )?when /, '')
  return (rest.split(/[,.] /)[0] ?? rest).replace(/\.$/, '')
}

type WhenKind = When['kind']

function WhenPart(props: {
  when: When
  target: RuleTarget
  name: string
  others: readonly RuleEvent[]
  motion: readonly { id: string; label: string }[]
  buttons: readonly { id: string; label: string }[]
  onChange: (w: When) => void
}) {
  const { when: w, others } = props
  const kinds: [WhenKind, string][] = [
    ['time', 'At a time'],
    ['sun', 'At sunrise or sunset'],
    ...(props.target.kind === 'room' && props.target.id !== '0'
      ? [['switched', `When ${props.name} is turned on or off`] as [WhenKind, string]]
      : []),
    ...(props.motion.length > 0 ? [['motion', 'On motion'] as [WhenKind, string]] : []),
    ...(props.buttons.length > 0 ? [['button', 'On a button'] as [WhenKind, string]] : []),
    ...(others.length > 0 ? [['event', 'On another portal’s event'] as [WhenKind, string]] : []),
  ]
  const fresh = (k: WhenKind): When => {
    switch (k) {
      case 'time':
        return { kind: 'time', at: '07:00', days: [] }
      case 'sun':
        return { kind: 'sun', sun: 'sunset', offset: 0 }
      case 'switched':
        return { kind: 'switched', on: true }
      case 'motion':
        return { kind: 'motion', sensor: props.motion[0]?.id ?? '' }
      case 'button':
        return { kind: 'button', sensor: props.buttons[0]?.id ?? '' }
      case 'event':
        return { kind: 'event', topic: others[0]?.topic ?? '' }
    }
  }
  let detail: ReactNode
  if (w.kind === 'time') {
    detail = (
      <>
        <input
          type="time"
          aria-label="Time"
          value={w.at}
          onChange={(e) => {
            if (e.currentTarget.value !== '') props.onChange({ ...w, at: e.currentTarget.value })
          }}
          style={select}
        />
        <Days
          days={w.days}
          label="Days (none: every day)"
          onChange={(days) => {
            props.onChange({ ...w, days })
          }}
        />
      </>
    )
  } else if (w.kind === 'sun') {
    detail = (
      <>
        <select
          aria-label="Sunrise or sunset"
          value={w.sun}
          onChange={(e) => {
            props.onChange({
              ...w,
              sun: e.currentTarget.value === 'sunrise' ? 'sunrise' : 'sunset',
            })
          }}
          style={select}
        >
          <option value="sunset">Sunset</option>
          <option value="sunrise">Sunrise</option>
        </select>
        <select
          aria-label="Before or after"
          value={String(w.offset)}
          onChange={(e) => {
            props.onChange({ ...w, offset: Number(e.currentTarget.value) })
          }}
          style={select}
        >
          {withNow(OFFSETS, w.offset).map((m) => (
            <option key={m} value={String(m)}>
              {m === 0 ? 'At it' : m < 0 ? `${span(-m)} before` : `${span(m)} after`}
            </option>
          ))}
        </select>
      </>
    )
  } else if (w.kind === 'switched') {
    detail = (
      <select
        aria-label="Turned on or off"
        value={w.on ? 'on' : 'off'}
        onChange={(e) => {
          props.onChange({ kind: 'switched', on: e.currentTarget.value === 'on' })
        }}
        style={select}
      >
        <option value="on">Turned on</option>
        <option value="off">Turned off</option>
      </select>
    )
  } else if (w.kind === 'motion' || w.kind === 'button') {
    const list = w.kind === 'motion' ? props.motion : props.buttons
    detail = (
      <select
        aria-label={w.kind === 'motion' ? 'Motion sensor' : 'Button'}
        value={w.sensor}
        onChange={(e) => {
          props.onChange({ ...w, sensor: e.currentTarget.value })
        }}
        style={select}
      >
        {list.map((s) => (
          <option key={s.id} value={s.id}>
            {s.label}
          </option>
        ))}
      </select>
    )
  } else {
    const picked = others.find((e) => e.topic === w.topic)
    detail = (
      <>
        <EventSelect
          label="Event"
          value={w.topic}
          others={others}
          onChange={(topic) => {
            props.onChange({ kind: 'event', topic })
          }}
        />
        {picked !== undefined && (
          <span style={{ ...muted, flexBasis: '100%' }}>{picked.description}</span>
        )}
      </>
    )
  }
  return (
    <div style={line}>
      <select
        aria-label="When"
        value={w.kind}
        onChange={(e) => {
          props.onChange(fresh(e.currentTarget.value as WhenKind))
        }}
        style={select}
      >
        {kinds.map(([k, words]) => (
          <option key={k} value={k}>
            {words}
          </option>
        ))}
      </select>
      {detail}
    </div>
  )
}

function OnlyIfPart(props: {
  only: OnlyIf
  name: string
  presence: boolean
  onChange: (o: OnlyIf) => void
}) {
  const { only: o } = props
  const set = (next: Partial<OnlyIf>) => {
    props.onChange({ ...o, ...next })
  }
  return (
    <div style={{ display: 'grid', gap: 4 }}>
      <label style={line}>
        <input
          type="checkbox"
          checked={o.dark}
          onChange={(e) => {
            set({ dark: e.currentTarget.checked })
          }}
        />
        Dark out
      </label>
      <div style={line}>
        <label style={line}>
          <input
            type="checkbox"
            checked={o.between !== null}
            onChange={(e) => {
              set({ between: e.currentTarget.checked ? ['22:00', '06:00'] : null })
            }}
          />
          Between
        </label>
        {o.between !== null && (
          <>
            <input
              type="time"
              aria-label="From"
              value={o.between[0]}
              onChange={(e) => {
                if (o.between !== null && e.currentTarget.value !== '') {
                  set({ between: [e.currentTarget.value, o.between[1]] })
                }
              }}
              style={select}
            />
            <input
              type="time"
              aria-label="To"
              value={o.between[1]}
              onChange={(e) => {
                if (o.between !== null && e.currentTarget.value !== '') {
                  set({ between: [o.between[0], e.currentTarget.value] })
                }
              }}
              style={select}
            />
          </>
        )}
      </div>
      <div style={line}>
        <label style={line}>
          <input
            type="checkbox"
            checked={o.days !== null}
            onChange={(e) => {
              set({ days: e.currentTarget.checked ? ['sat', 'sun'] : null })
            }}
          />
          On some days
        </label>
        {o.days !== null && (
          <Days
            days={o.days}
            label="Only on"
            onChange={(days) => {
              set({ days })
            }}
          />
        )}
      </div>
      {props.presence && (
        <select
          aria-label="Home or away"
          value={o.home === null ? '' : o.home ? 'home' : 'away'}
          onChange={(e) => {
            const v = e.currentTarget.value
            set({ home: v === '' ? null : v === 'home' })
          }}
          style={select}
        >
          <option value="">Home or not</option>
          <option value="home">Someone is home</option>
          <option value="away">Nobody is home</option>
        </select>
      )}
      <select
        aria-label={`${props.name} on or off`}
        value={o.state === null ? '' : o.state ? 'on' : 'off'}
        onChange={(e) => {
          const v = e.currentTarget.value
          set({ state: v === '' ? null : v === 'on' })
        }}
        style={select}
      >
        <option value="">On or off</option>
        <option value="on">While {props.name} is on</option>
        <option value="off">While {props.name} is off</option>
      </select>
    </div>
  )
}

function Swatches(props: {
  value: Colour | null
  none: boolean
  onChange: (c: Colour | null) => void
}) {
  const ring = useFocusRing()
  return (
    <div role="group" aria-label="Colour" style={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
      {props.none && (
        <button
          type="button"
          aria-pressed={props.value === null}
          onClick={() => {
            props.onChange(null)
          }}
          style={{
            ...plain,
            fontSize: 11,
            padding: '0 6px',
            border: '1px solid var(--wb-control-border)',
            borderRadius: 9,
          }}
        >
          As it was
        </button>
      )}
      {SWATCHES.map(([name, c]) => (
        <button
          key={name}
          type="button"
          title={name}
          aria-label={name}
          aria-pressed={sameColour(props.value, c)}
          onClick={() => {
            props.onChange(c)
          }}
          {...ring.focus}
          style={{
            ...plain,
            width: 18,
            height: 18,
            borderRadius: 9,
            background: paint(c),
            border: sameColour(props.value, c)
              ? '2px solid var(--wb-text)'
              : '1px solid var(--wb-control-border)',
            ...ring.ring,
          }}
        />
      ))}
    </div>
  )
}

function DoPart(props: {
  act: Act
  room: boolean
  others: readonly RuleEvent[]
  themes: readonly (readonly [string, string])[]
  onChange: (a: Act) => void
}) {
  const { act: a } = props
  if (a.kind === 'timer') {
    return (
      <label style={line}>
        <span style={muted}>Turns off after</span>
        <select
          aria-label="Turns off after"
          value={String(a.minutes)}
          onChange={(e) => {
            props.onChange({ kind: 'timer', minutes: Number(e.currentTarget.value) })
          }}
          style={select}
        >
          {TIMER_MINUTES.map((m) => (
            <option key={m} value={String(m)}>
              {span(m)}
            </option>
          ))}
        </select>
      </label>
    )
  }
  const portals = [...new Set(props.others.map((e) => e.portalName))]
  // Another portal's events under its name, as the When side lists them, each in a few words.
  const thenOptions = (verb: string, none: string, now: Then) => (
    <>
      <option value="none">{none}</option>
      {withNow(LASTS, now.kind === 'minutes' ? now.minutes : null).map((m) => (
        <option key={m} value={`m:${String(m)}`}>
          {verb} {span(m)}
        </option>
      ))}
      {portals.map((p) => (
        <optgroup key={p} label={p}>
          {props.others
            .filter((e) => e.portalName === p)
            .map((e) => (
              <option key={e.topic} value={`e:${e.topic}`} title={e.description}>
                Until {untilWords(e)}
              </option>
            ))}
        </optgroup>
      ))}
    </>
  )
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <div role="group" aria-label="Routine or signal" style={{ ...line, gap: 4 }}>
        <Button
          aria-pressed={a.kind === 'routine'}
          onClick={() => {
            if (a.kind !== 'routine') props.onChange(routineDefault)
          }}
        >
          Routine
        </Button>
        <Button
          aria-pressed={a.kind === 'signal'}
          onClick={() => {
            if (a.kind !== 'signal') {
              props.onChange({
                kind: 'signal',
                colour: { hue: 43690, sat: 254 },
                show: 'steady',
                until: { kind: 'none' },
              })
            }
          }}
        >
          Signal
        </Button>
      </div>
      {a.kind === 'signal' ? (
        <>
          <Swatches
            value={a.colour}
            none={false}
            onChange={(c) => {
              if (c !== null) props.onChange({ ...a, colour: c })
            }}
          />
          <div style={line}>
            <select
              aria-label="Show"
              value={a.show}
              onChange={(e) => {
                const v = e.currentTarget.value
                props.onChange({ ...a, show: v === 'pulse' || v === 'flash' ? v : 'steady' })
              }}
              style={select}
            >
              <option value="steady">Steady</option>
              <option value="pulse">Pulse</option>
              <option value="flash">Flash</option>
            </select>
            <select
              aria-label="Until"
              value={thenValue(a.until)}
              onChange={(e) => {
                props.onChange({ ...a, until: thenFrom(e.currentTarget.value) })
              }}
              style={select}
            >
              {thenOptions('For', 'Until cleared', a.until)}
            </select>
          </div>
        </>
      ) : (
        <>
          <div style={line}>
            <select
              aria-label="On or off"
              value={a.on ? 'on' : 'off'}
              onChange={(e) => {
                props.onChange({ ...a, on: e.currentTarget.value === 'on' })
              }}
              style={select}
            >
              <option value="on">Turn on</option>
              <option value="off">Turn off</option>
            </select>
            {a.on && props.room && (
              <select
                aria-label="Look"
                value={
                  a.effect !== null
                    ? `effect:${a.effect}`
                    : a.theme !== null
                      ? `theme:${a.theme}`
                      : 'colour'
                }
                onChange={(e) => {
                  const v = e.currentTarget.value
                  props.onChange({
                    ...a,
                    theme: v.startsWith('theme:') ? v.slice(6) : null,
                    effect: v.startsWith('effect:') ? v.slice(7) : null,
                  })
                }}
                style={select}
              >
                <option value="colour">A colour or white</option>
                <optgroup label="Themes">
                  {props.themes.map(([id, name]) => (
                    <option key={id} value={`theme:${id}`}>
                      {name}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Animations">
                  {EFFECTS.filter((e) => !e.needsTheme).map((e) => (
                    <option key={e.id} value={`effect:${e.id}`}>
                      {e.name}
                    </option>
                  ))}
                </optgroup>
              </select>
            )}
          </div>
          {a.on && a.theme === null && a.effect === null && (
            <>
              <Swatches
                value={a.colour}
                none
                onChange={(colour) => {
                  props.onChange({ ...a, colour })
                }}
              />
              <label style={line}>
                <span style={muted}>{a.bri}%</span>
                <span style={{ flex: 1 }}>
                  <Slider
                    label="Brightness"
                    min={1}
                    max={100}
                    step={1}
                    value={a.bri}
                    onChange={(bri) => {
                      props.onChange({ ...a, bri })
                    }}
                  />
                </span>
              </label>
            </>
          )}
          {a.on && (
            <select
              aria-label="Then"
              value={thenValue(a.then)}
              onChange={(e) => {
                props.onChange({ ...a, then: thenFrom(e.currentTarget.value) })
              }}
              style={select}
            >
              {thenOptions('Off after', 'Stays on', a.then)}
            </select>
          )}
        </>
      )}
    </div>
  )
}
