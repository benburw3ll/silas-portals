// A medium size per glance slot (#583, docs/design/desktop-scene.md section 16, Proposed):
// prototype.html?slots=medium, drawn on the tower door. Each slot's chevron hangs a brass-edged
// plate under it that draws the slot's own projection larger; several hang at once, the rail
// never moves, and the hub screen starts under the lowest plate. Nothing here calls a portal: a
// plate is drawn from the view's payload, and its one control asks for the portal's body as the
// chevron does today. All state is in the URL hash, beside the door's own (frame, belt, state,
// guides, shot): medium=0,2 (the open slots), views=still,graph,due (a shape per slot),
// fields=today (only what today's payloads carry), hub=1 (the hub screen's place), body=1 (a
// stand-in for the body a plate's "Open" asks for), rail=today (the rail where the shell puts it
// now). Dev only.
import type { DueGlance } from '@silas/sdk'
import { Glance, OrbGlyph, useArtSlots, type GlanceState } from '@silas/ui'
import { useId, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { GateDoor, type DoorRail } from '../gate-door/GateDoor.tsx'
import type { Rect } from '../geometry.ts'
import { DEFAULT_VIEWS, NOW, VIEW_KINDS, VIEWS, type Pair, type SlotView } from './data.ts'
import { bodyUnder, HANG, placeDoorMedium } from './geometry.ts'
import s from './medium.module.css'

interface Page {
  medium: number[]
  views: SlotView['kind'][]
  /** `today`: only what the payloads carry today; `later`: with the fields section 16 names. */
  fields: 'today' | 'later'
  hub: boolean
  rail: 'beside' | 'today'
  /** The slot whose portal's body is open under the plates (the stand-in), or none. */
  body: number | null
}

/** The hash's keys this page owns; a key the hash leaves out keeps its last value. */
function read(prev: Page, hash: string): Page {
  const q = new URLSearchParams(hash.slice(1))
  const list = (key: string) => (q.get(key) ?? '').split(',').filter((x) => x !== '')
  const views = list('views').filter((v): v is SlotView['kind'] =>
    (VIEW_KINDS as string[]).includes(v),
  )
  return {
    medium: q.has('medium')
      ? list('medium')
          .map(Number)
          .filter((n) => Number.isInteger(n) && n >= 0)
      : prev.medium,
    views: q.has('views') && views.length > 0 ? views : prev.views,
    fields: q.has('fields') ? (q.get('fields') === 'today' ? 'today' : 'later') : prev.fields,
    hub: q.has('hub') ? q.get('hub') === '1' : prev.hub,
    rail: q.has('rail') ? (q.get('rail') === 'today' ? 'today' : 'beside') : prev.rail,
    body: q.has('body')
      ? /^[0-9]+$/.test(q.get('body') ?? '')
        ? Number(q.get('body'))
        : null
      : prev.body,
  }
}

let page = read(
  { medium: [], views: DEFAULT_VIEWS, fields: 'later', hub: false, rail: 'beside', body: null },
  location.hash,
)
const subscribe = (cb: () => void) => {
  const on = () => {
    page = read(page, location.hash)
    cb()
  }
  window.addEventListener('hashchange', on)
  return () => {
    window.removeEventListener('hashchange', on)
  }
}

/** Sets one of this page's keys in the hash and leaves the door's keys as they are. */
function setKey(key: keyof Page, value: string) {
  const q = new URLSearchParams(location.hash.slice(1))
  q.set(key, value)
  location.hash = q.toString().replaceAll('%2C', ',')
}

const place = (r: Rect): CSSProperties => ({
  left: r.x,
  top: r.y,
  width: r.width,
  height: r.height,
})

const clock = (at: Date) => at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
const day = (at: Date) => at.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
/** "6:30 PM" today, "Tomorrow" or the weekday after that. */
const dayWord = (at: Date) => {
  const days = Math.round(
    (new Date(at).setHours(0, 0, 0, 0) - new Date(NOW).setHours(0, 0, 0, 0)) / 86_400_000,
  )
  if (days === 0) return 'Today'
  if (days === 1) return 'Tomorrow'
  return at.toLocaleDateString('en-US', { weekday: 'long' })
}

/** What a plate leaves blank when a field it would draw does not exist yet. */
function Later({ field, what }: { field: string; what: string }) {
  return (
    <p className={s.later}>
      <code>{field}</code> {what}
    </p>
  )
}

function Pairs({ pairs, columns }: { pairs: Pair[]; columns: number }) {
  return (
    <dl className={s.pairs} style={{ gridTemplateColumns: `repeat(${String(columns)}, 1fr)` }}>
      {pairs.map((p) => (
        <div key={p.label}>
          <dt>{p.label}</dt>
          <dd>{p.value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** The graph with its axis: the points' own lowest, middle and highest value and their days. */
function Chart({
  points,
  width,
  height,
}: {
  points: { at: string; value: number }[]
  width: number
  height: number
}) {
  const area = useId()
  const values = points.map((p) => p.value)
  const [lo, hi] = [Math.min(...values), Math.max(...values)]
  const span = hi - lo || 1
  const decimals = values.some((v) => !Number.isInteger(v)) ? 1 : 0
  const [left, top, foot] = [38, 8, 20]
  const [w, h] = [width - left - 6, height - top - foot]
  const xy = values.map((v, i): [number, number] => [
    left + (i * w) / Math.max(1, values.length - 1),
    top + h * (1 - (v - lo) / span),
  ])
  const path = xy
    .map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`)
    .join(' ')
  const last = xy.at(-1) ?? [left, top]
  const first = points[0]
  const final = points.at(-1)
  return (
    <svg
      className={s.chart}
      viewBox={`0 0 ${String(width)} ${String(height)}`}
      width={width}
      height={height}
      role="img"
      aria-label={`From ${lo.toFixed(decimals)} to ${hi.toFixed(decimals)}`}
    >
      <defs>
        <linearGradient id={area} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="rgb(150 90 255)" stopOpacity="0.5" />
          <stop offset="1" stopColor="rgb(150 90 255)" stopOpacity="0" />
        </linearGradient>
      </defs>
      {[hi, (hi + lo) / 2, lo].map((v, i) => {
        const y = top + (h * i) / 2
        return (
          <g key={i}>
            <line className={s.grid} x1={left} x2={left + w} y1={y} y2={y} />
            <text className={s.tick} x={left - 8} y={y} textAnchor="end" dominantBaseline="central">
              {v.toFixed(decimals)}
            </text>
          </g>
        )
      })}
      <path
        fill={`url(#${area})`}
        d={`${path} L${String(left + w)} ${String(top + h)} L${String(left)} ${String(top + h)} Z`}
      />
      <path className={s.curve} d={path} />
      <circle className={s.now} cx={last[0]} cy={last[1]} r="4.5" />
      {first !== undefined && (
        <text className={s.tick} x={left} y={height - 4}>
          {day(new Date(first.at))}
        </text>
      )}
      {final !== undefined && (
        <text className={s.tick} x={left + w} y={height - 4} textAnchor="end">
          {day(new Date(final.at))}
        </text>
      )}
    </svg>
  )
}

function DueRow({ item }: { item: DueGlance }) {
  const at = item.at == null ? null : new Date(item.at)
  return (
    <li>
      <time>{at === null ? '' : clock(at)}</time>
      <b>{item.title}</b>
      <span>{at === null ? item.state : `${dayWord(at)} · ${item.state}`}</span>
    </li>
  )
}

/** One view at medium size: the same projection the slot shows, drawn larger. */
function Content({ view, rect, later }: { view: SlotView; rect: Rect; later: boolean }) {
  if (view.kind === 'still') {
    return (
      <>
        <img className={s.still} src={view.src} alt={view.payload.caption} draggable={false} />
        <div className={s.caption}>
          <strong>{view.payload.caption}</strong>
          <span>
            {view.payload.state} · <time>{clock(view.updatedAt)}</time>
          </span>
        </div>
      </>
    )
  }
  if (view.kind === 'graph') {
    return (
      <>
        <div className={s.figure}>
          <strong>{view.payload.value}</strong>
          <span>{view.payload.change}</span>
        </div>
        <Chart points={view.payload.points} width={rect.width - 32} height={rect.height - 172} />
        {later ? (
          <Pairs pairs={view.later.stats} columns={3} />
        ) : (
          <Later field="stats" what="up to three values the portal words" />
        )}
      </>
    )
  }
  if (view.kind === 'due') {
    const at = view.payload.at == null ? null : new Date(view.payload.at)
    return (
      <>
        <div className={s.due}>
          {at !== null && (
            <time className={s.badge}>
              <b>{clock(at).replace(/\s?[AP]M$/, '')}</b>
              <i>{clock(at).slice(-2)}</i>
            </time>
          )}
          <div>
            <strong>{view.payload.title}</strong>
            <span>
              {at === null ? view.payload.state : `${dayWord(at)} · ${view.payload.state}`}
            </span>
          </div>
        </div>
        <span className={s.eyebrow}>Then</span>
        {later ? (
          <ul className={s.next}>
            {view.later.next.map((item) => (
              <DueRow key={item.title} item={item} />
            ))}
          </ul>
        ) : (
          <Later field="next" what="the three items after this one" />
        )}
      </>
    )
  }
  if (view.kind === 'line') {
    return (
      <>
        <p className={s.line}>
          <i style={{ background: `var(--wb-tone-${view.payload.tone})` }} aria-hidden="true" />
          {view.payload.value}
        </p>
        {later ? (
          <Pairs pairs={view.later.values} columns={2} />
        ) : (
          <Later field="values" what="up to four of the portal’s compact values" />
        )}
      </>
    )
  }
  return null
}

const OpenGlyph = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
    <path
      d="M9.5 2.5h4v4M13.5 2.5 8.5 7.5M6.5 13.5h-4v-4M2.5 13.5l5-5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

/** The plate hung under a slot: a header with the one control, then the view. */
function Plate({
  view,
  rect,
  offline,
  later,
  onOpen,
}: {
  view: SlotView
  rect: Rect
  offline: boolean
  later: boolean
  onOpen: () => void
}) {
  return (
    <section
      className={s.plate}
      style={place(rect)}
      aria-label={`${view.portal}: ${view.label}`}
      data-medium={view.kind}
    >
      {/* The chains reach up through the gap to the slot's frame. */}
      <span className={s.chainL} style={{ height: HANG }} aria-hidden="true" />
      <span className={s.chainR} style={{ height: HANG }} aria-hidden="true" />
      <header>
        <span className={s.chip}>
          <OrbGlyph name={view.glyph} size={18} />
        </span>
        <span className={s.label}>{view.label}</span>
        <button
          type="button"
          className={s.open}
          aria-label={`Open ${view.portal}`}
          onClick={onOpen}
        >
          Open
          <OpenGlyph />
        </button>
      </header>
      <div className={s.content} data-kind={view.kind}>
        {offline ? (
          <div className={s.state}>
            <strong>Offline</strong>
            <span>The last state is not shown as current.</span>
          </div>
        ) : (
          <Content view={view} rect={rect} later={later} />
        )}
      </div>
    </section>
  )
}

/** One slot of the rail as the scene draws it: the frame, the view, and its chevron. */
function Slot({
  view,
  rect,
  index,
  state,
  able,
  open,
  why,
}: {
  view: SlotView
  rect: Rect
  index: number
  state: GlanceState
  able: boolean
  open: boolean
  why: string | null
}) {
  const { 'slot.frame': SlotFrame } = useArtSlots()
  const toggle = () => {
    const now = read(page, location.hash).medium
    const next = open ? now.filter((i) => i !== index) : [...now, index]
    setKey('medium', next.sort((a, b) => a - b).join(','))
  }
  return (
    <div className={s.slot} style={place(rect)} data-slot={index + 1}>
      <div className={s.frame} aria-hidden="true">
        <SlotFrame />
      </div>
      <div className={s.view}>
        <Glance
          shape={view.kind}
          state={state}
          payload={view.kind === 'card' ? null : view.payload}
          src={view.kind === 'still' ? view.src : null}
          portalName={view.portal}
          rect={rect}
          updatedAt={view.updatedAt}
          now={NOW}
          note="The portal’s own card runs here"
        />
      </div>
      {able && (
        <button
          type="button"
          className={s.expand}
          aria-label={`${open ? 'Fold' : 'Unfold'} ${view.portal}`}
          aria-expanded={open}
          onClick={toggle}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="M3.5 6 8 10.5 12.5 6" fill="none" stroke="currentColor" strokeWidth="1.8" />
          </svg>
        </button>
      )}
      {why !== null && <span className={s.why}>{why}</span>}
    </div>
  )
}

function Rail({ door, p }: { door: DoorRail; p: Page }): ReactNode {
  const views = door.scene.slots.map((_, i) => VIEWS[p.views[i] ?? DEFAULT_VIEWS[i] ?? 'line'])
  const cards = views.flatMap((v, i) => (v.kind === 'card' ? [i] : []))
  const plan = placeDoorMedium(door.workArea, door.scene, p.medium, cards, p.rail)
  const full = door.scene.hub
  const asked = p.body === null ? undefined : views[p.body]
  const askedSlot = p.body === null ? undefined : plan.slots[p.body]
  return (
    <>
      {plan.slots.map((rect, i) => {
        const view = views[i]
        if (view === undefined) return null
        const able = plan.able[i] === true
        const why =
          view.kind === 'card'
            ? 'A card has no medium size'
            : able
              ? null
              : 'No room here: the crown is under the rail'
        return (
          <Slot
            key={i}
            view={view}
            rect={rect}
            index={i}
            state={door.offline ? 'offline' : 'ready'}
            able={able}
            open={plan.views[i] != null}
            why={why}
          />
        )
      })}
      {plan.views.map((rect, i) => {
        const view = views[i]
        if (rect === null || view === undefined) return null
        return (
          <Plate
            key={i}
            view={view}
            rect={rect}
            offline={door.offline}
            later={p.fields === 'later'}
            onOpen={() => {
              setKey('body', String(i))
            }}
          />
        )
      })}
      {p.hub && plan.hub !== null && (
        <div className={s.hub} style={place(plan.hub)}>
          <span>
            {`The hub screen opens here: ${String(plan.hub.width)} by ${String(plan.hub.height)}`}
            {plan.hub.height < full.height &&
              ` (${String(full.height)} tall with every slot folded)`}
          </span>
        </div>
      )}
      {asked !== undefined && askedSlot !== undefined && asked.kind !== 'card' && (
        <section
          className={s.body}
          style={place(bodyUnder(door.workArea, askedSlot, plan.views))}
          aria-label={`${asked.portal}, its body`}
        >
          <header>
            <OrbGlyph name={asked.glyph} size={22} />
            <strong>{asked.portal}</strong>
            <button
              type="button"
              aria-label={`Close ${asked.portal}`}
              onClick={() => {
                setKey('body', '')
              }}
            >
              ×
            </button>
          </header>
          <p>The portal’s own body opens here, under the plates, in the one focus window.</p>
        </section>
      )}
    </>
  )
}

export function SlotsMedium() {
  const p = useSyncExternalStore(subscribe, () => page)
  return <GateDoor rail={(door) => <Rail door={door} p={p} />} />
}
