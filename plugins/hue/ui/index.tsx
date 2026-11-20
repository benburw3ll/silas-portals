// The Lights widget (#356, docs/design/v1-screens.md section 2): one row per room or zone, in
// the dashboard's order, with a dot in its lights' colour, its name, its state in muted type, a
// thin brightness bar that is the control, and a switch. A click on the name opens what v0.1's
// card held under the row (its lights, scenes and the colour picker), one room at a time. The
// all-lights switch and the AI mood box sit folded at the bottom, so the resting widget is rows.
// It follows hue.updated live. `cards.rooms` is the Lights card for a glance slot (ADR-0032): a
// switch per room, the same hue.apply call as a row's switch.
import type { CoreError } from '@silas/sdk/client'
import { useAction, useConnection, useOwner, useQuery } from '@silas/sdk/react'
import {
  Button,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  Num,
  Slider,
  StaleBadge,
  Toggle,
  useSlotCard,
  WidgetFrame,
  type CompactLine,
} from '@silas/ui'
import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import type { z } from 'zod'
import { ctRgb, hsRgb } from '../colour.ts'
import { apply, dashboard, mood, updated, type Light, type Room } from '../contract.ts'
import { isSetupStep } from '../steps.ts'

type ApplyInput = z.input<(typeof apply)['input']>

const muted: CSSProperties = { color: 'var(--wb-text-muted)', fontSize: 11 }
const warn: CSSProperties = { ...muted, color: 'var(--wb-tone-warn-to)' }
const plain: CSSProperties = {
  all: 'unset',
  cursor: 'pointer',
  boxSizing: 'border-box',
}
const rgb = (c: readonly number[]) =>
  `rgb(${c.map((v) => String(Math.max(0, Math.min(255, Math.round(v))))).join(',')})`
/** One line, cut with an ellipsis. */
const cut: CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }

/**
 * A bare button's focus ring (#846): `plain` clears the browser's own, and an inline style can't
 * say :focus-visible, so the ring is state, on for keyboard focus only. Spread `ring` last.
 */
function useFocusRing(): {
  ring: CSSProperties
  focus: { onFocus: (e: FocusEvent<HTMLElement>) => void; onBlur: () => void }
} {
  const [on, setOn] = useState(false)
  return {
    ring: on ? { boxShadow: 'var(--wb-focus)' } : {},
    focus: {
      onFocus: (e) => {
        let keyboard = true
        try {
          keyboard = e.currentTarget.matches(':focus-visible')
        } catch {
          // A DOM that doesn't know :focus-visible: show the ring.
        }
        setOn(keyboard)
      },
      onBlur: () => {
        setOn(false)
      },
    },
  }
}

/** The time now, again every 30 seconds, so on-for times move on their own. */
function useNow(everyMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(new Date())
    }, everyMs)
    return () => {
      clearInterval(timer)
    }
  }, [everyMs])
  return now
}

/**
 * The on-for text: " · on 2h 5m", " · on 5m" under an hour, or " · on since 7:42 PM" in its first
 * minute; the time in the number face (#751).
 */
function onFor(since: string | null, now: Date, timeZone: string | undefined): ReactNode {
  if (since === null) return ''
  const t = new Date(since)
  const m = Math.floor((now.getTime() - t.getTime()) / 60_000)
  if (m < 1) {
    const at = t.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      ...(timeZone === undefined ? {} : { timeZone }),
    })
    return (
      <>
        {' · on since '}
        <Num>{at}</Num>
      </>
    )
  }
  const h = Math.floor(m / 60)
  return (
    <>
      {' · on '}
      <Num>{h === 0 ? `${String(m)}m` : `${String(h)}h ${String(m % 60)}m`}</Num>
    </>
  )
}

/** The whites a light can show, 153 to 500 mireds, as the colours the server paints them. */
const WHITES = Array.from({ length: 36 }, (_, i) => 153 + i * 10).map((ct) => ({
  ct,
  rgb: ctRgb(ct),
}))

const HUES: readonly (readonly [number, string])[] = [
  [15, 'Red'],
  [38, 'Orange'],
  [50, 'Amber'],
  [70, 'Yellow'],
  [165, 'Green'],
  [200, 'Cyan'],
  [260, 'Blue'],
  [290, 'Purple'],
  [340, 'Pink'],
  [361, 'Red'],
]

/** A light's "#rrggbb" in words: a white by its warmth, else the nearest hue's name. */
function colourName(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  const max = Math.max(r, g, b)
  if (max === 0) return 'Off'
  const k = 255 / max
  const clamp = (v: number) => Math.max(0, Math.min(255, v))
  // Near the white curve: say how warm it is (the server paints a white with ctRgb).
  let near = { ct: 0, d: Number.POSITIVE_INFINITY }
  for (const w of WHITES) {
    const d = Math.hypot(r * k - clamp(w.rgb[0]), g * k - clamp(w.rgb[1]), b * k - clamp(w.rgb[2]))
    if (d < near.d) near = { ct: w.ct, d }
  }
  if (near.d < 28) return near.ct >= 330 ? 'Warm white' : near.ct >= 220 ? 'White' : 'Cool white'
  const min = Math.min(r, g, b)
  const d = max - min
  if (d < 0.16 * max) return 'White'
  const h =
    max === r
      ? (((g - b) / d) * 60 + 360) % 360
      : max === g
        ? ((b - r) / d) * 60 + 120
        : ((r - g) / d) * 60 + 240
  return HUES.find(([to]) => h < to)?.[1] ?? 'Red'
}

/**
 * The row's state: "Warm white · 47%", "2 of 3 lights · Blue · 80% · on 1h 5m", or "Off"; its
 * numbers in the number face (#751).
 */
function stateLine(r: Room, since: ReactNode): ReactNode {
  if (!r.anyOn) return 'Off'
  const names = [...new Set(r.colors.map(colourName))]
  const colour = names.length === 0 ? 'On' : names.length === 1 ? (names[0] ?? 'On') : 'Mixed'
  const pct = r.bri === null ? null : `${String(Math.max(1, Math.round((r.bri / 254) * 100)))}%`
  return (
    <>
      {!r.allOn && (
        <>
          <Num>{r.lightsOn}</Num> of <Num>{r.lightsTotal}</Num>
          {' lights · '}
        </>
      )}
      {colour}
      {pct !== null && (
        <>
          {' · '}
          <Num>{pct}</Num>
        </>
      )}
      {since}
    </>
  )
}

/** The room's dot: its lights' own colours, grey when it's off. */
function dotStyle(r: Room): CSSProperties {
  const base: CSSProperties = { width: 22, height: 22, borderRadius: 11, flex: 'none' }
  if (!r.anyOn || r.colors.length === 0) return { ...base, background: 'var(--wb-chart-empty)' }
  const first = r.colors[0] ?? ''
  return {
    ...base,
    background:
      r.colors.length === 1
        ? `radial-gradient(circle at 35% 35%, ${rgb(hsRgb(0, 0))}, ${first} 60%)`
        : `linear-gradient(135deg, ${r.colors.slice(0, 4).join(', ')})`,
    boxShadow: `0 0 10px ${first}`,
  }
}

/**
 * The compact line (#295, docs/design/v1-screens.md): rooms on, and the brightest room that is
 * on with its level. The dot stays info, not good: the light's own colour is the state.
 */
function compactLine(
  data: z.output<typeof dashboard.output> | undefined,
  failed: boolean,
  offline: boolean,
): CompactLine {
  if (offline) {
    return { value: '--', state: COMPACT_STATE_TEXT.offline, tone: COMPACT_STATE_TONE.offline }
  }
  if (data === undefined) {
    return failed
      ? { value: '--', state: COMPACT_STATE_TEXT.failing, tone: COMPACT_STATE_TONE.failing }
      : { value: '--' }
  }
  // The dashboard carries the bridge's failure as words, not a code: a setup step is "not set
  // up" (#845), anything else "not answering".
  if (isSetupStep(data.error)) {
    return {
      value: '--',
      state: COMPACT_STATE_TEXT.needsSetup,
      tone: COMPACT_STATE_TONE.needsSetup,
    }
  }
  if (data.error !== null) {
    return { value: '--', state: COMPACT_STATE_TEXT.failing, tone: COMPACT_STATE_TONE.failing }
  }
  // Rooms only, as the header counts: a zone shares its lights with rooms.
  const rooms = data.rooms.filter((r) => r.type === 'Room')
  const on = rooms.filter((r) => r.anyOn)
  const value = `${String(on.length)} of ${String(rooms.length)}`
  let brightest: Room | undefined
  for (const r of on) {
    if (brightest === undefined || (r.bri ?? 0) > (brightest.bri ?? 0)) brightest = r
  }
  if (brightest === undefined) return { value, state: 'All off', tone: 'neutral' }
  if (brightest.bri === null) return { value, state: brightest.name, tone: 'info' }
  const pct = Math.max(1, Math.round((brightest.bri / 254) * 100))
  return { value, state: `${brightest.name} · ${String(pct)}%`, tone: 'info' }
}

/**
 * The status line: "Hue · 3 of 4 rooms on" or "Hue · All off" (rooms only, as the line); the
 * counts in the number face (#751).
 */
function statusLine(data: z.output<typeof dashboard.output> | undefined): ReactNode {
  if (data === undefined) return 'Hue · Connecting…'
  if (isSetupStep(data.error)) return `Hue · ${COMPACT_STATE_TEXT.needsSetup}`
  // No rooms come with a failing bridge, so "All off" would be wrong: say what the line says.
  if (data.error !== null) return `Hue · ${COMPACT_STATE_TEXT.failing}`
  const rooms = data.rooms.filter((r) => r.type === 'Room')
  const on = rooms.filter((r) => r.anyOn).length
  if (on === 0) return 'Hue · All off'
  return (
    <>
      Hue · <Num>{on}</Num> of <Num>{rooms.length}</Num> rooms on
    </>
  )
}

/** A line whose `backticked` parts are commands: each set as code, without the marks. */
function StepText({ text }: { text: string }) {
  return (
    <>
      {text.split('`').map((part, i) =>
        i % 2 === 1 ? (
          <code key={i} style={{ fontFamily: 'var(--wb-font-number)', color: 'var(--wb-text)' }}>
            {part}
          </code>
        ) : (
          part
        ),
      )}
    </>
  )
}

interface Target {
  kind: 'room' | 'light'
  id: string
}

export default function Widget() {
  const query = useQuery(dashboard, {}, { refreshOn: [updated] })
  const offline = useConnection() === 'offline'
  const change = useAction(apply, { invalidates: [dashboard] })
  const data = query.data
  // Only one room open at a time.
  const [openId, setOpenId] = useState<string | null>(null)
  const [moodOpen, setMoodOpen] = useState(false)
  const moodRing = useFocusRing()
  const set = (input: ApplyInput) => {
    change.mutate(input)
  }
  const anyOn = data?.rooms.some((r) => r.anyOn) ?? false
  // Never set up: the step is the whole body, with nothing to switch (#845).
  const setup = isSetupStep(data?.error)
  return (
    <WidgetFrame
      family="glass"
      title="Lights"
      width={340}
      compact={compactLine(data, query.error !== null, offline)}
      subtitle={statusLine(data)}
    >
      {query.error !== null && <p role="alert">{query.error.message}</p>}
      {data?.error != null && (
        <p role="alert" style={{ ...warn, ...(setup ? { fontSize: 12, margin: 0 } : {}) }}>
          <StepText text={data.error} />
        </p>
      )}
      {/* One line for one cause: a switch that failed for the reason above says nothing more. */}
      {change.error !== null && change.error.message !== data?.error && (
        <p role="alert" style={warn}>
          {change.error.message}
        </p>
      )}
      {data !== undefined && data.rooms.length > 0 && !setup && (
        <div
          // The bridge isn't answering: the rooms kept from its last answer are dimmed, so the
          // rows agree with the error line that these are old values.
          data-stale={data.error !== null ? '' : undefined}
          style={{
            background: 'var(--wb-card-bg)',
            border: '1px solid var(--wb-card-border)',
            borderRadius: 'var(--wb-card-radius)',
            padding: '2px 12px',
            opacity: data.error !== null ? 0.55 : undefined,
          }}
        >
          {data.rooms.map((r, i) => (
            <RoomRow
              key={r.id}
              room={r}
              first={i === 0}
              open={openId === r.id}
              onOpen={() => {
                setOpenId(openId === r.id ? null : r.id)
              }}
              set={set}
            />
          ))}
        </div>
      )}
      {data !== undefined && !setup && (
        <div style={{ marginTop: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 30 }}>
            <button
              type="button"
              aria-expanded={moodOpen}
              {...moodRing.focus}
              style={{
                ...plain,
                ...muted,
                flex: 1,
                minWidth: 0,
                fontWeight: 600,
                borderRadius: 6,
                ...moodRing.ring,
              }}
              onClick={() => {
                setMoodOpen(!moodOpen)
              }}
            >
              <span aria-hidden>{moodOpen ? '▾' : '▸'}</span> Describe a mood
            </button>
            <StaleBadge
              updatedAt={data.updatedAt == null ? null : new Date(data.updatedAt)}
              staleAfterMs={5 * 60_000}
              offline={offline}
            />
            <span style={muted}>All</span>
            <Toggle
              checked={anyOn}
              label="All lights"
              disabled={change.isPending}
              onChange={(on) => {
                set({ kind: 'room', id: '0', on })
              }}
            />
          </div>
          {moodOpen && <MoodBox />}
        </div>
      )}
    </WidgetFrame>
  )
}

function RoomRow(props: {
  room: Room
  first: boolean
  open: boolean
  onOpen: () => void
  set: (input: ApplyInput) => void
}) {
  const { room: r, set, open } = props
  const owner = useOwner()
  const now = useNow()
  const [picking, setPicking] = useState<Target | null>(null)
  const ring = useFocusRing()
  // The state under the name is the button's description: its label is the name alone.
  const stateId = useId()
  const pickLight =
    picking?.kind === 'light' ? r.lights.find((l) => l.id === picking.id) : undefined
  // The bulb the room's picker starts from.
  const colour = r.lights.filter((l) => l.kind === 'color' && l.reachable)
  const lead = colour.find((l) => l.on) ?? colour[0]
  return (
    <section
      aria-label={r.name}
      style={{
        padding: '10px 0',
        borderTop: props.first ? undefined : '1px solid var(--wb-card-border)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <span aria-hidden style={dotStyle(r)} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <button
            type="button"
            aria-expanded={open}
            aria-label={r.type === 'Zone' ? `${r.name} (zone)` : r.name}
            aria-describedby={stateId}
            title={open ? `Fold ${r.name}` : `Open ${r.name}`}
            onClick={props.onOpen}
            {...ring.focus}
            // The name and the state under it are one target as wide as the row, with a
            // chevron at its end that says it opens (#846).
            style={{
              ...plain,
              ...cut,
              display: 'block',
              position: 'relative',
              width: '100%',
              paddingRight: 18,
              borderRadius: 6,
              ...ring.ring,
            }}
          >
            <span
              style={{
                ...cut,
                display: 'block',
                fontSize: 14,
                fontWeight: 600,
                color: 'var(--wb-text)',
              }}
            >
              {r.name}
              {r.type === 'Zone' && <span style={{ ...muted, marginLeft: 6 }}>ZONE</span>}
            </span>
            <span id={stateId} style={{ ...muted, ...cut, display: 'block' }}>
              {stateLine(r, onFor(r.onSince, now, owner?.timeZone))}
            </span>
            <span
              aria-hidden
              style={{
                position: 'absolute',
                right: 2,
                top: 0,
                fontSize: 14,
                color: 'var(--wb-text-secondary)',
              }}
            >
              {open ? '▾' : '▸'}
            </span>
          </button>
          <BrightnessBar
            label={`${r.name} brightness`}
            value={r.bri ?? 254}
            on={r.anyOn}
            onCommit={(v) => {
              set({ kind: 'room', id: r.id, on: true, bri: v })
            }}
          />
        </div>
        <Toggle
          checked={r.anyOn}
          label={`${r.name} on`}
          onChange={(on) => {
            set({ kind: 'room', id: r.id, on })
          }}
        />
      </div>
      {open && (
        <div role="group" aria-label={`${r.name} lights and scenes`} style={{ marginTop: 8 }}>
          {r.lights.map((l) => {
            const picked = pickLight?.id === l.id
            return (
              <Fragment key={l.id}>
                <LightRow
                  light={l}
                  picking={picked}
                  onPick={() => {
                    setPicking(picked ? null : { kind: 'light', id: l.id })
                  }}
                  set={set}
                />
                {/* A bulb's picker sits under its own row (#847). */}
                {picked && (
                  <Picker
                    name={l.name}
                    kind={l.kind}
                    ct={l.ct}
                    start={{
                      hue: l.hue ?? 8000,
                      sat: l.sat ?? 140,
                      ct: l.ctNow ?? 366,
                      bri: l.bri ?? 254,
                    }}
                    onApply={(state) => {
                      set({ kind: 'light', id: l.id, ...state })
                    }}
                    onClose={() => {
                      setPicking(null)
                    }}
                  />
                )}
              </Fragment>
            )
          })}
          {r.scenes.length > 0 && (
            <>
              <div style={{ ...muted, fontWeight: 600, margin: '10px 2px 4px' }}>SCENES</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {r.scenes.map((s) => (
                  <Button
                    key={s.id}
                    onClick={() => {
                      set({ kind: 'room', id: r.id, scene: s.id })
                    }}
                  >
                    <span aria-hidden style={{ display: 'inline-flex', marginRight: 6 }}>
                      {s.swatches.map((c, i) => (
                        <span
                          key={`${c}${String(i)}`}
                          style={{
                            width: 12,
                            height: 12,
                            borderRadius: 6,
                            background: c,
                            marginLeft: i === 0 ? 0 : -3,
                            border: '1px solid var(--wb-track-border)',
                          }}
                        />
                      ))}
                    </span>
                    {s.name}
                  </Button>
                ))}
              </div>
            </>
          )}
          <div style={{ marginTop: 8 }}>
            <Button
              onClick={() => {
                setPicking(picking?.kind === 'room' ? null : { kind: 'room', id: r.id })
              }}
            >
              Room colour
            </Button>
          </div>
          {picking?.kind === 'room' && (
            <Picker
              name={r.name}
              kind="color"
              ct={{ min: 153, max: 500 }}
              // From the room's own colour: its first colour bulb that is on, else its first.
              start={{
                hue: lead?.hue ?? 8000,
                sat: lead?.sat ?? 140,
                ct: lead?.ctNow ?? 366,
                bri: r.bri ?? 254,
              }}
              onApply={(state) => {
                set({ kind: 'room', id: r.id, ...state })
              }}
              onClose={() => {
                setPicking(null)
              }}
            />
          )}
        </div>
      )}
    </section>
  )
}

const STEP = 13

/** What a key does to the bar's level, or null for a key it leaves alone. */
function keyStep(key: string, value: number): number | null {
  if (key === 'ArrowRight' || key === 'ArrowUp') return value + STEP
  if (key === 'ArrowLeft' || key === 'ArrowDown') return value - STEP
  if (key === 'Home') return 1
  if (key === 'End') return 254
  return null
}

/**
 * The row's thin brightness bar, which is the control: a click or drag sets the level (1 to
 * 254) and sends it once, when the pointer lets go, as the Slider did; arrows, Home and End too,
 * sent when the key comes up. A level the room already has is not sent.
 */
function BrightnessBar(props: {
  label: string
  value: number
  on: boolean
  onCommit: (value: number) => void
}) {
  // While it moves, its own value; otherwise the room's.
  const [moving, setMoving] = useState<number | null>(null)
  // A ref, not state: pointer-up and a lost capture can come in one frame.
  const dragging = useRef(false)
  const value = moving ?? props.value
  const at = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    const f = Math.max(0, Math.min(1, (e.clientX - box.left) / Math.max(1, box.width)))
    return Math.max(1, Math.round(f * 254))
  }
  const done = (v: number) => {
    setMoving(null)
    if (v !== props.value || !props.on) props.onCommit(v)
  }
  const cancel = () => {
    if (!dragging.current) return
    dragging.current = false
    setMoving(null)
  }
  const pct = Math.max(1, Math.round((value / 254) * 100))
  return (
    <div
      role="slider"
      aria-label={props.label}
      aria-valuemin={1}
      aria-valuemax={254}
      aria-valuenow={value}
      aria-valuetext={`${String(pct)}%`}
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        dragging.current = true
        try {
          e.currentTarget.setPointerCapture(e.pointerId)
        } catch {
          // No capture (a test DOM): the drag still ends on this element.
        }
        setMoving(at(e))
      }}
      onPointerMove={(e) => {
        if (dragging.current) setMoving(at(e))
      }}
      onPointerUp={(e) => {
        if (!dragging.current) return
        dragging.current = false
        done(at(e))
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onKeyDown={(e) => {
        const next = keyStep(e.key, value)
        if (next === null) return
        e.preventDefault()
        setMoving(Math.max(1, Math.min(254, next)))
      }}
      onKeyUp={(e) => {
        if (moving !== null && keyStep(e.key, value) !== null) done(moving)
      }}
      style={{ padding: '6px 0 2px', cursor: 'pointer', touchAction: 'none' }}
    >
      <div
        style={{
          height: 4,
          borderRadius: 2,
          overflow: 'hidden',
          background: 'var(--wb-chart-empty)',
        }}
      >
        <div
          style={{
            width: `${String(pct)}%`,
            height: '100%',
            borderRadius: 'inherit',
            background: 'var(--wb-fill)',
            opacity: props.on ? 1 : 0.35,
          }}
        />
      </div>
    </div>
  )
}

function LightRow(props: {
  light: Light
  /** Its picker is open under it: the row is edged, and the swatch closes it. */
  picking: boolean
  onPick: () => void
  set: (input: ApplyInput) => void
}) {
  const { light: l } = props
  const ring = useFocusRing()
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        padding: '2px 9px 2px 5px',
        marginTop: 3,
        borderRadius: 10,
        background: 'var(--wb-track)',
        border: `1px solid ${props.picking ? 'var(--wb-control-border)' : 'transparent'}`,
      }}
    >
      {/* The swatch opens the picker: a 28 px target around a 16 px dot (#846). */}
      <button
        type="button"
        title="Colour"
        aria-label={`${l.name} colour`}
        aria-expanded={props.picking}
        disabled={!l.reachable}
        onClick={props.onPick}
        {...ring.focus}
        style={{
          ...plain,
          display: 'grid',
          placeItems: 'center',
          width: 28,
          height: 28,
          borderRadius: 14,
          flex: 'none',
          cursor: l.reachable ? 'pointer' : 'default',
          ...ring.ring,
        }}
      >
        <span
          aria-hidden
          style={{
            width: 16,
            height: 16,
            borderRadius: 8,
            boxSizing: 'border-box',
            border: '1px solid var(--wb-control-border)',
            background: l.color ?? 'var(--wb-chart-empty)',
            opacity: l.reachable ? 1 : 0.45,
          }}
        />
      </button>
      <span style={{ flex: 1, minWidth: 0, fontSize: 12 }}>
        <span style={{ opacity: l.reachable ? 1 : 0.6 }}>{l.name}</span>
        {!l.reachable && <span style={{ ...warn, marginLeft: 6 }}>Not reachable</span>}
      </span>
      <Toggle
        checked={l.on && l.reachable}
        label={`${l.name} on`}
        disabled={!l.reachable}
        onChange={(on) => {
          props.set({ kind: 'light', id: l.id, on })
        }}
      />
    </div>
  )
}

/** A colour as "#rrggbb", as `colourName` reads one. */
const hexOf = (c: readonly number[]) =>
  `#${c
    .map((v) =>
      Math.max(0, Math.min(255, Math.round(v)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`

/** One arrow press on the colour pad: a 36th of the hues, or a 20th of the saturation. */
const HUE_STEP = 1820
const SAT_STEP = 13
interface HueSat {
  hue: number
  sat: number
}
/** What a key does to the pad's colour, or null for a key it leaves alone. */
function padStep(key: string, at: HueSat): HueSat | null {
  const hue = (by: number) => ({ ...at, hue: Math.max(0, Math.min(65535, at.hue + by)) })
  const sat = (by: number) => ({ ...at, sat: Math.max(0, Math.min(254, at.sat + by)) })
  if (key === 'ArrowRight') return hue(HUE_STEP)
  if (key === 'ArrowLeft') return hue(-HUE_STEP)
  if (key === 'ArrowUp') return sat(SAT_STEP)
  if (key === 'ArrowDown') return sat(-SAT_STEP)
  return null
}

/** The picker's two tabs: the one showing is pressed, in the neutral look. */
const pressed: CSSProperties = {
  background: 'var(--wb-control-hover-bg)',
  borderColor: 'var(--wb-text-secondary)',
}
const unpressed: CSSProperties = { color: 'var(--wb-text-secondary)' }

const RAINBOW = [0, 10923, 21845, 32768, 43690, 54613, 65535].map((h) => rgb(hsRgb(h, 254)))
/** Saturation 0: the top of the colour pad. */
const UNSATURATED = rgb(hsRgb(0, 0))

/** v0.1's colour picker, under the row: colour pad (hue × saturation), white, brightness. */
function Picker(props: {
  name: string
  kind: Light['kind']
  ct: { min: number; max: number }
  start: { hue: number; sat: number; ct: number; bri: number }
  onApply: (state: { hue?: number; sat?: number; ct?: number; bri?: number; on?: boolean }) => void
  onClose: () => void
}) {
  const { kind, ct: range } = props
  const hasColour = kind === 'color'
  const hasWhite = kind !== 'dimmable'
  const [tab, setTab] = useState<'color' | 'white'>(hasColour ? 'color' : 'white')
  const [hs, setHs] = useState({ hue: props.start.hue, sat: props.start.sat })
  const [ct, setCt] = useState(Math.max(range.min, Math.min(range.max, props.start.ct)))
  const [bri, setBri] = useState(props.start.bri)
  // Whether a key moved the pad since the last colour was sent.
  const keyed = useRef(false)
  const pick = (e: PointerEvent<HTMLDivElement>, done: boolean) => {
    if (!done && e.buttons !== 1) return
    const box = e.currentTarget.getBoundingClientRect()
    const fx = Math.max(0, Math.min(1, (e.clientX - box.left) / Math.max(1, box.width)))
    const fy = Math.max(0, Math.min(1, (e.clientY - box.top) / Math.max(1, box.height)))
    const next = { hue: Math.round(fx * 65535), sat: Math.round((1 - fy) * 254) }
    setHs(next)
    if (done) props.onApply({ ...next, on: true })
  }
  const swatch = tab === 'white' ? rgb(ctRgb(ct)) : rgb(hsRgb(hs.hue, hs.sat))
  return (
    <div
      role="group"
      aria-label={`Colour for ${props.name}`}
      style={{
        margin: '6px 0 8px',
        padding: 12,
        borderRadius: 14,
        background: 'var(--wb-track)',
        border: '1px solid var(--wb-card-border)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
        <span
          aria-hidden
          style={{
            width: 22,
            height: 22,
            borderRadius: 11,
            background: swatch,
            border: '1px solid var(--wb-control-border)',
          }}
        />
        <b style={{ flex: 1, minWidth: 0 }}>{props.name}</b>
        <Button aria-label="Close the colour picker" onClick={props.onClose}>
          ×
        </Button>
      </div>
      {hasColour && hasWhite && (
        // Which of the two is showing is a pressed neutral button: gold is the main action's.
        <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
          {(['color', 'white'] as const).map((t) => (
            <Button
              key={t}
              aria-pressed={tab === t}
              style={tab === t ? pressed : unpressed}
              onClick={() => {
                setTab(t)
              }}
            >
              {t === 'color' ? 'Colour' : 'White'}
            </Button>
          ))}
        </div>
      )}
      {tab === 'color' && hasColour && (
        <div
          role="slider"
          aria-label="Colour"
          aria-valuetext={`${colourName(hexOf(hsRgb(hs.hue, hs.sat)))}, ${String(Math.round((hs.sat / 254) * 100))}% saturation`}
          aria-valuenow={hs.hue}
          aria-valuemin={0}
          aria-valuemax={65535}
          tabIndex={0}
          onPointerDown={(e) => {
            pick(e, false)
          }}
          onPointerMove={(e) => {
            pick(e, false)
          }}
          onPointerUp={(e) => {
            pick(e, true)
          }}
          // The arrows move the pad, left and right the hue, up and down the saturation; the
          // colour is sent once, when the key comes up, as the brightness bar does (#847).
          onKeyDown={(e) => {
            const next = padStep(e.key, hs)
            if (next === null) return
            e.preventDefault()
            setHs(next)
            keyed.current = true
          }}
          onKeyUp={() => {
            if (!keyed.current) return
            keyed.current = false
            props.onApply({ ...hs, on: true })
          }}
          style={{
            position: 'relative',
            height: 140,
            borderRadius: 14,
            cursor: 'crosshair',
            background: `linear-gradient(to bottom, transparent, ${UNSATURATED}), linear-gradient(to right, ${RAINBOW.join(', ')})`,
            marginBottom: 12,
          }}
        >
          <span
            aria-hidden
            style={{
              position: 'absolute',
              left: `${String((hs.hue / 65535) * 100)}%`,
              top: `${String((1 - hs.sat / 254) * 100)}%`,
              width: 18,
              height: 18,
              margin: -9,
              borderRadius: 9,
              border: '2px solid var(--wb-text)',
              boxShadow: '0 0 0 1px var(--wb-track)',
            }}
          />
        </div>
      )}
      {tab === 'white' && hasWhite && (
        <label style={{ ...muted, display: 'block', marginBottom: 10 }}>
          Warm ↔ cool
          <Slider
            label="White temperature"
            min={range.min}
            max={range.max}
            value={range.max + range.min - ct}
            onChange={(v) => {
              setCt(range.max + range.min - v)
            }}
            onCommit={(v) => {
              props.onApply({ ct: range.max + range.min - v, on: true })
            }}
          />
        </label>
      )}
      <label style={{ ...muted, display: 'block' }}>
        Brightness · <Num>{`${String(Math.max(1, Math.round((bri / 254) * 100)))}%`}</Num>
        <Slider
          label="Brightness"
          min={1}
          max={254}
          value={bri}
          onChange={setBri}
          onCommit={(v) => {
            props.onApply({ bri: v, on: true })
          }}
        />
      </label>
    </div>
  )
}

/**
 * Why a mood wasn't set: core's own words for a refusal it explains (a cap, no bridge, core
 * away), plain ones for a failure it sends as a code only.
 */
function moodFailure(err: CoreError): string {
  const told = err.status === 0 || err.status === 503 || (err.status >= 400 && err.status < 500)
  return told ? err.message : 'That mood couldn’t be set. Try again in a moment.'
}

/** v0.1's AI box: a description becomes colours for every light. */
function MoodBox() {
  const run = useAction(mood, { invalidates: [dashboard] })
  const [text, setText] = useState('')
  const [said, setSaid] = useState<string | null>(null)
  const go = () => {
    const description = text.trim()
    if (description === '' || run.isPending) return
    setSaid(null)
    run.mutate(
      { description },
      {
        onSuccess: (out) => {
          setSaid(out.ok ? out.result : (out.error ?? out.result))
        },
      },
    )
  }
  const error: CoreError | null = run.error
  return (
    <div style={{ marginTop: 6 }}>
      <form
        style={{ display: 'flex', gap: 6 }}
        onSubmit={(e) => {
          e.preventDefault()
          go()
        }}
      >
        <input
          aria-label="Describe a mood"
          placeholder="Describe a mood: cozy movie night…"
          // The box opens on the owner's click: the next thing typed is the mood.
          autoFocus
          value={text}
          maxLength={500}
          onChange={(e) => {
            setText(e.currentTarget.value)
          }}
          style={{
            flex: 1,
            minWidth: 0,
            padding: '6px 10px',
            borderRadius: 10,
            border: '1px solid var(--wb-control-border)',
            background: 'var(--wb-track)',
            color: 'var(--wb-text)',
            font: 'inherit',
          }}
        />
        <Button type="submit" variant="primary" disabled={run.isPending || text.trim() === ''}>
          {run.isPending ? '…' : 'Set'}
        </Button>
      </form>
      {said !== null && <p style={{ ...muted, margin: '6px 4px 0' }}>{said}</p>}
      {error !== null && (
        <p role="alert" style={{ ...warn, margin: '6px 4px 0' }}>
          {moodFailure(error)}
        </p>
      )}
    </div>
  )
}

/** The most rooms the card shows; with more, the last place is "+N more", which opens the body. */
export const CARD_ROOMS = 4

/**
 * The Lights card (ADR-0032): drawn in a glance slot's own window under this portal's token. Up to
 * four rooms in two columns, each its name and a switch that calls hue.apply as a row's switch
 * does, shown switched until the next dashboard says. With more rooms, three show
 * and "+N more" opens the body under the slot. No bridge, or it isn't answering: the widget's
 * words, plain (the slot's frame says "Needs setup" before this draws at all).
 */
export function RoomsCard() {
  const query = useQuery(dashboard, {}, { refreshOn: [updated] })
  const offline = useConnection() === 'offline'
  const { expand } = useSlotCard()
  // The last switch that failed, in the widget's error words, on one line.
  const [failed, setFailed] = useState<string | null>(null)
  const data = query.data
  const down = offline || query.error !== null || data?.error != null
  if (down || data === undefined) {
    const words = offline
      ? COMPACT_STATE_TEXT.offline
      : down
        ? COMPACT_STATE_TEXT.failing
        : 'Connecting…'
    return <p style={{ ...muted, fontSize: 12, margin: 0 }}>{words}</p>
  }
  const rooms = data.rooms.filter((r) => r.type === 'Room')
  if (rooms.length === 0) {
    return <p style={{ ...muted, fontSize: 12, margin: 0 }}>{COMPACT_STATE_TEXT.empty}</p>
  }
  const more = rooms.length > CARD_ROOMS
  const shown = more ? rooms.slice(0, CARD_ROOMS - 1) : rooms
  return (
    <div style={{ minWidth: 0, overflow: 'hidden' }}>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          columnGap: 14,
          rowGap: 4,
          minWidth: 0,
        }}
      >
        {shown.map((r) => (
          <RoomSwitch key={r.id} room={r} onFailed={setFailed} />
        ))}
        {more && (
          <button
            type="button"
            onClick={expand}
            style={{ ...plain, ...muted, fontSize: 12, fontWeight: 600 }}
          >
            +{rooms.length - shown.length} more
          </button>
        )}
      </div>
      {failed !== null && (
        <p
          role="alert"
          title={failed}
          style={{
            ...warn,
            margin: '2px 0 0',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {failed}
        </p>
      )}
    </div>
  )
}

/**
 * One room on the card: its name and a switch through hue.apply. Its own action, so a click on
 * another room never loses this one's answer; the switch shows the asked state until the next
 * dashboard arrives, or goes back at once when the call fails.
 */
function RoomSwitch(props: { room: Room; onFailed: (message: string | null) => void }) {
  const { room: r, onFailed } = props
  const change = useAction(apply, { invalidates: [dashboard] })
  // What was asked, against the room as it was then: a new dashboard (after the call, or
  // hue.updated) brings a new room, which is the truth again.
  const [asked, setAsked] = useState<{ on: boolean; of: Room } | null>(null)
  const on = asked?.of === r ? asked.on : r.anyOn
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
      <span
        title={r.name}
        style={{
          flex: 1,
          minWidth: 0,
          fontSize: 13,
          fontWeight: 600,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {r.name}
      </span>
      <Toggle
        checked={on}
        label={`${r.name} on`}
        onChange={(next) => {
          setAsked({ on: next, of: r })
          change.mutate(
            { kind: 'room', id: r.id, on: next },
            {
              onSuccess: () => {
                onFailed(null)
              },
              onError: (err) => {
                onFailed(err.message)
                setAsked(null)
              },
            },
          )
        }}
      />
    </div>
  )
}

/** The cards this portal draws in a slot window, by glance view id (manifest.ts). */
export const cards = { rooms: RoomsCard }
