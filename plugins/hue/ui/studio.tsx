// The Lights studio (#938): the body when it has the room, from STUDIO_FROM px wide (the hub
// screen's page, the console's grown pane). The rooms in a column on the left, Describe a mood
// under them; the selected room on the stage: its name, state and on-for time, its light rules
// as chips (rules.tsx), a big brightness slider, its switch, the animation running there, its
// lights as tiles that glow in their own colours, each with its rule chips, and the panels
// (themes, animations, scenes). Rules for every light sit under the stage, as under the pane's
// rows.
// From SPLIT_FROM px the stage splits, the lights on the left and the panels on the right.
// Chrome stays in the family's tokens; the lights' own colours are the content and glow.
import { useOwner } from '@silas/sdk/react'
import { Button, Num, Slider, Toggle, useFocusRing, useNow } from '@silas/ui'
import { useId, useState, type CSSProperties, type KeyboardEvent } from 'react'
import type { Light, Room, RunningEffect } from '../contract.ts'
import { EffectsPanel, RunningLine } from './effects.tsx'
import { EveryLightRules, RuleChips, RulePanels } from './rules.tsx'
import {
  colourName,
  cut,
  dotStyle,
  glow,
  label,
  MoodFold,
  muted,
  onFor,
  percent,
  Picker,
  plain,
  pressed,
  RoomColourButton,
  stateLine,
  UNSATURATED,
  unpressed,
  warn,
  type ApplyInput,
  type Dashboard,
} from './shared.tsx'
import { ThemesPanel, type Target } from './themes.tsx'

/**
 * From this wide (the widget's own box) the body is the studio: the console's grown pane (680 px,
 * the manifest's `wide`) gives the body 638, its padding (2 x 20) and the frame's border (2 x 1)
 * taken (#1287). Once the studio, it stays down to 24 px less (useBox), still over the plain pane's
 * 613, where the body is rows.
 */
export const STUDIO_FROM = 638
/** From this wide the stage splits: the lights on the left, the panels on the right. */
const SPLIT_FROM = 1100

type Tab = 'themes' | 'animations' | 'scenes'
const TABS: readonly Tab[] = ['themes', 'animations', 'scenes']
const TAB_WORD: Record<Tab, string> = {
  themes: 'Themes',
  animations: 'Animations',
  scenes: 'Scenes',
}
type Scope = 'room' | 'all'

/** The animation the stage shows: its room's own, else one on every light. */
const runningOn = (effects: readonly RunningEffect[], room: string) =>
  effects.find((e) => e.room === room) ?? effects.find((e) => e.room === '0')

export function Studio(props: {
  data: Dashboard
  /** When the dashboard was last read (the query's own time): it moves on every read. */
  readAt: number
  /** Whether a change sent through `set` is still out. */
  pending: boolean
  width: number
  set: (input: ApplyInput) => void
}) {
  const { data, set } = props
  // The room the owner picked; until then the first that is lit.
  const [chosen, setChosen] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('themes')
  const [scope, setScope] = useState<Scope>('room')
  const room =
    data.rooms.find((r) => r.id === chosen) ?? data.rooms.find((r) => r.anyOn) ?? data.rooms[0]
  if (room === undefined) return null
  // Acting on the stage keeps its room there, so switching it off doesn't move the stage on.
  const act = (input: ApplyInput) => {
    setChosen(room.id)
    set(input)
  }
  return (
    <div
      // The bridge isn't answering: the rooms kept from its last answer are dimmed, so the
      // studio agrees with the error line that these are old values.
      data-stale={data.error !== null ? '' : undefined}
      style={{ opacity: data.error !== null ? 0.55 : undefined }}
    >
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '240px minmax(0, 1fr)',
          gap: 16,
          alignItems: 'start',
        }}
      >
        {/* The mood box under the rooms, in their column, not below the whole stage (#1504). */}
        <div style={{ minWidth: 0 }}>
          <RoomList
            rooms={data.rooms}
            effects={data.effects}
            selected={room.id}
            onSelect={setChosen}
            set={set}
          />
          <MoodFold />
        </div>
        <Stage
          key={room.id}
          room={room}
          data={data}
          readAt={props.readAt}
          pending={props.pending}
          split={props.width >= SPLIT_FROM}
          set={act}
          tab={tab}
          onTab={setTab}
          scope={scope}
          onScope={setScope}
        />
      </div>
      <EveryLightRules rooms={data.rooms} style={{ marginTop: 16 }} />
    </div>
  )
}

function RoomList(props: {
  rooms: readonly Room[]
  effects: readonly RunningEffect[]
  selected: string
  onSelect: (id: string) => void
  set: (input: ApplyInput) => void
}) {
  return (
    <div
      role="group"
      aria-label="Rooms"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        padding: 6,
        borderRadius: 'var(--wb-card-radius)',
        background: 'var(--wb-card-bg)',
        border: '1px solid var(--wb-card-border)',
      }}
    >
      {props.rooms.map((r) => (
        <RoomPick
          key={r.id}
          room={r}
          current={r.id === props.selected}
          animated={props.effects.some((e) => e.room === r.id)}
          onSelect={() => {
            props.onSelect(r.id)
          }}
          set={props.set}
        />
      ))}
    </div>
  )
}

/** One room in the column: its glow, name and state select it for the stage; its switch. */
function RoomPick(props: {
  room: Room
  current: boolean
  animated: boolean
  onSelect: () => void
  set: (input: ApplyInput) => void
}) {
  const { room: r } = props
  const ring = useFocusRing()
  const stateId = useId()
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '7px 8px',
        borderRadius: 10,
        background: props.current ? 'var(--wb-control-bg)' : undefined,
        boxShadow: props.current ? 'inset 2px 0 0 var(--wb-text-secondary)' : undefined,
      }}
    >
      <span aria-hidden style={dotStyle(r, 14)} />
      <button
        type="button"
        aria-current={props.current ? 'true' : undefined}
        aria-label={r.type === 'Zone' ? `${r.name} (zone)` : r.name}
        aria-describedby={stateId}
        onClick={props.onSelect}
        {...ring.focus}
        style={{
          ...plain,
          display: 'block',
          flex: 1,
          minWidth: 0,
          borderRadius: 6,
          ...ring.ring,
        }}
      >
        <span
          style={{
            ...cut,
            display: 'block',
            fontSize: 13,
            fontWeight: 600,
            color: props.current ? 'var(--wb-text)' : 'var(--wb-text-secondary)',
          }}
        >
          {r.name}
          {r.type === 'Zone' && <span style={{ ...muted, marginLeft: 6 }}>ZONE</span>}
        </span>
        <span id={stateId} style={{ ...muted, ...cut, display: 'block' }}>
          {stateLine(r, props.animated ? ' · animating' : '')}
        </span>
      </button>
      <Toggle
        checked={r.anyOn}
        label={`${r.name} on`}
        onChange={(on) => {
          props.set({ kind: 'room', id: r.id, on })
        }}
      />
    </div>
  )
}

/** The stage's surface: a wash of the room's own colours, as strong as it is bright. */
function stageStyle(r: Room): CSSProperties {
  const base: CSSProperties = {
    background: 'var(--wb-card-bg)',
    border: '1px solid var(--wb-card-border)',
  }
  const [a, b = a, c = b] = r.colors
  if (!r.anyOn || a === undefined || b === undefined || c === undefined) return base
  const level = r.bri === null ? 0.6 : r.bri / 254
  const strength = 8 + 20 * level
  return {
    ...base,
    background: [
      `radial-gradient(70% 120% at 0% 0%, ${glow(a, strength)}, transparent 70%)`,
      `radial-gradient(60% 110% at 100% 0%, ${glow(b, strength * 0.8)}, transparent 70%)`,
      `radial-gradient(90% 70% at 50% 100%, ${glow(c, strength * 0.45)}, transparent 75%)`,
      'var(--wb-card-bg)',
    ].join(', '),
  }
}

function Stage(props: {
  room: Room
  data: Dashboard
  readAt: number
  pending: boolean
  split: boolean
  set: (input: ApplyInput) => void
  tab: Tab
  onTab: (tab: Tab) => void
  scope: Scope
  onScope: (scope: Scope) => void
}) {
  const { room: r, set } = props
  const owner = useOwner()
  const now = useNow()
  const heading = useId()
  // The light whose controls are open under the tiles, or "room" for the room's colour.
  const [picked, setPicked] = useState<string | null>(null)
  // The slider's own level: while it moves, until a new room comes; once let go, while the
  // change is out and until a dashboard read after it arrives. Not until a new room only: a read
  // that finds the room unchanged keeps the same object (the query keeps equal data as it was),
  // so a level the bridge took but didn't carry out would have shown for good.
  const [moving, setMoving] = useState<{ v: number; of: Room; at: number | null } | null>(null)
  const held =
    moving !== null &&
    (moving.at === null ? moving.of === r : props.pending || moving.at === props.readAt)
  const bri = held ? moving.v : (r.bri ?? 254)
  const running = runningOn(props.data.effects, r.id)
  const light = r.lights.find((l) => l.id === picked)
  // The bulb the room's picker starts from: its first colour bulb that is on, else its first.
  const colour = r.lights.filter((l) => l.kind === 'color' && l.reachable)
  const lead = colour.find((l) => l.on) ?? colour[0]
  return (
    <section
      aria-labelledby={heading}
      style={{
        ...stageStyle(r),
        minWidth: 0,
        padding: 20,
        borderRadius: 'var(--wb-card-radius)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h2 id={heading} style={{ ...cut, margin: 0, fontSize: 22, fontWeight: 650 }}>
            {r.name}
          </h2>
          <p style={{ ...muted, ...cut, fontSize: 12, margin: '2px 0 0' }}>
            {r.type === 'Zone' && 'Zone · '}
            {stateLine(r, onFor(r.onSince, now, owner?.timeZone))}
          </p>
        </div>
        <Toggle
          checked={r.anyOn}
          label={`${r.name} on`}
          onChange={(on) => {
            set({ kind: 'room', id: r.id, on })
          }}
        />
      </div>
      {/* The room's light rules, as on its row in the pane (ADR-0068 decision 3). */}
      <RuleChips target={{ kind: 'room', id: r.id }} room={r} add />
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 14 }}>
        <div style={{ flex: 1, minWidth: 0, opacity: r.anyOn ? 1 : 0.5 }}>
          <Slider
            label={`${r.name} brightness`}
            min={1}
            max={254}
            value={bri}
            onChange={(v) => {
              setMoving({ v, of: r, at: null })
            }}
            onCommit={(v) => {
              setMoving({ v, of: r, at: props.readAt })
              set({ kind: 'room', id: r.id, on: true, bri: v })
            }}
          />
        </div>
        <span style={{ minWidth: 44, textAlign: 'right', fontSize: 15, fontWeight: 600 }}>
          <Num>{`${String(percent(bri))}%`}</Num>
        </span>
        <RoomColourButton
          room={r}
          open={picked === 'room'}
          onToggle={() => {
            setPicked(picked === 'room' ? null : 'room')
          }}
        />
      </div>
      {running !== undefined && (
        <RunningLine effect={running} room={r} timeZone={owner?.timeZone} />
      )}
      <div
        style={
          props.split
            ? {
                display: 'grid',
                gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 1fr)',
                gap: 24,
                alignItems: 'start',
                marginTop: 18,
              }
            : { marginTop: 18 }
        }
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ ...label, margin: '0 2px 8px' }}>Lights</div>
          {r.lights.length === 0 ? (
            <p style={{ ...muted, margin: 0 }}>No lights in {r.name}.</p>
          ) : (
            <div
              role="group"
              aria-label={`${r.name} lights`}
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))',
                gap: 10,
              }}
            >
              {r.lights.map((l) => (
                <LightTile
                  key={l.id}
                  light={l}
                  open={picked === l.id}
                  onOpen={() => {
                    setPicked(picked === l.id ? null : l.id)
                  }}
                  set={set}
                />
              ))}
            </div>
          )}
          {/* A tile's open rule or builder sits under the tiles, too wide for a tile. */}
          {r.lights.map((l) => (
            <RulePanels key={l.id} target={{ kind: 'light', id: l.id }} light={l} />
          ))}
          {/* The open light's controls sit under the tiles (#938), as a row's sit under it. */}
          {light !== undefined && (
            <Picker
              key={light.id}
              name={light.name}
              kind={light.kind}
              ct={light.ct}
              start={{
                hue: light.hue ?? 8000,
                sat: light.sat ?? 140,
                ct: light.ctNow ?? 366,
                bri: light.bri ?? 254,
              }}
              onApply={(state) => {
                set({ kind: 'light', id: light.id, ...state })
              }}
              onClose={() => {
                setPicked(null)
              }}
            />
          )}
          {picked === 'room' && (
            <Picker
              key="room"
              name={r.name}
              kind="color"
              ct={{ min: 153, max: 500 }}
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
                setPicked(null)
              }}
            />
          )}
        </div>
        <Panels
          room={r}
          data={props.data}
          set={set}
          tab={props.tab}
          onTab={props.onTab}
          scope={props.scope}
          onScope={props.onScope}
          style={props.split ? undefined : { marginTop: 22 }}
        />
      </div>
    </section>
  )
}

/** A light's bulb on its tile: a soft glow in its own colour, as strong as it is bright. */
function bulb(c: string | null, level: number): CSSProperties {
  const base: CSSProperties = {
    width: 40,
    height: 40,
    borderRadius: 20,
    flex: 'none',
    transition:
      'box-shadow var(--wb-motion-bar) var(--wb-ease-out), opacity var(--wb-motion-bar) var(--wb-ease-out)',
  }
  if (c === null) return { ...base, background: 'var(--wb-chart-empty)' }
  return {
    ...base,
    background: `radial-gradient(circle at 50% 42%, color-mix(in srgb, ${c} 45%, ${UNSATURATED}) 0%, ${c} 48%, ${glow(c, 75)} 100%)`,
    boxShadow: `0 0 ${String(Math.round(10 + 26 * level))}px ${String(Math.round(2 + 6 * level))}px ${glow(c, 25 + 45 * level)}`,
    opacity: 0.55 + 0.45 * level,
  }
}

/** One light: its glow, name, brightness and switch; a click opens its controls. */
function LightTile(props: {
  light: Light
  open: boolean
  onOpen: () => void
  set: (input: ApplyInput) => void
}) {
  const { light: l } = props
  const ring = useFocusRing()
  const stateId = useId()
  const on = l.on && l.reachable
  const c = on ? l.color : null
  const level = on && l.bri !== null ? l.bri / 254 : 0
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        minWidth: 0,
        padding: 12,
        borderRadius: 12,
        background:
          c === null
            ? 'var(--wb-card-bg)'
            : `radial-gradient(120% 90% at 30% 0%, ${glow(c, 6 + 16 * level)}, transparent 70%), var(--wb-card-bg)`,
        border: `1px solid ${props.open ? 'var(--wb-text-secondary)' : 'var(--wb-card-border)'}`,
      }}
    >
      <button
        type="button"
        aria-label={l.name}
        aria-expanded={props.open}
        aria-describedby={stateId}
        title={l.reachable ? `${l.name}: colour and brightness` : undefined}
        disabled={!l.reachable}
        onClick={props.onOpen}
        {...ring.focus}
        style={{
          ...plain,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-start',
          gap: 10,
          minWidth: 0,
          borderRadius: 8,
          cursor: l.reachable ? 'pointer' : 'default',
          ...ring.ring,
        }}
      >
        <span aria-hidden style={bulb(c, level)} />
        <span
          style={{
            ...cut,
            maxWidth: '100%',
            fontSize: 13,
            fontWeight: 600,
            opacity: l.reachable ? 1 : 0.6,
          }}
        >
          {l.name}
        </span>
      </button>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span
          id={stateId}
          style={{ ...(l.reachable ? muted : warn), ...cut, flex: 1, minWidth: 0 }}
        >
          {!l.reachable ? (
            'Not reachable'
          ) : !on ? (
            'Off'
          ) : (
            <>
              {l.bri !== null && <Num>{`${String(percent(l.bri))}%`}</Num>}
              {c !== null && `${l.bri !== null ? ' · ' : ''}${colourName(c)}`}
            </>
          )}
        </span>
        <Toggle
          checked={on}
          label={`${l.name} on`}
          disabled={!l.reachable}
          onChange={(next) => {
            props.set({ kind: 'light', id: l.id, on: next })
          }}
        />
      </div>
      <RuleChips target={{ kind: 'light', id: l.id }} light={l} add panels={false} />
    </div>
  )
}

/** A panel's tab: its word, underlined while it shows; the arrows move between them. */
function TabButton(props: { tab: Tab; selected: boolean; ids: string; onSelect: () => void }) {
  const ring = useFocusRing()
  return (
    <button
      type="button"
      role="tab"
      id={`${props.ids}-${props.tab}`}
      aria-selected={props.selected}
      aria-controls={`${props.ids}-panel`}
      tabIndex={props.selected ? 0 : -1}
      onClick={props.onSelect}
      {...ring.focus}
      style={{
        ...plain,
        padding: '4px 2px 6px',
        fontSize: 13,
        fontWeight: 600,
        color: props.selected ? 'var(--wb-text)' : 'var(--wb-text-muted)',
        borderBottom: `2px solid ${props.selected ? 'var(--wb-text)' : 'transparent'}`,
        ...ring.ring,
      }}
    >
      {TAB_WORD[props.tab]}
    </button>
  )
}

/** Themes, Animations and Scenes, one at a time; themes and animations go to the scope. */
function Panels(props: {
  room: Room
  data: Dashboard
  set: (input: ApplyInput) => void
  tab: Tab
  onTab: (tab: Tab) => void
  scope: Scope
  onScope: (scope: Scope) => void
  style?: CSSProperties | undefined
}) {
  const { room, tab } = props
  const ids = useId()
  const target: Target =
    props.scope === 'all' ? { id: '0', name: 'every light' } : { id: room.id, name: room.name }
  const running = props.data.effects.find((e) => e.room === target.id)
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (step === 0) return
    e.preventDefault()
    const next = TABS[(TABS.indexOf(tab) + step + TABS.length) % TABS.length] ?? tab
    props.onTab(next)
    document.getElementById(`${ids}-${next}`)?.focus()
  }
  return (
    <div style={{ minWidth: 0, ...props.style }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
          marginBottom: 12,
        }}
      >
        <div
          role="tablist"
          aria-label="Studio"
          onKeyDown={keys}
          style={{ display: 'flex', gap: 16 }}
        >
          {TABS.map((t) => (
            <TabButton
              key={t}
              tab={t}
              selected={tab === t}
              ids={ids}
              onSelect={() => {
                props.onTab(t)
              }}
            />
          ))}
        </div>
        <span style={{ flex: 1 }} />
        {tab !== 'scenes' && (
          <div role="group" aria-label="Apply to" style={{ display: 'flex', gap: 4 }}>
            {(['room', 'all'] as const).map((s) => (
              <Button
                key={s}
                aria-pressed={props.scope === s}
                style={props.scope === s ? pressed : unpressed}
                onClick={() => {
                  props.onScope(s)
                }}
              >
                {s === 'room' ? 'This room' : 'Every light'}
              </Button>
            ))}
          </div>
        )}
      </div>
      <div role="tabpanel" id={`${ids}-panel`} aria-labelledby={`${ids}-${tab}`}>
        {tab === 'themes' && <ThemesPanel room={room} target={target} />}
        {tab === 'animations' && (
          // Its own choices for each target, starting from what runs there.
          <EffectsPanel key={target.id} room={room} target={target} running={running} />
        )}
        {tab === 'scenes' && <ScenesPanel room={room} set={props.set} />}
      </div>
    </div>
  )
}

/** One bridge scene: its lights' colours as a bar, and its name. */
function SceneCard(props: { scene: Room['scenes'][number]; onApply: () => void }) {
  const { scene: s } = props
  const ring = useFocusRing()
  const first = s.swatches[0]
  return (
    <button
      type="button"
      aria-label={s.name}
      onClick={props.onApply}
      {...ring.focus}
      style={{
        ...plain,
        display: 'block',
        minWidth: 0,
        padding: 8,
        borderRadius: 12,
        background: 'var(--wb-card-bg)',
        border: '1px solid var(--wb-card-border)',
        ...ring.ring,
      }}
    >
      <span
        aria-hidden
        style={{
          display: 'block',
          height: 22,
          borderRadius: 8,
          background:
            first === undefined
              ? 'var(--wb-chart-empty)'
              : s.swatches.length === 1
                ? first
                : `linear-gradient(90deg, ${s.swatches.join(', ')})`,
          boxShadow: first === undefined ? undefined : `0 6px 18px -8px ${glow(first, 70)}`,
        }}
      />
      <span style={{ ...cut, display: 'block', marginTop: 8, fontSize: 13, fontWeight: 600 }}>
        {s.name}
      </span>
    </button>
  )
}

/** The room's bridge scenes; a click sets the room to one. */
function ScenesPanel(props: { room: Room; set: (input: ApplyInput) => void }) {
  const { room } = props
  if (room.scenes.length === 0) {
    return <p style={{ ...muted, margin: 0 }}>The bridge has no scenes for {room.name}.</p>
  }
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))',
        gap: 8,
      }}
    >
      {room.scenes.map((s) => (
        <SceneCard
          key={s.id}
          scene={s}
          onApply={() => {
            props.set({ kind: 'room', id: room.id, scene: s.id })
          }}
        />
      ))}
    </div>
  )
}
