// Hue's widget, laid out as v0.1's (hue-widget.ps1): an all-lights switch in the header; a card
// per room or zone, tinted by its lights' colours, with a switch, a brightness slider, "N of M on
// · % · on for", its lights (switch and colour dot each) and its scenes; a colour picker for a room
// or a light (colour pad, white temperature, brightness); and the AI mood box. It follows
// hue.updated live.
import type { CoreError } from '@silas/sdk/client'
import { useAction, useConnection, useOwner, useQuery } from '@silas/sdk/react'
import {
  Button,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  Slider,
  StaleBadge,
  Toggle,
  WidgetFrame,
  type CompactLine,
} from '@silas/ui'
import { useEffect, useState, type CSSProperties, type PointerEvent } from 'react'
import type { z } from 'zod'
import { ctRgb, hsRgb } from '../colour.ts'
import { apply, dashboard, mood, updated, type Light, type Room } from '../contract.ts'

type ApplyInput = z.input<(typeof apply)['input']>

const muted: CSSProperties = { color: 'var(--wb-text-muted)', fontSize: 11 }
const rgb = (c: readonly number[]) =>
  `rgb(${c.map((v) => String(Math.max(0, Math.min(255, Math.round(v))))).join(',')})`

/** "#rrggbb" darkened by f, as v0.1's Dim. */
function dim(hex: string, f: number): string {
  const n = Number.parseInt(hex.slice(1), 16)
  return rgb([(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => v * f))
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

/** v0.1's on-for text: "· on 2h 5m", or "· on since 7:42 PM" in its first minute. */
function onFor(since: string | null, now: Date, timeZone: string | undefined): string {
  if (since === null) return ''
  const t = new Date(since)
  const m = Math.floor((now.getTime() - t.getTime()) / 60_000)
  if (m < 1) {
    const at = t.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      ...(timeZone === undefined ? {} : { timeZone }),
    })
    return `  ·  on since ${at}`
  }
  return `  ·  on ${String(Math.floor(m / 60))}h ${String(m % 60)}m`
}

/** v0.1's card line: "All lights on · 80%", "2 of 3 on · 45%" or "Off". */
function roomLine(r: Room, since: string): string {
  const pct = Math.round(((r.bri ?? 0) / 254) * 100)
  if (r.allOn) return `All lights on  ·  ${String(pct)}%${since}`
  if (r.anyOn)
    return `${String(r.lightsOn)} of ${String(r.lightsTotal)} on  ·  ${String(pct)}%${since}`
  return 'Off'
}

/** The card's tint: its lights' colours, brighter with brightness; grey when off. */
function cardStyle(r: Room): CSSProperties {
  if (r.colors.length === 0) {
    return { background: 'linear-gradient(135deg, rgb(58,58,64), rgb(36,36,40))', opacity: 0.85 }
  }
  const f = 0.55 + 0.45 * ((r.bri ?? 254) / 254)
  const first = r.colors[0] ?? '#ffd6a0'
  const stops =
    r.colors.length === 1 ? [dim(first, f), dim(first, f * 0.6)] : r.colors.map((c) => dim(c, f))
  return { background: `linear-gradient(135deg, ${stops.join(', ')})` }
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
  // The dashboard carries the bridge's failure as words, not a code, so "not set up" and "not
  // answering" look the same here; both say "Not responding", the safer of the two.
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

interface Target {
  kind: 'room' | 'light'
  id: string
}

export default function Widget() {
  const query = useQuery(dashboard, {}, { refreshOn: [updated] })
  const offline = useConnection() === 'offline'
  const change = useAction(apply, { invalidates: [dashboard] })
  const data = query.data
  const set = (input: ApplyInput) => {
    change.mutate(input)
  }
  const anyOn = data?.rooms.some((r) => r.anyOn) ?? false
  const time =
    data?.updatedAt == null
      ? ''
      : new Date(data.updatedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  return (
    <WidgetFrame
      family="glass"
      title="Hue"
      width={340}
      compact={compactLine(data, query.error !== null, offline)}
      subtitle={
        data === undefined
          ? 'Connecting…'
          : `${String(data.lightsOn)} of ${String(data.lightsTotal)} lights on${time === '' ? '' : `  ·  updated ${time}`}`
      }
      actions={
        <>
          <Toggle
            checked={anyOn}
            label="All lights"
            disabled={change.isPending}
            onChange={(on) => {
              set({ kind: 'room', id: '0', on })
            }}
          />
          <StaleBadge
            updatedAt={data?.updatedAt == null ? null : new Date(data.updatedAt)}
            staleAfterMs={5 * 60_000}
            offline={offline}
          />
        </>
      }
    >
      {query.error !== null && <p role="alert">{query.error.message}</p>}
      {data?.error != null && (
        <p role="alert" style={{ ...muted, color: 'var(--wb-tone-warn-to)' }}>
          {data.error}
        </p>
      )}
      {change.error !== null && (
        <p role="alert" style={{ ...muted, color: 'var(--wb-tone-warn-to)' }}>
          {change.error.message}
        </p>
      )}
      {data?.rooms.map((r) => (
        <RoomCard key={r.id} room={r} busy={change.isPending} set={set} />
      ))}
      {data !== undefined && <MoodBox />}
    </WidgetFrame>
  )
}

function RoomCard(props: { room: Room; busy: boolean; set: (input: ApplyInput) => void }) {
  const { room: r, set } = props
  const owner = useOwner()
  const now = useNow()
  const [open, setOpen] = useState(false)
  const [picking, setPicking] = useState<Target | null>(null)
  // While the slider moves, its own value; otherwise the room's.
  const [dragged, setDragged] = useState<number | null>(null)
  const pickLight =
    picking?.kind === 'light' ? r.lights.find((l) => l.id === picking.id) : undefined
  return (
    <section
      aria-label={r.name}
      style={{ ...cardStyle(r), borderRadius: 16, marginBottom: 10, overflow: 'hidden' }}
    >
      <div style={{ padding: '14px 16px', background: 'rgba(0,0,0,0.15)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            title="Room colour"
            onClick={() => {
              setPicking(picking?.kind === 'room' ? null : { kind: 'room', id: r.id })
            }}
            style={{ all: 'unset', cursor: 'pointer', flex: 1, minWidth: 0 }}
          >
            <div style={{ fontSize: 16, fontWeight: 700, textShadow: '0 0 4px rgba(0,0,0,.5)' }}>
              {r.name}
              {r.type === 'Zone' && <span style={{ ...muted, marginLeft: 6 }}>ZONE</span>}
            </div>
            <div style={{ fontSize: 12, opacity: 0.87 }}>
              {roomLine(r, onFor(r.onSince, now, owner?.timeZone))}
            </div>
          </button>
          <Toggle
            checked={r.anyOn}
            label={`${r.name} on`}
            onChange={(on) => {
              set({ kind: 'room', id: r.id, on })
            }}
          />
        </div>
        <div style={{ marginTop: 12 }}>
          <Slider
            label={`${r.name} brightness`}
            min={1}
            max={254}
            value={dragged ?? r.bri ?? 254}
            onChange={setDragged}
            onCommit={(v) => {
              setDragged(null)
              set({ kind: 'room', id: r.id, on: true, bri: v })
            }}
          />
        </div>
        {picking?.kind === 'room' && (
          <Picker
            name={r.name}
            kind="color"
            ct={{ min: 153, max: 500 }}
            start={{ hue: 8000, sat: 140, ct: 366, bri: r.bri ?? 254 }}
            onApply={(state) => {
              set({ kind: 'room', id: r.id, ...state })
            }}
            onClose={() => {
              setPicking(null)
            }}
          />
        )}
        <button
          type="button"
          style={{
            all: 'unset',
            cursor: 'pointer',
            fontSize: 11,
            fontWeight: 600,
            marginTop: 10,
            display: 'block',
          }}
          aria-expanded={open}
          onClick={() => {
            setOpen(!open)
          }}
        >
          {open ? '▾' : '▸'} {r.lights.length} lights
        </button>
        {open &&
          r.lights.map((l) => (
            <LightRow
              key={l.id}
              light={l}
              onPick={() => {
                setPicking({ kind: 'light', id: l.id })
              }}
              set={set}
            />
          ))}
        {pickLight !== undefined && (
          <Picker
            name={pickLight.name}
            kind={pickLight.kind}
            ct={pickLight.ct}
            start={{
              hue: pickLight.hue ?? 8000,
              sat: pickLight.sat ?? 140,
              ct: pickLight.ctNow ?? 366,
              bri: pickLight.bri ?? 254,
            }}
            onApply={(state) => {
              set({ kind: 'light', id: pickLight.id, ...state })
            }}
            onClose={() => {
              setPicking(null)
            }}
          />
        )}
        {r.scenes.length > 0 && (
          <>
            <div
              style={{
                ...muted,
                fontWeight: 600,
                margin: '10px 2px 4px',
                color: 'rgba(255,255,255,.67)',
              }}
            >
              SCENES
            </div>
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
                          border: '1px solid rgba(0,0,0,.5)',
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
      </div>
    </section>
  )
}

function LightRow(props: { light: Light; onPick: () => void; set: (input: ApplyInput) => void }) {
  const { light: l } = props
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '6px 10px',
        marginTop: 3,
        borderRadius: 10,
        background: 'rgba(0,0,0,.19)',
        opacity: l.reachable ? 1 : 0.45,
      }}
    >
      <button
        type="button"
        title="Colour"
        aria-label={`${l.name} colour`}
        disabled={!l.reachable}
        onClick={props.onPick}
        style={{
          all: 'unset',
          cursor: 'pointer',
          width: 14,
          height: 14,
          borderRadius: 7,
          border: '1px solid rgba(255,255,255,.25)',
          background: l.color ?? '#55606068',
        }}
      />
      <span style={{ flex: 1, fontSize: 12 }}>
        {l.name}
        {l.reachable ? '' : '  ·  unreachable'}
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

const RAINBOW = [0, 10923, 21845, 32768, 43690, 54613, 65535].map((h) => rgb(hsRgb(h, 254)))

/** v0.1's colour picker, inside the card: colour pad (hue × saturation), white, brightness. */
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
      style={{ marginTop: 12, padding: 12, borderRadius: 14, background: 'rgba(22,22,26,.92)' }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
        <span
          aria-hidden
          style={{
            width: 22,
            height: 22,
            borderRadius: 11,
            background: swatch,
            border: '1px solid rgba(255,255,255,.3)',
          }}
        />
        <b style={{ flex: 1 }}>{props.name}</b>
        <Button aria-label="Close the colour picker" onClick={props.onClose}>
          ×
        </Button>
      </div>
      {hasColour && hasWhite && (
        <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
          <Button
            variant={tab === 'color' ? 'primary' : 'default'}
            onClick={() => {
              setTab('color')
            }}
          >
            Colour
          </Button>
          <Button
            variant={tab === 'white' ? 'primary' : 'default'}
            onClick={() => {
              setTab('white')
            }}
          >
            White
          </Button>
        </div>
      )}
      {tab === 'color' && hasColour && (
        <div
          role="slider"
          aria-label="Colour"
          aria-valuetext={`hue ${String(hs.hue)}, saturation ${String(hs.sat)}`}
          aria-valuenow={hs.hue}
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
          style={{
            position: 'relative',
            height: 140,
            borderRadius: 14,
            cursor: 'crosshair',
            background: `linear-gradient(to bottom, rgba(255,255,255,0), #fff), linear-gradient(to right, ${RAINBOW.join(', ')})`,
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
              border: '2px solid #fff',
              boxShadow: '0 1px 4px rgba(0,0,0,.5)',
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
        Brightness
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
        <p role="alert" style={{ ...muted, margin: '6px 4px 0', color: 'var(--wb-tone-warn-to)' }}>
          {error.message}
        </p>
      )}
    </div>
  )
}
