// The Lights widget (#356, docs/design/v1-screens.md section 2): one row per room or zone, in
// the dashboard's order, with a dot in its lights' colour, its name, its state in muted type, a
// thin brightness bar that is the control, and a switch. A click on the name opens what v0.1's
// card held under the row (its lights, scenes, the theme chips and the colour picker), one room
// at a time. The all-lights switch and the AI mood box sit folded at the bottom, so the resting
// widget is rows. Given the room (STUDIO_FROM px of its own width, the hub screen's page), the
// body is the studio instead (studio.tsx, #938). It follows hue.updated live. `cards.rooms` is
// the Lights card for a glance slot (ADR-0032): every room as a pill that is its switch, and a
// power button that turns every light off and puts them back as they were (hue.switchAll).
import { useAction, useConnection, useOwner, useQuery } from '@silas/sdk/react'
import {
  Button,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  StaleBadge,
  Toggle,
  useBox,
  useFocusRing,
  useNow,
  useSlotCard,
  useWidgetPage,
  WidgetFrame,
  type CompactLine,
} from '@silas/ui'
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from 'react'
import { apply, dashboard, switchAll, updated, type Light, type Room } from '../contract.ts'
import { isSetupStep } from '../steps.ts'
import {
  cut,
  dotStyle,
  MoodFold,
  muted,
  onFor,
  Picker,
  plain,
  RoomColourButton,
  stateLine,
  statusLine,
  StepText,
  UNSATURATED,
  warn,
  type ApplyInput,
  type Dashboard,
} from './shared.tsx'
import { Studio, STUDIO_FROM } from './studio.tsx'
import { ThemeChips } from './themes.tsx'
import { EveryLightRules, RuleChips, RulesProvider } from './rules.tsx'
import { RoomTimerControl, timerNote } from './timer.tsx'

/**
 * The compact line (#295, docs/design/v1-screens.md): rooms on, and the brightest room that is
 * on with its level. The dot stays info, not good: the light's own colour is the state.
 */
function compactLine(data: Dashboard | undefined, failed: boolean, offline: boolean): CompactLine {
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

interface Picked {
  kind: 'room' | 'light'
  id: string
}

export default function Widget() {
  const query = useQuery(dashboard, {}, { refreshOn: [updated] })
  const offline = useConnection() === 'offline'
  const change = useAction(apply, { invalidates: [dashboard] })
  // On the hub screen's page the body takes the page's width, and the studio has the room.
  const { page } = useWidgetPage()
  const [box, watch] = useBox(STUDIO_FROM)
  const data = query.data
  // Only one room open at a time.
  const [openId, setOpenId] = useState<string | null>(null)
  const set = (input: ApplyInput) => {
    change.mutate(input)
  }
  const anyOn = data?.rooms.some((r) => r.anyOn) ?? false
  // Never set up: the step is the whole body, with nothing to switch (#845).
  const setup = isSetupStep(data?.error)
  const studio = box.wide && data !== undefined && data.rooms.length > 0 && !setup
  const badge = data !== undefined && (
    <StaleBadge
      updatedAt={data.updatedAt == null ? null : new Date(data.updatedAt)}
      staleAfterMs={5 * 60_000}
      offline={offline}
    />
  )
  const all = (
    <>
      <span style={muted}>All</span>
      <Toggle
        checked={anyOn}
        label="All lights"
        disabled={change.isPending}
        onChange={(on) => {
          set({ kind: 'room', id: '0', on })
        }}
      />
    </>
  )
  return (
    <WidgetFrame
      family="glass"
      title="Lights"
      width={340}
      page={page ? 'wide' : undefined}
      compact={compactLine(data, query.error !== null, offline)}
      subtitle={statusLine(data)}
      // The studio's header holds what the narrow body keeps at its foot.
      actions={
        studio ? (
          <>
            {badge}
            {all}
          </>
        ) : undefined
      }
    >
      <div ref={watch}>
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
        {studio ? (
          <RulesProvider signals={data.signals}>
            <Studio
              data={data}
              readAt={query.dataUpdatedAt}
              pending={change.isPending}
              width={box.width}
              set={set}
            />
          </RulesProvider>
        ) : (
          <>
            {data !== undefined && data.rooms.length > 0 && !setup && (
              <RulesProvider signals={data.signals}>
                <div
                  // The bridge isn't answering: the rooms kept from its last answer are dimmed, so
                  // the rows agree with the error line that these are old values.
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
                  <EveryLightRules rooms={data.rooms} />
                </div>
              </RulesProvider>
            )}
            {data !== undefined && !setup && (
              <MoodFold>
                {badge}
                {all}
              </MoodFold>
            )}
          </>
        )}
      </div>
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
  const [picking, setPicking] = useState<Picked | null>(null)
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
              {timerNote(r, now)}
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
      {/* Under the row, in line with the name, so an open chip or the builder doesn't move the
          dot and the switch down off the name (the dot's 22 px and the row's 12 px gap). */}
      <div style={{ paddingLeft: 34 }}>
        <RuleChips target={{ kind: 'room', id: r.id }} room={r} add={open} />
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
                <RuleChips target={{ kind: 'light', id: l.id }} light={l} add />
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
          <ThemeChips room={r} />
          <RoomTimerControl room={r} />
          <div style={{ marginTop: 10 }}>
            <RoomColourButton
              room={r}
              open={picking?.kind === 'room'}
              onToggle={() => {
                setPicking(picking?.kind === 'room' ? null : { kind: 'room', id: r.id })
              }}
            />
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

/** A pill's height; two rows of them fill the 80 px tile's body. */
const PILL_H = 18
const PILL_GAP = 4

/**
 * The Lights card (ADR-0032): drawn in a glance slot's own window under this portal's token. Every
 * room as a pill that is its switch: lit in its lights' own colour while on, a hollow dot in
 * muted type while off, through hue.apply as a row's switch. The pills wrap into two rows at
 * most; with rooms left over, the last place is "+N", which opens the body under the slot. Beside
 * them a power button turns every light off and puts them back as they were (hue.switchAll). No
 * bridge, or it isn't answering: the widget's words, plain (the slot's frame says "Needs setup"
 * before this draws at all).
 */
export function RoomsCard() {
  const query = useQuery(dashboard, {}, { refreshOn: [updated] })
  const offline = useConnection() === 'offline'
  const { expand } = useSlotCard()
  // The last switch that failed, in the widget's error words, on one line for a while.
  const [failed, setFailed] = useState<string | null>(null)
  useEffect(() => {
    if (failed === null) return
    const t = setTimeout(() => {
      setFailed(null)
    }, 6_000)
    return () => {
      clearTimeout(t)
    }
  }, [failed])
  const rooms = (query.data?.rooms ?? []).filter((r) => r.type === 'Room')
  // How many pills fit in two rows, measured once per set of rooms; null while measuring.
  const sig = rooms.map((r) => `${r.id}:${r.name}`).join('|')
  const [fit, setFit] = useState<{ sig: string; count: number } | null>(null)
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = list.current
    if (el === null || fit?.sig === sig) return
    // From the first pill, not the box: rows that overflow it are centred, so they start above.
    const top = el.children[0]?.getBoundingClientRect().top ?? 0
    let count = 0
    for (const child of Array.from(el.children)) {
      if (child.getBoundingClientRect().top - top < 2 * PILL_H + PILL_GAP) count++
    }
    setFit({ sig, count })
  }, [sig, fit])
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
  if (rooms.length === 0) {
    return <p style={{ ...muted, fontSize: 12, margin: 0 }}>{COMPACT_STATE_TEXT.empty}</p>
  }
  const fits = fit?.sig === sig ? fit.count : rooms.length
  const more = fits < rooms.length
  const shown = more ? rooms.slice(0, Math.max(0, fits - 1)) : rooms
  const readAt = query.dataUpdatedAt
  return (
    <div
      style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}
    >
      <div
        ref={list}
        style={{
          display: 'flex',
          flex: 1,
          flexWrap: 'wrap',
          alignContent: 'center',
          gap: PILL_GAP,
          minWidth: 0,
          maxHeight: 2 * PILL_H + PILL_GAP,
          overflow: 'hidden',
        }}
      >
        {shown.map((r) => (
          <RoomPill key={r.id} room={r} readAt={readAt} onFailed={setFailed} />
        ))}
        {more && (
          <button
            type="button"
            onClick={expand}
            title="Open Hue for every room"
            style={{
              ...plain,
              ...pillBox,
              padding: '0 8px',
              border: '1px dashed var(--wb-control-border)',
              color: 'var(--wb-text-muted)',
              fontSize: 11.5,
              fontWeight: 600,
            }}
          >
            +{rooms.length - shown.length}
          </button>
        )}
      </div>
      <AllLights data={data} readAt={readAt} onFailed={setFailed} />
      {failed !== null && (
        <p
          role="alert"
          title={failed}
          style={{
            ...warn,
            position: 'absolute',
            inset: 'auto 0 -2px 0',
            margin: 0,
            padding: '2px 0',
            background: 'var(--wb-window-bg)',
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

/** The shape every pill on the card shares. */
const pillBox: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  height: PILL_H,
  borderRadius: PILL_H / 2,
  flex: 'none',
  maxWidth: '100%',
  transition: 'background-color 160ms, border-color 160ms, color 160ms',
}

/**
 * One room on the card: a pill that is its switch, through hue.apply. Its own action, so a click
 * on another room never loses this one's answer; it shows the asked state while the call is out
 * and until a dashboard read after it arrives, or goes back at once when the call fails.
 */
function RoomPill(props: {
  room: Room
  /** When the dashboard was last read (the query's own time): it moves on every read. */
  readAt: number
  onFailed: (message: string | null) => void
}) {
  const { room: r, onFailed } = props
  const change = useAction(apply, { invalidates: [dashboard] })
  const { ring, focus } = useFocusRing()
  // What was asked, and the dashboard read it was asked against: a room the bridge took but
  // didn't change (its lights cut at the wall) shows as it is once the next read comes.
  const [asked, setAsked] = useState<{ on: boolean; at: number } | null>(null)
  const on = asked !== null && (change.isPending || asked.at === props.readAt) ? asked.on : r.anyOn
  const colour = r.colors[0] ?? UNSATURATED
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={`${r.name} on`}
      title={`${r.name}: ${on ? 'on' : 'off'}`}
      {...focus}
      onClick={() => {
        const next = !on
        setAsked({ on: next, at: props.readAt })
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
      style={{
        ...plain,
        ...pillBox,
        gap: 6,
        padding: '0 9px 0 7px',
        border: `1px solid ${on ? `color-mix(in srgb, ${colour} 42%, transparent)` : 'var(--wb-card-border)'}`,
        backgroundColor: on
          ? `color-mix(in srgb, ${colour} 15%, transparent)`
          : 'var(--wb-card-bg)',
        color: on ? 'var(--wb-text)' : 'var(--wb-text-muted)',
        ...ring,
      }}
    >
      <span
        aria-hidden
        style={{
          width: 6,
          height: 6,
          borderRadius: 3,
          flex: 'none',
          background: on ? colour : 'transparent',
          boxShadow: on ? `0 0 6px ${colour}` : 'inset 0 0 0 1px var(--wb-text-faint)',
          transition: 'background 160ms, box-shadow 160ms',
        }}
      />
      <span
        style={{
          minWidth: 0,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          fontSize: 12,
          fontWeight: 600,
          lineHeight: `${String(PILL_H)}px`,
        }}
      >
        {r.name}
      </span>
    </button>
  )
}

/**
 * The power button beside the rooms: every light off, saving how each was (hue.switchAll), and
 * back as they were. Lit while any light is on; it shows the asked state until the next read.
 */
function AllLights(props: {
  data: Dashboard
  readAt: number
  onFailed: (message: string | null) => void
}) {
  const { data, readAt, onFailed } = props
  const change = useAction(switchAll, { invalidates: [dashboard] })
  const { ring, focus } = useFocusRing()
  const [asked, setAsked] = useState<{ on: boolean; at: number } | null>(null)
  const anyOn = data.lightsOn > 0
  const on = asked !== null && (change.isPending || asked.at === readAt) ? asked.on : anyOn
  const back = data.restorable
  const title = on
    ? 'Turn every light off'
    : back > 0
      ? `Bring ${String(back)} ${back === 1 ? 'light' : 'lights'} back as they were`
      : 'Turn every light on'
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label="All lights on"
      title={title}
      {...focus}
      onClick={() => {
        const next = !on
        setAsked({ on: next, at: readAt })
        change.mutate(
          { on: next },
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
      style={{
        ...plain,
        display: 'grid',
        placeItems: 'center',
        width: 26,
        height: 26,
        flex: 'none',
        borderRadius: 13,
        border: `1px solid ${on ? 'var(--wb-control-border)' : 'var(--wb-card-border)'}`,
        backgroundColor: on ? 'var(--wb-control-hover-bg)' : 'transparent',
        color: on ? 'var(--wb-text)' : 'var(--wb-text-faint)',
        transition: 'background-color 160ms, border-color 160ms, color 160ms',
        ...ring,
      }}
    >
      <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden>
        <path
          d="M8 1.75v5.5M4.4 3.9a5 5 0 1 0 7.2 0"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
        />
      </svg>
    </button>
  )
}

/** The cards this portal draws in a slot window, by glance view id (manifest.ts). */
export const cards = { rooms: RoomsCard }
