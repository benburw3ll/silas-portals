// Light rules on the Lights body (#1260, #1262; ADR-0068 decisions 3 and 4). Each room, zone and
// light row shows the owner's light rules that reach it as chips, read from core's
// automations.ownFor on mount and again on hue.updated (at most every 30 seconds), muted while
// off; a room's own timer (#1240) is a chip too. A click on a chip opens its detail: the rule in
// words, its next run, Switch off or on, Change (the rule builder, builder.tsx) and Delete, which
// asks once more in place. `+ Rule` on an opened room and on each of its lights opens the
// builder for it. A light the Red Light game holds shows a red chip that opens the game's tab; a
// light or room showing a signal shows its colour with Clear. Core's owner actions and
// hue.clearSignal run only from click handlers, never on mount or from an effect, and every name
// is rendered as text. Nothing shows as a rule that isn't one of core's light rules: the owner's
// own, made here or by asking Silas.
import { CoreError } from '@silas/sdk/client'
import { useAction, useCore, useEvent, useOwner } from '@silas/sdk/react'
import { Button, useFocusRing, useOpenPortal } from '@silas/ui'
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { z } from 'zod'
import { ctRgb, hsRgb } from '../colour.ts'
import {
  clearSignal,
  dashboard,
  setRoomTimer,
  updated,
  type Light,
  type Room,
} from '../contract.ts'
import { RuleBuilder } from './builder.tsx'
import { span, type RuleTarget } from './rule-spec.ts'
import { muted, plain, rgb, warn, type Dashboard } from './shared.tsx'

export type { RuleTarget } from './rule-spec.ts'

/** One of the owner's light rules, as core's automations.ownFor lists it. */
export const LightRule = z.object({
  id: z.string(),
  title: z.string(),
  summary: z.string(),
  on: z.boolean(),
  reason: z.string().nullable(),
  next: z.string().nullable(),
  spec: z.record(z.string(), z.unknown()),
})
export type LightRule = z.output<typeof LightRule>

const Listed = z.object({ output: z.object({ rules: z.array(LightRule) }) })
const Done = z.object({ output: z.unknown() })

/** How often hue.updated may read the rules again. */
export const RULES_REFRESH_MS = 30_000

type Signal = Dashboard['signals'][number]

const record = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}

/**
 * The rooms and lights a rule's calls name, from their inputs: `{ kind, id }` (hue.apply),
 * `{ target: { kind, id } }` (a signal), `{ room }`, or `{ roomId }` (hue.lightFor); every light
 * for hue.switchAll and hue.set's "all". A value the owner sets as a param names nothing here.
 */
export function targetsOf(spec: Record<string, unknown>): RuleTarget[] {
  const out = new Map<string, RuleTarget>()
  const add = (t: RuleTarget) => out.set(`${t.kind}:${t.id}`, t)
  const actions = Array.isArray(spec.actions) ? (spec.actions as unknown[]) : []
  for (const a of actions) {
    const { call, input } = record(a)
    if (typeof call !== 'string' || !call.startsWith('hue.')) continue
    const i = record(input)
    const t = typeof i.target === 'object' ? record(i.target) : i
    if (call === 'hue.switchAll' || (call === 'hue.set' && i.target === 'all')) {
      add({ kind: 'room', id: '0' })
    } else if ((t.kind === 'room' || t.kind === 'light') && typeof t.id === 'string') {
      add({ kind: t.kind, id: t.id })
    } else if (typeof i.room === 'string') {
      add({ kind: 'room', id: i.room })
    } else if (typeof i.roomId === 'string') {
      add({ kind: 'room', id: i.roomId })
    }
  }
  return [...out.values()]
}

const reaches = (rule: LightRule, t: RuleTarget) =>
  targetsOf(rule.spec).some((x) => x.kind === t.kind && x.id === t.id)

/** The builder open under a row: a new rule, or the rule a chip's Change opened. */
interface Building {
  where: string
  rule: LightRule | null
}

interface Rules {
  /** Null until core first answers (and while it has no list for this portal). */
  rules: readonly LightRule[] | null
  signals: readonly Signal[]
  /** Read the list again, after a change here. */
  reload: () => void
  /** The open chip, as `<where>/<chip>`; one at a time. */
  open: string | null
  setOpen: (key: string | null) => void
  building: Building | null
  setBuilding: (b: Building | null) => void
}

const RulesContext = createContext<Rules>({
  rules: null,
  signals: [],
  reload: () => undefined,
  open: null,
  setOpen: () => undefined,
  building: null,
  setBuilding: () => undefined,
})

export const useRules = (): Rules => useContext(RulesContext)

/** Reads the light rules for the rows under it, and keeps the open chip and builder. */
export function RulesProvider(props: { signals: readonly Signal[]; children: ReactNode }) {
  const client = useCore()
  const [rules, setRules] = useState<readonly LightRule[] | null>(null)
  const [round, setRound] = useState(0)
  const [open, setOpen] = useState<string | null>(null)
  const [building, setBuilding] = useState<Building | null>(null)
  const last = useRef(0)
  useEffect(() => {
    let live = true
    last.current = Date.now()
    client.request('POST', '/v1/actions/automations.ownFor', Listed, { body: {} }).then(
      (v) => {
        if (live) setRules(v.output.rules)
      },
      () => {
        // A failed read keeps the last list: a blip shouldn't take the chips away.
      },
    )
    return () => {
      live = false
    }
  }, [client, round])
  useEvent(updated, (_payload, info) => {
    if (info.retained || Date.now() - last.current < RULES_REFRESH_MS) return
    setRound((r) => r + 1)
  })
  const value = useMemo<Rules>(
    () => ({
      rules,
      signals: props.signals,
      reload: () => {
        setRound((r) => r + 1)
      },
      open,
      setOpen,
      building,
      setBuilding,
    }),
    [rules, props.signals, open, building],
  )
  return <RulesContext.Provider value={value}>{props.children}</RulesContext.Provider>
}

const chip: CSSProperties = {
  ...plain,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  maxWidth: '100%',
  padding: '1px 8px',
  borderRadius: 9,
  fontSize: 11,
  lineHeight: '16px',
  border: '1px solid var(--wb-control-border)',
  color: 'var(--wb-text-secondary)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const detail: CSSProperties = {
  marginTop: 4,
  padding: '6px 8px',
  borderRadius: 8,
  background: 'var(--wb-track)',
  fontSize: 12,
}

/** A signal's colour as the swatch paints it. */
const signalPaint = (s: Signal): string =>
  'ct' in s.colour ? rgb(ctRgb(s.colour.ct)) : rgb(hsRgb(s.colour.hue, s.colour.sat))

const failed = (err: unknown) =>
  err instanceof CoreError ? err.message : 'That didn’t work. Try again in a moment.'

/**
 * A row's chips: its rules, then a room's timer and signals, or a light's Red Light hold and
 * signal, then `+ Rule` when `add`; the builder under them while it is open here. Nothing when
 * it has none of them, so a plain row stays a row. With `panels` false the open chip's detail and
 * the builder are left to a RulePanels elsewhere (the studio's light tiles, too narrow for them).
 */
export function RuleChips(props: {
  target: RuleTarget
  room?: Room
  light?: Light
  add: boolean
  panels?: boolean
}) {
  const { rules, signals, open, setOpen, building, setBuilding } = useRules()
  const { target, room, light } = props
  const where = `${target.kind}:${target.id}`
  const mine = (rules ?? []).filter((r) => reaches(r, target))
  const shown = signals.filter((s) =>
    light === undefined
      ? s.target.kind === 'room' && s.target.id === target.id
      : s.showing.includes(target.id),
  )
  const game = light?.heldBy === 'game'
  const timer = room?.type === 'Room' ? room.timer : null
  const builder = building?.where === where ? building : null
  const name = room?.name ?? light?.name ?? ''
  if (
    mine.length === 0 &&
    shown.length === 0 &&
    !game &&
    timer === null &&
    !props.add &&
    builder === null
  ) {
    return null
  }
  const opened = open?.startsWith(`${where}/`) === true ? open.slice(where.length + 1) : null
  const toggle = (key: string) => {
    setOpen(opened === key ? null : `${where}/${key}`)
  }
  return (
    <div style={{ marginTop: 4 }}>
      <div
        role="group"
        aria-label={`${name} rules`}
        style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}
      >
        {game && <RedLightChip />}
        {shown.map((s) => (
          <SignalChip key={s.key} signal={s} />
        ))}
        {mine.map((r) => (
          <Chip
            key={r.id}
            label={r.title}
            off={!r.on}
            open={opened === r.id}
            onClick={() => {
              toggle(r.id)
            }}
          />
        ))}
        {timer !== null && (
          <Chip
            label={`Off after ${span(timer.offAfterMinutes)}`}
            off={false}
            open={opened === 'timer'}
            onClick={() => {
              toggle('timer')
            }}
          />
        )}
        {props.add && (
          <button
            type="button"
            aria-label={`New rule for ${name}`}
            aria-expanded={builder !== null && builder.rule === null}
            onClick={() => {
              setOpen(null)
              setBuilding(builder?.rule === null ? null : { where, rule: null })
            }}
            style={{ ...chip, borderStyle: 'dashed' }}
          >
            + Rule
          </button>
        )}
      </div>
      {props.panels !== false && <RulePanels target={target} room={room} light={light} />}
    </div>
  )
}

/** The open chip's detail, a room's timer, or the builder, for the row RuleChips names. */
export function RulePanels(props: {
  target: RuleTarget
  room?: Room | undefined
  light?: Light | undefined
}) {
  const { rules, open, setOpen, building, setBuilding, reload } = useRules()
  const { target, room, light } = props
  const where = `${target.kind}:${target.id}`
  const opened = open?.startsWith(`${where}/`) === true ? open.slice(where.length + 1) : null
  const rule = (rules ?? []).find((r) => r.id === opened && reaches(r, target))
  const timer = room?.type === 'Room' ? room.timer : null
  const builder = building?.where === where ? building : null
  const name = room?.name ?? light?.name ?? ''
  return (
    <>
      {rule !== undefined && (
        <RuleDetail
          key={rule.id}
          rule={rule}
          onChange={() => {
            setOpen(null)
            setBuilding({ where, rule })
          }}
          onDone={() => {
            setOpen(null)
          }}
        />
      )}
      {opened === 'timer' && room !== undefined && timer !== null && (
        <TimerDetail room={room} offAfter={timer.offAfterMinutes} warn={timer.warnMinutes} />
      )}
      {builder !== null && (
        <RuleBuilder
          key={builder.rule?.id ?? 'new'}
          target={target}
          name={name}
          isRoom={room?.type === 'Room'}
          timer={timer}
          rule={builder.rule}
          onClose={() => {
            setBuilding(null)
          }}
          onSaved={reload}
        />
      )}
    </>
  )
}

function Chip(props: { label: string; off: boolean; open: boolean; onClick: () => void }) {
  const ring = useFocusRing()
  return (
    <button
      type="button"
      aria-expanded={props.open}
      aria-label={props.off ? `${props.label} (off)` : props.label}
      title={props.label}
      onClick={props.onClick}
      {...ring.focus}
      style={{
        ...chip,
        opacity: props.off ? 0.55 : 1,
        borderColor: props.open ? 'var(--wb-text-secondary)' : 'var(--wb-control-border)',
        ...ring.ring,
      }}
    >
      {props.label}
    </button>
  )
}

/** The game holds this light: a red chip that opens the Red Light tab where it can. */
function RedLightChip() {
  const open = useOpenPortal()
  const red: CSSProperties = {
    ...chip,
    color: 'var(--wb-tone-bad)',
    borderColor: 'var(--wb-tone-bad)',
  }
  if (open === null) return <span style={red}>Red Light</span>
  return (
    <button
      type="button"
      title="Open Red Light"
      onClick={() => {
        open('red-light')
      }}
      style={red}
    >
      Red Light
    </button>
  )
}

/** A signal on the light or room: its colour, and Clear, with why a Clear failed beside it. */
function SignalChip({ signal }: { signal: Signal }) {
  const clear = useAction(clearSignal, { invalidates: [dashboard] })
  return (
    <>
      <span style={{ ...chip, cursor: 'default', paddingRight: 2 }}>
        <span
          aria-hidden
          style={{
            width: 10,
            height: 10,
            borderRadius: 5,
            flex: 'none',
            background: signalPaint(signal),
          }}
        />
        Signal
        <button
          type="button"
          disabled={clear.isPending}
          aria-label="Clear the signal"
          onClick={() => {
            clear.mutate({ key: signal.key })
          }}
          style={{ ...plain, padding: '0 6px', fontWeight: 600, color: 'var(--wb-text)' }}
        >
          Clear
        </button>
      </span>
      {clear.error !== null && (
        <span role="alert" style={{ ...warn, alignSelf: 'center' }}>
          {clear.error.message}
        </span>
      )}
    </>
  )
}

/** An open rule chip: the rule in words, its next run, Switch, Change and Delete. */
function RuleDetail(props: { rule: LightRule; onChange: () => void; onDone: () => void }) {
  const { rule } = props
  const client = useCore()
  const owner = useOwner()
  const { reload } = useRules()
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = (action: string, body: object, after: () => void) => {
    setBusy(true)
    setError(null)
    client.request('POST', `/v1/actions/${action}`, Done, { body }).then(
      () => {
        setBusy(false)
        after()
        reload()
      },
      (err: unknown) => {
        setBusy(false)
        setError(failed(err))
      },
    )
  }
  const next =
    rule.next === null
      ? null
      : new Date(rule.next).toLocaleString('en-US', {
          weekday: 'short',
          hour: 'numeric',
          minute: '2-digit',
          ...(owner?.timeZone === undefined ? {} : { timeZone: owner.timeZone }),
        })
  return (
    <div role="group" aria-label={`Rule: ${rule.title}`} style={detail}>
      <div>{rule.summary}</div>
      {next !== null && <div style={muted}>Next: {next}</div>}
      {!rule.on && <div style={muted}>Off{rule.reason === null ? '' : `: ${rule.reason}`}</div>}
      <div
        style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 6 }}
      >
        <Button
          disabled={busy}
          onClick={() => {
            run('automations.switchOwn', { id: rule.id, on: !rule.on }, () => undefined)
          }}
        >
          {rule.on ? 'Switch off' : 'Switch on'}
        </Button>
        <Button disabled={busy} onClick={props.onChange}>
          Change
        </Button>
        {confirming ? (
          <>
            <span style={muted}>Delete this rule?</span>
            <Button
              disabled={busy}
              onClick={() => {
                run('automations.removeOwn', { id: rule.id }, props.onDone)
              }}
            >
              Yes, delete
            </Button>
            <Button
              onClick={() => {
                setConfirming(false)
              }}
            >
              Keep
            </Button>
          </>
        ) : (
          <Button
            disabled={busy}
            onClick={() => {
              setConfirming(true)
            }}
          >
            Delete
          </Button>
        )}
      </div>
      {error !== null && (
        <p role="alert" style={{ ...warn, margin: '4px 0 0' }}>
          {error}
        </p>
      )}
    </div>
  )
}

/** An open timer chip: what it does, and Remove. */
function TimerDetail(props: { room: Room; offAfter: number; warn: number }) {
  const save = useAction(setRoomTimer, { invalidates: [dashboard] })
  return (
    <div role="group" aria-label={`${props.room.name} timer`} style={detail}>
      <div>
        Turns off {span(props.offAfter)} after it comes on
        {props.warn > 0 ? `, with a warning ${span(props.warn)} before` : ''}.
      </div>
      <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
        <Button
          disabled={save.isPending}
          onClick={() => {
            save.mutate({ room: props.room.id, offAfterMinutes: null })
          }}
        >
          Remove
        </Button>
      </div>
      {save.error !== null && (
        <p role="alert" style={{ ...warn, margin: '4px 0 0' }}>
          {save.error.message}
        </p>
      )}
    </div>
  )
}

/**
 * Rules for every light, or that name no row, on one line under the rows, with the builder's
 * Change for them; nothing when there are none.
 */
export function EveryLightRules(props: { rooms: readonly Room[]; style?: CSSProperties }) {
  const { rules, open, setOpen, building, setBuilding, reload } = useRules()
  const ids = new Set(props.rooms.map((r) => r.id))
  const lights = new Set(props.rooms.flatMap((r) => r.lights.map((l) => l.id)))
  const rest = (rules ?? []).filter((r) =>
    targetsOf(r.spec).every((x) =>
      x.kind === 'room' ? x.id === '0' || !ids.has(x.id) : !lights.has(x.id),
    ),
  )
  const where = 'room:0'
  const builder = building?.where === where ? building : null
  if (rest.length === 0 && builder === null) return null
  const opened = open?.startsWith(`${where}/`) === true ? open.slice(where.length + 1) : null
  const rule = rest.find((r) => r.id === opened)
  return (
    <div
      style={{ padding: '8px 0 2px', borderTop: '1px solid var(--wb-card-border)', ...props.style }}
    >
      <div style={{ ...muted, fontWeight: 600, margin: '0 2px 2px' }}>EVERY LIGHT</div>
      <div
        role="group"
        aria-label="Every light rules"
        style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}
      >
        {rest.map((r) => (
          <Chip
            key={r.id}
            label={r.title}
            off={!r.on}
            open={opened === r.id}
            onClick={() => {
              setOpen(opened === r.id ? null : `${where}/${r.id}`)
            }}
          />
        ))}
      </div>
      {rule !== undefined && (
        <RuleDetail
          key={rule.id}
          rule={rule}
          onChange={() => {
            setOpen(null)
            setBuilding({ where, rule })
          }}
          onDone={() => {
            setOpen(null)
          }}
        />
      )}
      {builder !== null && (
        <RuleBuilder
          key={builder.rule?.id ?? 'new'}
          target={{ kind: 'room', id: '0' }}
          name="every light"
          isRoom={false}
          rule={builder.rule}
          onClose={() => {
            setBuilding(null)
          }}
          onSaved={reload}
        />
      )}
    </div>
  )
}
