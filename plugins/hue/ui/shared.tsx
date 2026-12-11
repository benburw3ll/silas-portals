// What the Lights widget's two bodies share (#938): the narrow body (index.tsx) and the studio
// (studio.tsx) draw the same state lines, dots, colour picker and mood box from here. Colours
// come from the family's tokens or from the lights themselves, never written inline.
import { clamp } from '@silas/sdk'
import type { CoreError } from '@silas/sdk/client'
import { useAction } from '@silas/sdk/react'
import { Button, COMPACT_STATE_TEXT, GLANCE_STATE_WORD, Num, Slider } from '@silas/ui'
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import type { z } from 'zod'
import { ctRgb, hsRgb } from '../colour.ts'
import { dashboard, mood, type apply, type Light, type Room, type Theme } from '../contract.ts'
import { isSetupStep } from '../steps.ts'

export type ApplyInput = z.input<(typeof apply)['input']>
export type Dashboard = z.output<typeof dashboard.output>

export const muted: CSSProperties = { color: 'var(--wb-text-muted)', fontSize: 11 }
export const warn: CSSProperties = { ...muted, color: 'var(--wb-tone-warn-to)' }
export const plain: CSSProperties = {
  all: 'unset',
  cursor: 'pointer',
  boxSizing: 'border-box',
}
/** A small heading over a group: "SCENES", "THEMES". */
export const label: CSSProperties = {
  ...muted,
  fontWeight: 600,
  letterSpacing: '0.06em',
  textTransform: 'uppercase',
}
export const rgb = (c: readonly number[]) =>
  `rgb(${c.map((v) => String(Math.max(0, Math.min(255, Math.round(v))))).join(',')})`
/** One line, cut with an ellipsis. */
export const cut: CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

/** A level 1–254 as the percent the owner reads, never 0 while on. */
export const percent = (bri: number) => Math.max(1, Math.round((bri / 254) * 100))

/** A light colour at some strength over nothing: for glows and washes. */
export const glow = (colour: string, pct: number) =>
  `color-mix(in srgb, ${colour} ${String(Math.round(pct))}%, transparent)`

/**
 * A bare button's focus ring (#846): `plain` clears the browser's own, and an inline style can't
 * say :focus-visible, so the ring is state, on for keyboard focus only. Spread `ring` last.
 */
export function useFocusRing(): {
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
export function useNow(everyMs = 30_000): Date {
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

const REDUCED = '(prefers-reduced-motion: reduce)'

/** Whether the owner asked for less motion; false where the DOM can't say (a test DOM). */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => typeof matchMedia !== 'undefined' && matchMedia(REDUCED).matches,
  )
  useEffect(() => {
    if (typeof matchMedia === 'undefined') return
    const query = matchMedia(REDUCED)
    const change = () => {
      setReduced(query.matches)
    }
    query.addEventListener('change', change)
    return () => {
      query.removeEventListener('change', change)
    }
  }, [])
  return reduced
}

/**
 * The width of the box `watch` is given, from its own layout, and whether it is at least `from`
 * wide. Once wide it stays wide down to 24 px under `from`, so a scroll bar coming and going
 * can't flip the body back and forth. 0 and narrow until measured: a test DOM without a
 * ResizeObserver stays narrow.
 */
export function useBox(
  from: number,
): [{ width: number; wide: boolean }, (el: HTMLElement | null) => void] {
  const [box, setBox] = useState({ width: 0, wide: false })
  const observer = useRef<ResizeObserver | null>(null)
  // One function for the box's life, so the observer isn't made again on every render.
  const watch = useCallback(
    (el: HTMLElement | null) => {
      observer.current?.disconnect()
      observer.current = null
      if (el === null || typeof ResizeObserver === 'undefined') return
      const fit = (w: number) => {
        if (w <= 0) return
        const width = Math.floor(w)
        setBox((b) => {
          const wide = width >= (b.wide ? from - 24 : from)
          return b.width === width && b.wide === wide ? b : { width, wide }
        })
      }
      // Measured once before the first paint, then on every change.
      fit(el.getBoundingClientRect().width)
      const o = new ResizeObserver(([entry]) => {
        fit(entry?.contentRect.width ?? 0)
      })
      o.observe(el)
      observer.current = o
    },
    [from],
  )
  return [box, watch]
}

/**
 * The on-for text: " · on 2h 5m", " · on 5m" under an hour, or " · on since 7:42 PM" in its first
 * minute; the time in the number face (#751).
 */
export function onFor(since: string | null, now: Date, timeZone: string | undefined): ReactNode {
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

/** The names `colourName` gives a white. */
export const WHITE_NAMES: ReadonlySet<string> = new Set(['Warm white', 'White', 'Cool white'])

/** A light's "#rrggbb" in words: a white by its warmth, else the nearest hue's name. */
export function colourName(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  const max = Math.max(r, g, b)
  if (max === 0) return 'Off'
  const k = 255 / max
  // Near the white curve: say how warm it is (the server paints a white with ctRgb).
  let near = { ct: 0, d: Number.POSITIVE_INFINITY }
  for (const w of WHITES) {
    const d = Math.hypot(
      r * k - clamp(w.rgb[0], 0, 255),
      g * k - clamp(w.rgb[1], 0, 255),
      b * k - clamp(w.rgb[2], 0, 255),
    )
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
export function stateLine(r: Room, since: ReactNode): ReactNode {
  if (!r.anyOn) return 'Off'
  const names = [...new Set(r.colors.map(colourName))]
  const colour = names.length === 0 ? 'On' : names.length === 1 ? (names[0] ?? 'On') : 'Mixed'
  const pct = r.bri === null ? null : `${String(percent(r.bri))}%`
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
export function dotStyle(r: Room, size = 22): CSSProperties {
  const base: CSSProperties = { width: size, height: size, borderRadius: size / 2, flex: 'none' }
  if (!r.anyOn || r.colors.length === 0) return { ...base, background: 'var(--wb-chart-empty)' }
  const first = r.colors[0] ?? ''
  return {
    ...base,
    background:
      r.colors.length === 1
        ? `radial-gradient(circle at 35% 35%, ${UNSATURATED}, ${first} 60%)`
        : `linear-gradient(135deg, ${r.colors.slice(0, 4).join(', ')})`,
    boxShadow: `0 0 10px ${first}`,
  }
}

/**
 * The "Room colour" control that opens the colour picker under a room (the owner's finding,
 * 2026-11-20: the plain button read as pasted on). A quiet pill in the swatches' family: a small
 * hue ring with the room's own colour at its centre, the words, and a chevron that says whether
 * the picker is open. The same in the narrow body and the studio.
 */
export function RoomColourButton(props: { room: Room; open: boolean; onToggle: () => void }) {
  const { room: r, open } = props
  const ring = useFocusRing()
  const [hover, setHover] = useState(false)
  const lit = r.anyOn && r.colors.length > 0
  const first = r.colors[0] ?? UNSATURATED
  return (
    <button
      type="button"
      aria-expanded={open}
      title={`Pick a colour or a white for ${r.name}`}
      onClick={props.onToggle}
      onMouseEnter={() => {
        setHover(true)
      }}
      onMouseLeave={() => {
        setHover(false)
      }}
      {...ring.focus}
      style={{
        ...plain,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        height: 30,
        padding: '0 12px 0 5px',
        borderRadius: 15,
        border: '1px solid var(--wb-control-border)',
        background: open || hover ? 'var(--wb-control-hover-bg)' : 'transparent',
        color: open || hover ? 'var(--wb-text)' : 'var(--wb-text-secondary)',
        fontSize: 12,
        fontWeight: 600,
        transition: 'background 120ms ease, color 120ms ease',
        ...(open ? { borderColor: 'var(--wb-text-secondary)' } : {}),
        ...ring.ring,
      }}
    >
      <span
        aria-hidden
        style={{
          display: 'grid',
          placeItems: 'center',
          width: 20,
          height: 20,
          borderRadius: 10,
          flex: 'none',
          background: `conic-gradient(${RAINBOW.join(', ')})`,
          boxShadow: lit ? `0 0 8px ${glow(first, 45)}` : undefined,
        }}
      >
        <span
          style={{
            ...dotStyle(r, 12),
            boxSizing: 'border-box',
            border: '1px solid var(--wb-track-border)',
            boxShadow: 'none',
          }}
        />
      </span>
      Room colour
      <span aria-hidden style={{ fontSize: 9, color: 'var(--wb-text-muted)' }}>
        {open ? '▴' : '▾'}
      </span>
    </button>
  )
}

/** A white in kelvin as the colour the widget paints it. */
export const kelvinColour = (kelvin: number) => rgb(ctRgb(1e6 / kelvin))

/**
 * A theme's swatch: its colours as one gradient, its white alone for a whites-only theme.
 * `direction` turns the gradient for a round chip.
 */
export function themePaint(t: Theme, direction = '90deg'): string {
  if (t.colors.length === 0) return kelvinColour(t.kelvin)
  if (t.colors.length === 1) return t.colors[0] ?? kelvinColour(t.kelvin)
  return `linear-gradient(${direction}, ${t.colors.join(', ')})`
}

/**
 * The status line: "Hue · 3 of 4 rooms on" or "Hue · All off" (rooms only, as the line); the
 * counts in the number face (#751).
 */
export function statusLine(data: Dashboard | undefined): ReactNode {
  if (data === undefined) return 'Hue · Connecting…'
  // The body shows the step itself under this line, so the line names the state, as the hub
  // does, and never sends the owner elsewhere ("Set up in the hub" is the console tile's word).
  if (isSetupStep(data.error)) return `Hue · ${GLANCE_STATE_WORD.needsSetup}`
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
export function StepText({ text }: { text: string }) {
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

/** A choice among a few (the picker's tabs, a speed): the one showing is pressed, neutral. */
export const pressed: CSSProperties = {
  background: 'var(--wb-control-hover-bg)',
  borderColor: 'var(--wb-text-secondary)',
}
export const unpressed: CSSProperties = { color: 'var(--wb-text-secondary)' }

export const RAINBOW = [0, 10923, 21845, 32768, 43690, 54613, 65535].map((h) => rgb(hsRgb(h, 254)))
/** Saturation 0: the top of the colour pad, and a bulb's hot centre. */
export const UNSATURATED = rgb(hsRgb(0, 0))

/** v0.1's colour picker, under the row: colour pad (hue × saturation), white, brightness. */
export function Picker(props: {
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
        // Which of the two is showing is a pressed neutral button: blue is the main action's.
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
        Brightness · <Num>{`${String(percent(bri))}%`}</Num>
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
          // A mood the bridge took only in part says which part it refused (OC-3).
          setSaid(
            out.ok
              ? out.error === undefined
                ? out.result
                : `${out.result} ${out.error}.`
              : (out.error ?? out.result),
          )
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

/**
 * The folded "Describe a mood" line and, once opened, the mood box under it. `children` sit at
 * the line's end (the narrow body's stale badge and All switch).
 */
export function MoodFold({ children }: { children?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const ring = useFocusRing()
  return (
    <div style={{ marginTop: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 30 }}>
        <button
          type="button"
          aria-expanded={open}
          {...ring.focus}
          style={{
            ...plain,
            ...muted,
            flex: 1,
            minWidth: 0,
            fontWeight: 600,
            borderRadius: 6,
            ...ring.ring,
          }}
          onClick={() => {
            setOpen(!open)
          }}
        >
          <span aria-hidden>{open ? '▾' : '▸'}</span> Describe a mood
        </button>
        {children}
      </div>
      {open && <MoodBox />}
    </div>
  )
}
