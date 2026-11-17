// The great ring (gate direction A), as a dev prototype: prototype.html?gate=ring with the hash
// parameters frame=landscape|portrait, belt=6|9|12 and state=idle|hover|body|offline (plus orb=<n>
// for which orb, empty=<n> for bare sockets, zoom=fit|1, chrome=0, clip=0, guides=0 and rm=1).
// Everything is placed by ./geometry.ts and drawn inside its region shapes: the scene is clipped
// to them, as the shell's window region cuts the real page.
import { OrbGlyph } from '@silas/ui'
import { useEffect, useMemo, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { MONITORS, workArea } from '../geometry.ts'
import { OFFLINE, PORTALS, summary, type Glance, type Portal } from './data.ts'
import { ORB, placeGate, type GatePlan, type Rect, type Shape, type Socket } from './geometry.ts'
import s from './gate-ring.module.css'

const FRAMES = ['landscape', 'portrait'] as const
const STATES = ['idle', 'hover', 'body', 'offline'] as const
const BELTS = [6, 9, 12]

interface View {
  frame: (typeof FRAMES)[number]
  belt: number
  state: (typeof STATES)[number]
  orb: number
  empty: number
  zoom: 'fit' | '1'
  chrome: boolean
  clip: boolean
  guides: boolean
  rm: boolean
}

function parse(hash: string): View {
  const q = new URLSearchParams(hash.slice(1))
  const pick = <T extends string>(k: string, all: readonly T[], d: T): T =>
    all.find((a) => a === q.get(k)) ?? d
  const int = (k: string, d: number, lo: number, hi: number) => {
    const v = Number(q.get(k) ?? d)
    return Number.isInteger(v) ? Math.max(lo, Math.min(v, hi)) : d
  }
  const flag = (k: string, d: boolean) => (q.get(k) === null ? d : q.get(k) === '1')
  const belt = int('belt', 9, 2, PORTALS.length)
  return {
    frame: pick('frame', FRAMES, 'landscape'),
    belt,
    state: pick('state', STATES, 'idle'),
    orb: int('orb', 3, 0, belt - 1),
    empty: int('empty', 0, 0, belt),
    zoom: pick('zoom', ['fit', '1'] as const, 'fit'),
    chrome: flag('chrome', true),
    clip: flag('clip', true),
    guides: flag('guides', true),
    rm: flag('rm', false),
  }
}

const go = (view: View, patch: Partial<View>) => {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries({ ...view, ...patch })) {
    q.set(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v))
  }
  history.replaceState(null, '', `#${q.toString()}`)
  window.dispatchEvent(new HashChangeEvent('hashchange'))
}

const onHash = (cb: () => void) => {
  window.addEventListener('hashchange', cb)
  window.addEventListener('resize', cb)
  return () => {
    window.removeEventListener('hashchange', cb)
    window.removeEventListener('resize', cb)
  }
}

const at = (r: Rect): CSSProperties => ({ left: r.x, top: r.y, width: r.width, height: r.height })
const n = (v: number) => String(Math.round(v * 100) / 100)

/** The region's shapes as one path, every part wound the same way so they add up. */
function regionPath(shapes: Shape[]): string {
  return shapes
    .map(({ kind, rect: r }) => {
      if (kind === 'rect') {
        return ['M', r.x, r.y, 'h', r.width, 'v', r.height, 'h', -r.width, 'Z']
          .map(String)
          .join(' ')
      }
      const [rx, ry] = [r.width / 2, r.height / 2]
      const arc = (dx: number) => ['a', rx, ry, 0, 1, 1, dx, 0]
      return ['M', r.x, r.y + ry, ...arc(r.width), ...arc(-r.width), 'Z'].map(String).join(' ')
    })
    .join(' ')
}

/** The figure's words, over its blank plates (packages/ui/src/art/parts.tsx, FIGURE_WORDS). */
const FIGURE_WORDS: [string, number, number, number][] = [
  ['AND', 250, 290, 30],
  ['OR', 250, 402, 30],
  ['IF-THEN', 285, 511, 27],
  ['A', 595, 153, 24],
  ['B', 657, 153, 24],
  ['OUT', 742, 153, 24],
]

/** Silas at his bench: the owner's figure layer, composed smaller and lower in the lens. */
function Bench({ rect, dim }: { rect: Rect; dim: boolean }) {
  return (
    <svg
      className={s.bench}
      style={at(rect)}
      viewBox="0 0 880 745"
      data-dim={dim}
      aria-hidden="true"
    >
      <image href="/scene/figure.webp" width="880" height="745" />
      {FIGURE_WORDS.map(([word, x, y, size]) => (
        <text key={word} x={x} y={y} fontSize={size} textAnchor="middle" dominantBaseline="central">
          {word}
        </text>
      ))}
    </svg>
  )
}

/**
 * The rail, drawn sharp over the raster ring: a brass rail through every socket, its rivets, a
 * dial of ticks in the gutter, one ember trace from the ring to each socket, and the crown.
 */
function Rail({ plan, live, hot }: { plan: GatePlan; live: boolean[]; hot: number | null }) {
  const c = plan.disc.width / 2
  const ring = plan.gate.width / 2
  const rail = plan.rail
  const pt = (r: number, deg: number): [number, number] => {
    const a = (deg * Math.PI) / 180
    return [c + r * Math.cos(a), c - r * Math.sin(a)]
  }
  const line = (r0: number, r1: number, deg: number) => {
    const [[x1, y1], [x2, y2]] = [pt(r0, deg), pt(r1, deg)]
    return { x1: n(x1), y1: n(y1), x2: n(x2), y2: n(y2) }
  }
  const bus = ring + 17
  return (
    <svg
      className={s.rail}
      style={at(plan.disc)}
      viewBox={`0 0 ${n(2 * c)} ${n(2 * c)}`}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="gr-brass" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#f3d897" />
          <stop offset="0.45" stopColor="#b8924f" />
          <stop offset="1" stopColor="#7a5b2a" />
        </linearGradient>
        <linearGradient id="gr-gem" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#e3c8ff" />
          <stop offset="0.5" stopColor="#9a5cff" />
          <stop offset="1" stopColor="#3b1680" />
        </linearGradient>
      </defs>
      {/* The dial: a tick every 3 degrees, a longer one every 15. */}
      {Array.from({ length: 120 }, (_, i) => (
        <line
          key={i}
          className={s.tick}
          {...line(ring + 5, ring + (i % 5 === 0 ? 12 : 9), i * 3)}
        />
      ))}
      <circle className={s.bus} cx={c} cy={c} r={bus} />
      {plan.sockets.map((socket, i) => {
        const [nx, ny] = pt(bus, socket.angle)
        const state = hot === i ? 'hot' : live[i] === true ? 'live' : 'dark'
        return (
          <g key={i} className={s.trace} data-state={state}>
            <line {...line(ring + 3, rail - ORB / 2 + 6, socket.angle)} />
            <rect
              x={n(nx - 4.5)}
              y={n(ny - 4.5)}
              width="9"
              height="9"
              transform={`rotate(${n(45 - socket.angle)} ${n(nx)} ${n(ny)})`}
            />
          </g>
        )
      })}
      <circle className={s.railShadow} cx={c} cy={c} r={rail} />
      <circle className={s.railBrass} cx={c} cy={c} r={rail} />
      <circle className={s.railLight} cx={c} cy={c} r={rail - 1.5} />
      {Array.from({ length: 72 }, (_, i) => {
        const [x, y] = pt(rail, i * 5 + 2.5)
        return <circle key={i} className={s.rivet} cx={n(x)} cy={n(y)} r="1.7" />
      })}
      <g transform={`translate(${n(c)} ${n(c - rail)})`}>
        <path className={s.crownWing} d="M-34 -3h22l5 3-5 3h-22zM34 -3h-22l-5 3 5 3h22z" />
        <path className={s.crown} d="M0 -13 9 0 0 13-9 0z" />
      </g>
    </svg>
  )
}

/** A socket's setting: iron seat, brass bezel, the state ring and four claws. */
function Bezel({ tone, empty }: { tone: string; empty: boolean }) {
  const claws = [45, 135, 225, 315]
  return (
    <svg className={s.bezel} viewBox="0 0 80 80" aria-hidden="true">
      <circle className={s.halo} cx="40" cy="40" r="38.2" />
      <circle className={s.seat} cx="40" cy="40" r="36.5" />
      <circle className={s.bezelBrass} cx="40" cy="40" r="34" />
      <circle className={s.bezelEdge} cx="40" cy="40" r="31.2" />
      {!empty && <circle className={s.stateRing} cx="40" cy="40" r="30" style={{ stroke: tone }} />}
      {claws.map((a) => (
        <path
          key={a}
          className={s.claw}
          d="M-3.2 -37.5h6.4l-1.2 9h-4z"
          transform={`translate(40 40) rotate(${String(a)})`}
        />
      ))}
    </svg>
  )
}

const toneColour = (tone: string) => `var(--wb-tone-${tone}-to)`

interface MedallionProps {
  socket: Socket
  portal: Portal | undefined
  online: boolean
  forward: boolean
  open: boolean
  onHover: (on: boolean) => void
  onOpen: () => void
}

/** One socket: the orb in its setting and, when it holds a portal, its name plate. */
function Medallion({ socket, portal, online, forward, open, onHover, onOpen }: MedallionProps) {
  if (portal === undefined) {
    return (
      <div className={s.orb} style={at(socket.orb)} data-empty="true" aria-hidden="true">
        <Bezel tone="transparent" empty />
        <span className={s.hollow} />
      </div>
    )
  }
  const word = online ? portal.word : OFFLINE
  const tone = online ? portal.tone : 'neutral'
  const hover = {
    onMouseEnter: () => {
      onHover(true)
    },
    onMouseLeave: () => {
      onHover(false)
    },
  }
  return (
    <>
      {/* Under the orb: the plate tucks behind the bezel, so the two read as one piece. */}
      <div
        className={s.plate}
        style={at(socket.plate)}
        data-side={socket.side}
        data-forward={forward}
        data-plate={portal.id}
        aria-hidden="true"
        onClick={onOpen}
        {...hover}
      >
        <span className={s.plateName}>{portal.name}</span>
        <span className={s.plateState} style={{ color: toneColour(tone) }}>
          {word !== '' && <i className={s.lamp} />}
          {word}
        </span>
      </div>
      <button
        type="button"
        className={s.orb}
        style={at(socket.orb)}
        aria-label={word === '' ? portal.name : `${portal.name}, ${word}`}
        aria-pressed={open}
        data-forward={forward}
        data-online={online}
        data-portal={portal.id}
        onFocus={hover.onMouseEnter}
        onBlur={hover.onMouseLeave}
        onClick={onOpen}
        {...hover}
      >
        <Bezel tone={`var(--wb-tone-${tone})`} empty={false} />
        <img className={s.sphere} src="/scene/orb-sphere.webp" alt="" draggable={false} />
        <span className={s.glyph}>
          <OrbGlyph name={portal.glyph} size={40} />
        </span>
      </button>
    </>
  )
}

function Graph({ points }: { points: number[] }) {
  const [lo, hi] = [Math.min(...points), Math.max(...points)]
  const xy = points.map((v, i): [number, number] => [
    (i * 400) / Math.max(1, points.length - 1),
    104 - ((v - lo) / Math.max(1e-9, hi - lo)) * 88,
  ])
  const path = xy.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${n(x)} ${n(y)}`).join(' ')
  const last = xy.at(-1) ?? [0, 0]
  return (
    <svg className={s.graph} viewBox="-6 0 412 120" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="gr-area" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="rgb(150 90 255 / 0.55)" />
          <stop offset="1" stopColor="rgb(150 90 255 / 0)" />
        </linearGradient>
      </defs>
      {[16, 60, 104].map((y) => (
        <line key={y} className={s.graphGrid} x1="0" x2="400" y1={y} y2={y} />
      ))}
      <path d={`${path} L400 120 L0 120 Z`} fill="url(#gr-area)" />
      <path className={s.graphLine} d={path} />
      <circle className={s.graphDot} cx={n(last[0])} cy={n(last[1])} r="5" />
    </svg>
  )
}

/** A drawn stand-in for a still view: an arch and a lantern, nobody's camera. */
function Still() {
  return (
    <svg
      className={s.still}
      viewBox="0 0 320 150"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <defs>
        <radialGradient id="gr-lantern" cx="0.28" cy="0.42" r="0.6">
          <stop offset="0" stopColor="rgb(255 176 90 / 0.75)" />
          <stop offset="0.5" stopColor="rgb(120 60 160 / 0.35)" />
          <stop offset="1" stopColor="rgb(20 14 30 / 0)" />
        </radialGradient>
      </defs>
      <rect width="320" height="150" fill="#15101d" />
      <rect width="320" height="150" fill="url(#gr-lantern)" />
      <path className={s.stillLine} d="M118 150V70a42 42 0 0 1 84 0v80M0 126h320" />
      <path className={s.stillLine} d="M86 38v16m-7 0h14l-3 16h-8z" />
      <circle cx="86" cy="62" r="4" fill="#ffb05a" />
    </svg>
  )
}

/** A portal's glance, large in the lens: its line, still, graph or due item. */
function Lens({ rect, portal }: { rect: Rect; portal: Portal }) {
  const g: Glance = portal.glance
  return (
    <div className={s.lens} style={at(rect)} data-kind={g.kind} role="status">
      <header>
        <span className={s.lensGlyph}>
          <OrbGlyph name={portal.glyph} size={30} />
        </span>
        <strong>{portal.name}</strong>
        <span className={s.lensState} style={{ color: toneColour(portal.tone) }}>
          <i className={s.lamp} />
          {portal.word}
        </span>
      </header>
      {g.kind === 'line' && (
        <div className={s.lensLine}>
          <b>{g.value}</b>
          <span>{g.note}</span>
        </div>
      )}
      {g.kind === 'graph' && (
        <>
          <div className={s.lensRow}>
            <b>{g.value}</b>
            <span>{g.note}</span>
          </div>
          <Graph points={g.points} />
        </>
      )}
      {g.kind === 'still' && (
        <>
          <Still />
          <span className={s.lensNote}>{g.note}</span>
        </>
      )}
      {g.kind === 'due' && (
        <div className={s.lensLine}>
          <b>{g.title}</b>
          <span>{g.when}</span>
        </div>
      )}
      <footer>Click the orb to open</footer>
    </div>
  )
}

/** A stand-in for a portal's body open inside the ring (the real one is its own window). */
function Body({ rect, portal, onClose }: { rect: Rect; portal: Portal; onClose: () => void }) {
  const rows = ['Example row one', 'Example row two', 'Example row three', 'Example row four']
  return (
    <section className={s.body} style={at(rect)} aria-label={portal.name}>
      <header>
        <span className={s.lensGlyph}>
          <OrbGlyph name={portal.glyph} size={26} />
        </span>
        <strong>{portal.name}</strong>
        <button type="button" aria-label="Close" onClick={onClose}>
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
            <path d="M3 3l10 10M13 3 3 13" />
          </svg>
        </button>
      </header>
      <p className={s.bodyState} style={{ color: toneColour(portal.tone) }}>
        <i className={s.lamp} />
        {portal.word}
      </p>
      <ul>
        {rows.map((row, i) => (
          <li key={row}>
            <span>{row}</span>
            <i data-on={i % 2 === 0} />
          </li>
        ))}
      </ul>
      <footer>The portal’s own body opens here</footer>
    </section>
  )
}

const HubGlyph = () => (
  <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
    <path d="M4 21V11a8 8 0 0 1 16 0v10h-5v-7a3 3 0 0 0-6 0v7z" fill="currentColor" />
  </svg>
)

const AllGlyph = () => (
  <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
    {[5, 12, 19].flatMap((x) =>
      [5, 12, 19].map((y) => (
        <circle key={`${String(x)}-${String(y)}`} cx={x} cy={y} r="2.4" fill="currentColor" />
      )),
    )}
  </svg>
)

const SLOT_TEXT = [
  { title: 'Door camera', body: 'Still · Idle' },
  { title: 'Meals', body: 'Example dish · Dinner · 6:30' },
  { title: 'Weight', body: '42.0 · +0.0 this week' },
]

export function GateRingPrototype() {
  const hash = useSyncExternalStore(
    onHash,
    () => `${location.hash}|${String(innerWidth)}x${String(innerHeight)}`,
  )
  const view = useMemo(() => parse(hash.split('|')[0] ?? ''), [hash])
  const [hovered, setHovered] = useState<number | null>(null)
  const [opened, setOpened] = useState<number | null>(null)
  const [hub, setHub] = useState(false)
  const [all, setAll] = useState(false)

  const mon = MONITORS[view.frame]
  const wa = workArea(mon, mon.scale)
  const [W, H] = [Math.round(mon.width / mon.scale), Math.round(mon.height / mon.scale)]
  const equipped = view.belt - view.empty
  const plan = useMemo(
    () => placeGate({ workArea: wa, belt: view.belt, equipped }),
    // The work area is a pure function of the frame.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view.frame, view.belt, equipped],
  )
  const online = view.state !== 'offline'
  const belt = PORTALS.slice(0, equipped)
  const open = view.state === 'body' ? view.orb : opened
  const hot = open !== null ? null : view.state === 'hover' ? view.orb : hovered
  const openPortal = open === null ? undefined : belt[open]
  const hotPortal = hot === null || !online ? undefined : belt[hot]
  const bar = view.chrome ? 44 : 0
  const zoom = view.zoom === '1' ? 1 : Math.min(1, innerWidth / W, (innerHeight - bar) / H)
  const d = plan.gate.width

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpened(null)
      setHub(false)
      setAll(false)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  // Where the lightning brightens: on the ring's violet band, toward the hovered socket.
  const hotSocket = hot === null ? undefined : plan.sockets[hot]
  const spark: CSSProperties | undefined =
    hotSocket === undefined || !online
      ? undefined
      : (() => {
          const a = (hotSocket.angle * Math.PI) / 180
          const [x, y] = [50 + 43 * Math.cos(a), 50 - 43 * Math.sin(a)]
          const mask = `radial-gradient(circle ${n(0.17 * d)}px at ${n(x)}% ${n(y)}%, #000 20%, transparent 100%)`
          return { ...at(plan.gate), maskImage: mask, WebkitMaskImage: mask }
        })()

  const benchW = 0.54 * d
  const benchH = (benchW * 745) / 880
  const bench: Rect = {
    x: plan.centre.x - benchW / 2,
    y: plan.centre.y + 0.08 * d - benchH / 2,
    width: benchW,
    height: benchH,
  }
  const due = belt.find((b) => b.glance.kind === 'due')?.glance
  const gutter = `radial-gradient(circle closest-side, #221a2c 0, #18141d ${n(d / 2 + 8)}px, #100d15 ${n(plan.rail)}px, rgb(16 13 21 / 0) 100%)`

  return (
    <div
      className={`${s.page ?? ''} ${view.rm ? (s.calm ?? '') : ''}`}
      data-wb-family="glass"
      data-state={view.state}
    >
      {view.chrome && (
        <nav className={s.chrome} aria-label="Prototype controls">
          <b>The great ring</b>
          {FRAMES.map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={view.frame === f}
              onClick={() => {
                go(view, { frame: f })
              }}
            >
              {f}
            </button>
          ))}
          <i />
          {BELTS.map((b) => (
            <button
              key={b}
              type="button"
              aria-pressed={view.belt === b}
              onClick={() => {
                go(view, { belt: b, orb: Math.min(view.orb, b - 1), empty: 0 })
              }}
            >
              {`belt ${String(b)}`}
            </button>
          ))}
          <i />
          {STATES.map((st) => (
            <button
              key={st}
              type="button"
              aria-pressed={view.state === st}
              onClick={() => {
                go(view, { state: st })
              }}
            >
              {st}
            </button>
          ))}
          <i />
          <button
            type="button"
            aria-pressed={view.clip}
            onClick={() => {
              go(view, { clip: !view.clip })
            }}
          >
            region clip
          </button>
          <button
            type="button"
            aria-pressed={view.rm}
            onClick={() => {
              go(view, { rm: !view.rm })
            }}
          >
            reduced motion
          </button>
          <span>
            {`gate ${String(d)} px · hub screen ${String(plan.screen.width)} × ${String(plan.screen.height)} (${plan.screenSide})`}
          </span>
        </nav>
      )}
      <div style={{ width: W * zoom, height: H * zoom }}>
        <div
          className={s.frame}
          data-frame
          style={{ width: W, height: H, transform: `scale(${String(zoom)})` }}
        >
          <div className={s.taskbar} style={{ top: wa.y + wa.height, height: H - wa.height }} />
          {view.guides && (
            <div className={s.screen} style={at(plan.screen)} data-open={hub || all}>
              <span>
                {hub ? 'The hub' : all ? 'All portals' : 'Hub screen'}
                {` · ${String(plan.screen.width)} × ${String(plan.screen.height)}`}
              </span>
            </div>
          )}
          <div
            className={s.region}
            style={view.clip ? { clipPath: `path("${regionPath(plan.shapes)}")` } : undefined}
          >
            {plan.slots.map((r, i) => (
              <div key={i} className={s.slot} style={at(r)}>
                <strong>{SLOT_TEXT[i]?.title ?? 'Empty slot'}</strong>
                <span>{SLOT_TEXT[i]?.body ?? 'Pick a view in the hub'}</span>
              </div>
            ))}

            <section className={s.gate} aria-label="The gate" data-online={online}>
              <div className={s.gutter} style={{ ...at(plan.disc), background: gutter }} />
              <div className={s.fieldBack} style={at(plan.gate)}>
                {/* The one animated layer: the field breathes. */}
                <img className={s.field} src="/scene/gate-field.webp" alt="" draggable={false} />
              </div>
              <Bench rect={bench} dim={hotPortal !== undefined || openPortal !== undefined} />
              {openPortal === undefined && (
                <div className={s.now} style={at(plan.now)} role="status">
                  <strong>{summary(belt, online)}</strong>
                  {online && (
                    <span>
                      {belt.map((b) => (
                        <i
                          key={b.id}
                          className={s.pip}
                          style={{ background: `var(--wb-tone-${b.tone})` }}
                        />
                      ))}
                    </span>
                  )}
                  <em>
                    {!online
                      ? 'Nothing can be read right now'
                      : due?.kind === 'due'
                        ? `Next: ${due.title} · ${due.when}`
                        : 'Nothing due'}
                  </em>
                </div>
              )}
              {hotPortal !== undefined && <Lens rect={plan.lens} portal={hotPortal} />}
              <img
                className={s.ring}
                style={at(plan.gate)}
                src="/scene/gate-ring.webp"
                alt=""
                draggable={false}
              />
              {spark !== undefined && (
                <img
                  className={s.spark}
                  style={spark}
                  src="/scene/gate-ring.webp"
                  alt=""
                  draggable={false}
                />
              )}
              <Rail
                plan={plan}
                live={plan.sockets.map((_, i) => online && i < equipped)}
                hot={online ? hot : null}
              />
              {openPortal !== undefined && (
                <Body
                  rect={plan.body}
                  portal={openPortal}
                  onClose={() => {
                    setOpened(null)
                    if (view.state === 'body') go(view, { state: 'idle' })
                  }}
                />
              )}
              <div className={s.console} style={at(plan.console)}>
                <button
                  type="button"
                  className={s.hubButton}
                  aria-pressed={hub}
                  onClick={() => {
                    setHub(!hub)
                    setAll(false)
                  }}
                >
                  <HubGlyph />
                  Open the hub
                </button>
                <button
                  type="button"
                  className={s.allButton}
                  aria-expanded={all}
                  onClick={() => {
                    setAll(!all)
                    setHub(false)
                  }}
                >
                  <AllGlyph />
                  All portals
                </button>
              </div>
            </section>

            {plan.sockets.map((socket, i) => (
              <Medallion
                key={i}
                socket={socket}
                portal={belt[i]}
                online={online}
                forward={hot === i}
                open={open === i}
                onHover={(on) => {
                  setHovered(on ? i : null)
                }}
                onOpen={() => {
                  setOpened(open === i ? null : i)
                }}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
