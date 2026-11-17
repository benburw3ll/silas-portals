// Direction C of the new gate, "the corner orrery": a dev prototype page, never a build input.
//   prototype.html?gate=orrery#frame=landscape|portrait&belt=6|9|12&state=idle|hover|body|offline
// More hash keys: orb=<row> (the hovered or opened one), zoom=fit|1, bare=1 (no toolbar),
// guides=0 (no hub screen outline), rm=1 (reduced motion).
// Everything is drawn in SVG and CSS over the existing raster layers (the field, the figure, the
// orb sphere, and the ring as the lens's bezel); geometry.ts places it.
import { OrbGlyph, SCENE_LAYERS } from '@silas/ui'
import { useEffect, useMemo, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { MONITORS, workArea } from '../geometry.ts'
import { type Orrery as Plan, placeOrrery, type Rect } from './geometry.ts'
import s from './orrery.module.css'
import { beltSummary, type GlanceView, PORTALS, type ProtoPortal, SLOTS } from './portals.ts'

type Frame = keyof typeof MONITORS
type Mode = 'idle' | 'hover' | 'body' | 'offline'
interface State {
  frame: Frame
  belt: number
  state: Mode
  orb: number
  zoom: 'fit' | '1'
  bare: boolean
  guides: boolean
  rm: boolean
}

const MODES: Mode[] = ['idle', 'hover', 'body', 'offline']

function parse(hash: string): State {
  const q = new URLSearchParams(hash.slice(1))
  const belt = Number(q.get('belt') ?? 9)
  const orb = Number(q.get('orb') ?? 3)
  const state = q.get('state') as Mode | null
  return {
    frame: q.get('frame') === 'portrait' ? 'portrait' : 'landscape',
    belt: Number.isInteger(belt) && belt >= 1 && belt <= PORTALS.length ? belt : 9,
    state: state !== null && MODES.includes(state) ? state : 'idle',
    orb: Number.isInteger(orb) && orb >= 0 ? orb : 3,
    zoom: q.get('zoom') === '1' ? '1' : 'fit',
    bare: q.get('bare') === '1',
    guides: q.get('guides') !== '0',
    rm: q.get('rm') === '1',
  }
}

const link = (st: State, patch: Partial<State>) => {
  const next = { ...st, ...patch }
  const q = new URLSearchParams({
    frame: next.frame,
    belt: String(next.belt),
    state: next.state,
    orb: String(next.orb),
  })
  if (next.zoom === '1') q.set('zoom', '1')
  if (next.bare) q.set('bare', '1')
  if (!next.guides) q.set('guides', '0')
  if (next.rm) q.set('rm', '1')
  return `#${q.toString()}`
}

const onHash = (cb: () => void) => {
  window.addEventListener('hashchange', cb)
  return () => {
    window.removeEventListener('hashchange', cb)
  }
}
const onResize = (cb: () => void) => {
  window.addEventListener('resize', cb)
  return () => {
    window.removeEventListener('resize', cb)
  }
}

const at = (r: Rect): CSSProperties => ({ left: r.x, top: r.y, width: r.width, height: r.height })
const n = (v: number) => v.toFixed(1)

/** A small repeatable random source, so the lightning is the same on every draw. */
function seeded(seed: number) {
  let v = seed
  return () => {
    v = (v * 1664525 + 1013904223) % 4294967296
    return v / 4294967296
  }
}

/** The words on the figure's blank plates, in the image's own px (as packages/ui draws them). */
const FIGURE_WORDS: [string, number, number, number][] = [
  ['AND', 250, 290, 30],
  ['OR', 250, 402, 30],
  ['IF-THEN', 285, 511, 27],
  ['A', 595, 153, 24],
  ['B', 657, 153, 24],
  ['OUT', 742, 153, 24],
]

/** The rim, the deck with its orbit, the sockets and the arms: all still, in the zone's own px. */
function Decor({ plan, hovered, dim }: { plan: Plan; hovered: number | null; dim: boolean }) {
  const { zone, radius: R, orbit, rimInner, rimOuter } = plan
  const cy = plan.centre.y - zone.y
  const pt = (r: number, deg: number) => {
    const a = (deg * Math.PI) / 180
    return `${n(r * Math.cos(a))} ${n(cy - r * Math.sin(a))}`
  }
  const rimMid = (rimInner + rimOuter) / 2
  let ticks = ''
  for (let deg = 0; deg <= 90; deg += 1) {
    const long = deg % 15 === 0 ? 26 : deg % 5 === 0 ? 18 : 9
    ticks += `M${pt(rimOuter - 9, deg)}L${pt(rimOuter - 9 - long, deg)}`
  }
  const studs = Array.from({ length: 18 }, (_, i) => 2.5 + i * 5)
  const rivets = Array.from({ length: 30 }, (_, i) => 1.5 + i * 3)
  /** A kite across the rim at an angle: half as wide as `half`, from `inner` to `outer`. */
  const kite = (deg: number, half: number, inner: number, outer: number, waist = rimMid) => {
    const da = (half / waist) * (180 / Math.PI)
    return `M${pt(inner, deg)}L${pt(waist, deg + da)}L${pt(outer, deg)}L${pt(waist, deg - da)}Z`
  }
  const rows = plan.orbs.map((orb, i) => {
    const x = orb.x + orb.width / 2 - zone.x
    const y = orb.y + orb.height / 2 - zone.y
    const up = cy - y
    const from = Math.sqrt(Math.max(0, rimOuter * rimOuter - up * up))
    const edge = Math.sqrt(Math.max(0, R * R - up * up))
    const to = (plan.plates[i]?.x ?? 0) - zone.x + 2
    const deg = (Math.atan2(up, x) * 180) / Math.PI
    return { x, y, from, edge, to, deg }
  })
  return (
    <svg
      className={s.decor}
      style={at(zone)}
      viewBox={`0 0 ${String(zone.width)} ${String(zone.height)}`}
      data-dim={dim}
      aria-hidden="true"
    >
      <defs>
        <radialGradient id="or-rim" gradientUnits="userSpaceOnUse" cx="0" cy={cy} r={rimOuter}>
          <stop offset={rimInner / rimOuter} stopColor="#09070c" />
          <stop offset={(rimInner + 10) / rimOuter} stopColor="#2f2637" />
          <stop offset={(rimInner + 30) / rimOuter} stopColor="#1b1621" />
          <stop offset={(rimOuter - 34) / rimOuter} stopColor="#221b29" />
          <stop offset={(rimOuter - 8) / rimOuter} stopColor="#3a2f42" />
          <stop offset="1" stopColor="#0b090e" />
        </radialGradient>
        <radialGradient id="or-deck" gradientUnits="userSpaceOnUse" cx="0" cy={cy} r={R}>
          <stop offset={rimOuter / R} stopColor="#0c0a10" />
          <stop offset={(rimOuter + 14) / R} stopColor="#1d1823" />
          <stop offset={(orbit - 30) / R} stopColor="#15111a" />
          <stop offset={(orbit + 30) / R} stopColor="#1a151f" />
          <stop offset={(R - 10) / R} stopColor="#231c2a" />
          <stop offset="1" stopColor="#0c0a10" />
        </radialGradient>
        <linearGradient id="or-brass" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#f0cf8a" />
          <stop offset="0.5" stopColor="#a8834a" />
          <stop offset="1" stopColor="#5e4725" />
        </linearGradient>
        <linearGradient id="or-gem" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#e3c8ff" />
          <stop offset="0.45" stopColor="#9a5cff" />
          <stop offset="1" stopColor="#3b1a78" />
        </linearGradient>
        <radialGradient id="or-ember">
          <stop offset="0" stopColor="#ffd0b0" />
          <stop offset="0.25" stopColor="#ff5a36" />
          <stop offset="1" stopColor="#ff5a36" stopOpacity="0" />
        </radialGradient>
        <filter id="or-glow" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="7" />
        </filter>
        <clipPath id="or-region">
          <circle cx="0" cy={cy} r={R} />
          {plan.arms.map((a, i) => (
            <rect key={i} x={a.x - zone.x} y={a.y - zone.y} width={a.width + 2} height={a.height} />
          ))}
        </clipPath>
        <path
          id="or-legend"
          d={`M${pt(orbit - 5, 88.5)}A${n(orbit - 5)} ${n(orbit - 5)} 0 0 1 ${pt(orbit - 5, 72.5)}`}
        />
      </defs>
      <g clipPath="url(#or-region)">
        {/* The deck: an iron band with the one orbit as a brass rail. */}
        <circle
          className={s.band}
          cx="0"
          cy={cy}
          r={(rimOuter + R) / 2}
          stroke="url(#or-deck)"
          strokeWidth={R - rimOuter}
        />
        <circle className={s.groove} cx="0" cy={cy} r={orbit} strokeWidth="9" />
        <circle className={s.brassLine} cx="0" cy={cy} r={orbit - 4} strokeWidth="1.6" />
        <circle className={s.brassLine} cx="0" cy={cy} r={orbit + 4} strokeWidth="1.6" />
        <circle className={s.brassLine} cx="0" cy={cy} r={R - 4} strokeWidth="8" />
        <circle className={s.brassShine} cx="0" cy={cy} r={R - 2.5} strokeWidth="1.6" />
        <circle className={s.brassDim} cx="0" cy={cy} r={R - 8.5} strokeWidth="1.4" />
        {rivets.map((deg) => (
          <circle
            key={deg}
            className={s.rivet}
            cx={pt(R - 16, deg).split(' ')[0]}
            cy={pt(R - 16, deg).split(' ')[1]}
            r="2.2"
          />
        ))}
        <text className={s.legend}>
          <textPath href="#or-legend" startOffset="50%" textAnchor="middle">
            · PORTALS IN ORBIT ·
          </textPath>
        </text>

        {/* The rim: blackened iron between two brass edges, a degree scale, ember studs. */}
        <circle
          className={s.band}
          cx="0"
          cy={cy}
          r={rimMid}
          stroke="url(#or-rim)"
          strokeWidth={rimOuter - rimInner}
        />
        <circle
          className={s.violetGlow}
          cx="0"
          cy={cy}
          r={rimInner + 1}
          strokeWidth="12"
          filter="url(#or-glow)"
        />
        <circle className={s.brassLine} cx="0" cy={cy} r={rimOuter - 3} strokeWidth="6" />
        <circle className={s.brassShine} cx="0" cy={cy} r={rimOuter - 1.5} strokeWidth="1.4" />
        <circle className={s.brassLine} cx="0" cy={cy} r={rimInner + 5} strokeWidth="10" />
        <circle className={s.brassShine} cx="0" cy={cy} r={rimInner + 8} strokeWidth="1.6" />
        <circle className={s.brassDim} cx="0" cy={cy} r={rimInner + 1} strokeWidth="2" />
        <circle className={s.brassDim} cx="0" cy={cy} r={rimInner + 34} strokeWidth="1.2" />
        <path className={s.tick} d={ticks} />
        {studs.map((deg) => {
          const [x, y] = pt(rimInner + 19, deg).split(' ')
          return (
            <g key={deg}>
              <circle cx={x} cy={y} r="11" fill="url(#or-ember)" opacity="0.8" />
              <circle cx={x} cy={y} r="2.6" fill="#ffd9c4" />
            </g>
          )
        })}
        {[22.5, 67.5].map((deg) => (
          <path key={deg} className={s.spike} d={kite(deg, 9, rimInner - 10, rimOuter + 6)} />
        ))}
        {[0, 45, 90].map((deg) => (
          <g key={deg}>
            <path className={s.spike} d={kite(deg, 30, rimInner - 22, rimOuter + 10)} />
            <path className={s.gem} d={kite(deg, 17, rimInner - 6, rimOuter - 6)} />
          </g>
        ))}

        {/* Every belt place: its arm from the rim out to the plate, its lamp, its socket. */}
        {rows.map((r, i) => {
          const tone = dim ? 'neutral' : (PORTALS[i]?.tone ?? 'neutral')
          const lit = hovered === i
          return (
            <g key={i} data-lit={lit} className={s.row}>
              {lit && (
                <path
                  className={s.orbitLit}
                  d={`M${pt(orbit, r.deg + 7)}A${n(orbit)} ${n(orbit)} 0 0 1 ${pt(orbit, r.deg - 7)}`}
                />
              )}
              <path className={s.armShadow} d={`M${n(r.from - 4)} ${n(r.y)}H${n(r.to)}`} />
              <path className={s.arm} d={`M${n(r.from - 4)} ${n(r.y)}H${n(r.to)}`} />
              <path className={s.armLight} d={`M${n(r.from - 4)} ${n(r.y - 1.2)}H${n(r.to)}`} />
              <circle className={s.knuckle} cx={r.edge - 7} cy={r.y} r="4.5" />
              <circle className={s.lampHalo} data-tone={tone} cx={r.from - 4} cy={r.y} r="12" />
              <circle className={s.lamp} data-tone={tone} cx={r.from - 4} cy={r.y} r="5.5" />
              <circle className={s.socketOuter} cx={r.x} cy={r.y} r="35" />
              <circle className={s.socket} cx={r.x} cy={r.y} r="31.5" />
            </g>
          )
        })}
      </g>
    </svg>
  )
}

/** The violet field inside the rim: the one animated layer (an opacity pulse in steps). */
function Field({ plan, still, dim }: { plan: Plan; still: boolean; dim: boolean }) {
  const { gate, rimInner } = plan
  const R = gate.width
  // The image's bright mesh sits at about 0.93 of its half: bring that just inside the rim.
  const half = rimInner / 0.93
  const bolts = useMemo(() => {
    const rand = seeded(7)
    return [
      { base: rimInner - 30, amp: 13, w: 2.2 },
      { base: rimInner - 52, amp: 20, w: 1.6 },
      { base: rimInner - 84, amp: 16, w: 1.1 },
    ].map(({ base, amp, w }) => {
      let d = ''
      let drift = 0
      for (let deg = -1; deg <= 91; deg += 0.9) {
        drift = drift * 0.7 + (rand() - 0.5) * amp
        const r = base + drift + (rand() - 0.5) * amp * 0.5
        const a = (deg * Math.PI) / 180
        d += `${d === '' ? 'M' : 'L'}${n(r * Math.cos(a))} ${n(R - r * Math.sin(a))}`
      }
      return { d, w }
    })
  }, [rimInner, R])
  return (
    <div
      className={s.fieldClip}
      style={{ ...at(gate), clipPath: `circle(${String(rimInner + 3)}px at 0 100%)` }}
      data-dim={dim}
      aria-hidden="true"
    >
      <div className={still ? s.fieldStill : s.field} data-art="gate.background">
        <img
          src={SCENE_LAYERS.field.src}
          alt=""
          draggable={false}
          style={{ left: -half, top: R - half, width: 2 * half, height: 2 * half }}
        />
        <svg viewBox={`0 0 ${String(R)} ${String(R)}`} width={R} height={R}>
          <defs>
            <filter id="or-bolt" x="-5%" y="-5%" width="110%" height="110%">
              <feGaussianBlur stdDeviation="5" />
            </filter>
            <filter id="or-haze" x="-10%" y="-10%" width="120%" height="120%">
              <feGaussianBlur stdDeviation="22" />
            </filter>
          </defs>
          <circle
            className={s.boltGlow}
            cx="0"
            cy={R}
            r={rimInner - 46}
            strokeWidth="56"
            filter="url(#or-haze)"
            opacity="0.5"
          />
          {bolts.map((b, i) => (
            <g key={i}>
              <path className={s.boltGlow} d={b.d} strokeWidth={b.w * 5} filter="url(#or-bolt)" />
              <path className={s.bolt} d={b.d} strokeWidth={b.w} />
            </g>
          ))}
        </svg>
      </div>
    </div>
  )
}

function Graph({ points }: { points: number[] }) {
  const [w, h] = [228, 84]
  const lo = Math.min(...points)
  const span = Math.max(...points) - lo || 1
  const xy = points.map((p, i) => [
    6 + (i * (w - 12)) / Math.max(1, points.length - 1),
    h - 10 - ((p - lo) / span) * (h - 22),
  ])
  const line = xy.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${n(x ?? 0)} ${n(y ?? 0)}`).join('')
  const last = xy[xy.length - 1] ?? [0, 0]
  return (
    <svg className={s.graph} viewBox={`0 0 ${String(w)} ${String(h)}`} width={w} height={h}>
      <path d={`${line}L${n(w - 6)} ${String(h)}L6 ${String(h)}Z`} className={s.graphArea} />
      <path d={line} className={s.graphLine} />
      <circle cx={last[0]} cy={last[1]} r="4.5" className={s.graphDot} />
    </svg>
  )
}

/** A stand-in for a still: a drawn doorstep at dusk, never a real picture. */
function Still() {
  return (
    <svg className={s.stillArt} viewBox="0 0 240 150" width="240" height="150">
      <rect width="240" height="150" rx="10" fill="#1a1426" />
      <rect x="0" y="0" width="240" height="96" rx="10" fill="#2a1d44" />
      <path d="M0 96h240v44a10 10 0 0 1-10 10H10a10 10 0 0 1-10-10z" fill="#120e1a" />
      <rect
        x="92"
        y="26"
        width="56"
        height="70"
        rx="3"
        fill="#0d0a13"
        stroke="#a8834a"
        strokeWidth="2"
      />
      <circle cx="138" cy="64" r="3" fill="#dcb46a" />
      <circle cx="178" cy="34" r="16" fill="#ffb05a" opacity="0.28" />
      <circle cx="178" cy="34" r="5" fill="#ffd9a0" />
      <path d="M70 96h100l22 40H48z" fill="#1d1629" />
    </svg>
  )
}

function GlanceLarge({ view }: { view: GlanceView }) {
  if (view.kind === 'graph') {
    return (
      <>
        <Graph points={view.points} />
        <strong className={s.lensValue}>{view.value}</strong>
        <span className={s.lensNote}>{view.label}</span>
      </>
    )
  }
  if (view.kind === 'due') {
    return (
      <>
        <span className={s.lensEyebrow}>Next</span>
        <strong className={s.lensTitle}>{view.title}</strong>
        <span className={s.lensWhen}>{view.when}</span>
      </>
    )
  }
  if (view.kind === 'still') {
    return (
      <>
        <Still />
        <span className={s.lensNote}>{view.caption}</span>
      </>
    )
  }
  return <strong className={s.lensLine}>{view.text}</strong>
}

/** The live lens above the bench: the belt's one-line summary, or one portal's glance, large. */
function Lens({
  rect,
  belt,
  portal,
  offline,
}: {
  rect: Rect
  belt: ProtoPortal[]
  portal: ProtoPortal | undefined
  offline: boolean
}) {
  const { ready, look } = beltSummary(belt)
  const due = belt.map((p) => p.glance).find((g) => g.kind === 'due')
  return (
    <section className={s.lens} style={at(rect)} aria-label="The lens" data-offline={offline}>
      <div className={s.lensGlass}>
        <img src={SCENE_LAYERS.field.src} alt="" draggable={false} />
      </div>
      <div className={s.lensBody} role="status">
        {offline ? (
          <>
            <strong className={s.lensTitle}>Offline</strong>
            <span className={s.lensNote}>Silas can’t be reached.</span>
            <span className={s.lensNote}>Last state is not shown as current.</span>
          </>
        ) : portal !== undefined ? (
          <>
            <span className={s.lensHead}>
              <OrbGlyph name={portal.glyph} size={22} />
              {portal.name}
            </span>
            {portal.word !== '' ? (
              <strong className={s.lensLine} data-tone={portal.tone}>
                {portal.word}
              </strong>
            ) : (
              <GlanceLarge view={portal.glance} />
            )}
          </>
        ) : (
          <>
            <span className={s.lensEyebrow}>The belt</span>
            <strong className={s.lensValue}>
              {ready} of {belt.length} ready
            </strong>
            {look.slice(0, 2).map((p) => (
              <span key={p.name} className={s.lensLook} data-tone={p.tone}>
                {p.name}: {p.word}
              </span>
            ))}
            {look.length > 2 && <span className={s.lensNote}>and {look.length - 2} more</span>}
            {due?.kind === 'due' && (
              <span className={s.lensNext}>
                Next: {due.title} · {due.when}
              </span>
            )}
          </>
        )}
      </div>
      <img className={s.lensBezel} src={SCENE_LAYERS.ring.src} alt="" draggable={false} />
    </section>
  )
}

/** A stand-in for a portal's body, opened in the quarter's inside. */
function Body({ rect, portal, close }: { rect: Rect; portal: ProtoPortal; close: string }) {
  const points = portal.glance.kind === 'graph' ? portal.glance.points : [3, 5, 4, 6, 5, 7, 6]
  return (
    <section className={s.body} style={at(rect)} aria-label={`${portal.name}, open`}>
      <header>
        <OrbGlyph name={portal.glyph} size={24} />
        <strong>{portal.name}</strong>
        <a href={close} className={s.bodyClose}>
          Close
        </a>
      </header>
      <div className={s.bodyMain}>
        <strong>{portal.glance.kind === 'graph' ? portal.glance.value : portal.name}</strong>
        <span>
          {portal.glance.kind === 'graph' ? portal.glance.label : 'The portal’s own body'}
        </span>
        <div className={s.bodyGraph}>
          <Graph points={points} />
        </div>
        <ul>
          <li>
            <span>Today</span>
            <b>42.0</b>
          </li>
          <li>
            <span>Seven-day average</span>
            <b>41.7</b>
          </li>
          <li>
            <span>Goal</span>
            <b>40.0</b>
          </li>
        </ul>
      </div>
      <footer>
        {String(rect.width)} × {String(rect.height)} px inside the gate · Esc closes
      </footer>
    </section>
  )
}

export function Orrery() {
  const hash = useSyncExternalStore(onHash, () => location.hash)
  const st = useMemo(() => parse(hash), [hash])
  const size = useSyncExternalStore(onResize, () => `${String(innerWidth)}x${String(innerHeight)}`)
  const [pointed, setPointed] = useState<number | null>(null)
  const mon = MONITORS[st.frame]
  const [W, H] = [Math.round(mon.width / mon.scale), Math.round(mon.height / mon.scale)]
  const { wa, plan } = useMemo(() => {
    const area = workArea(MONITORS[st.frame], MONITORS[st.frame].scale)
    return { wa: area, plan: placeOrrery({ workArea: area, belt: st.belt }) }
  }, [st.frame, st.belt])
  const belt = PORTALS.slice(0, st.belt)
  const offline = st.state === 'offline'
  const chosen = Math.min(st.orb, st.belt - 1)
  const open = st.state === 'body' ? chosen : null
  const hovered = offline ? null : (pointed ?? (st.state === 'hover' ? chosen : open))
  const [vw, vh] = size.split('x').map(Number)
  const zoom = st.zoom === '1' ? 1 : Math.min(1, (vw ?? W) / W, (vh ?? H) / H)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') location.hash = link(st, { state: 'idle' })
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [st])

  const point = (i: number | null) => () => {
    setPointed(i)
  }
  const openBody = (i: number) => () => {
    location.hash = link(st, open === i ? { state: 'idle' } : { state: 'body', orb: i })
  }

  return (
    <div className={`${s.page} ${st.rm ? s.still : ''}`}>
      <div style={{ width: W * zoom, height: H * zoom }}>
        <div
          className={s.frame}
          data-frame
          style={{ width: W, height: H, transform: `scale(${String(zoom)})` }}
        >
          <div className={s.taskbar} style={{ top: wa.y + wa.height, height: H - wa.height }} />
          {plan.slots.map((r, i) => (
            <div key={i} className={s.slot} style={at(r)}>
              <strong>{SLOTS[i]?.title ?? 'Empty slot'}</strong>
              <span>{SLOTS[i]?.body ?? 'Pick a view in the hub'}</span>
            </div>
          ))}
          {st.guides && open === null && (
            <div className={s.guide} style={at(plan.hub)}>
              The hub screen opens here · {plan.hub.width} × {plan.hub.height}
            </div>
          )}
          {st.guides && open !== null && (
            <div className={s.guide} data-kind="stage" style={at(plan.stage)}>
              The stage for a body too wide for the gate · {plan.stage.width} × {plan.stage.height}
            </div>
          )}

          <section className={s.gate} aria-label="The gate" data-state={st.state}>
            <div className={s.backdrop} style={at(plan.gate)} />
            <Field plan={plan} still={st.rm || offline} dim={offline} />
            <Decor plan={plan} hovered={hovered} dim={offline} />

            {open === null && (
              <svg
                className={s.figure}
                style={at(plan.figure)}
                viewBox="0 0 880 745"
                data-dim={offline}
                aria-hidden="true"
              >
                <image href={SCENE_LAYERS.figure.src} width="880" height="745" />
                {FIGURE_WORDS.map(([word, x, y, fs]) => (
                  <text
                    key={word}
                    x={x}
                    y={y}
                    fontSize={fs}
                    textAnchor="middle"
                    dominantBaseline="central"
                  >
                    {word}
                  </text>
                ))}
              </svg>
            )}
            {open === null && (
              <Lens
                rect={plan.lens}
                belt={belt}
                portal={hovered === null ? undefined : belt[hovered]}
                offline={offline}
              />
            )}
            {open !== null && belt[open] !== undefined && (
              <Body rect={plan.body} portal={belt[open]} close={link(st, { state: 'idle' })} />
            )}

            <button type="button" className={s.hubButton} style={at(plan.controls.hub)}>
              <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
                <circle
                  cx="12"
                  cy="12"
                  r="8.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.6"
                />
                <path d="M12 7.5 14 12l-2 4.5L10 12z" fill="currentColor" />
              </svg>
              Open the hub
            </button>
            <button type="button" className={s.allButton} style={at(plan.controls.all)}>
              <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
                {[5, 12, 19].flatMap((y) =>
                  [5, 12, 19].map((x) => (
                    <circle
                      key={`${String(x)}-${String(y)}`}
                      cx={x}
                      cy={y}
                      r="2.4"
                      fill="currentColor"
                    />
                  )),
                )}
              </svg>
              All portals
            </button>

            {plan.orbs.map((r, i) => {
              const p = belt[i]
              if (p === undefined) return null
              const tone = offline ? 'neutral' : p.tone
              return (
                <div key={p.name} className={s.orb} style={at(r)}>
                  <button
                    type="button"
                    className={s.orbButton}
                    data-tone={tone}
                    data-lit={hovered === i}
                    data-dim={offline}
                    aria-pressed={open === i}
                    aria-label={p.name}
                    onMouseEnter={point(i)}
                    onMouseLeave={point(null)}
                    onClick={openBody(i)}
                  >
                    <img src={SCENE_LAYERS.orb.src} alt="" draggable={false} />
                    <OrbGlyph name={p.glyph} size={30} />
                  </button>
                </div>
              )
            })}
            {plan.plates.map((r, i) => {
              const p = belt[i]
              if (p === undefined) return null
              const word = offline ? 'Offline' : p.word
              const tone = offline ? 'neutral' : p.tone
              return (
                <button
                  key={p.name}
                  type="button"
                  className={s.plate}
                  style={at(r)}
                  data-lit={hovered === i}
                  tabIndex={-1}
                  onMouseEnter={point(i)}
                  onMouseLeave={point(null)}
                  onClick={openBody(i)}
                >
                  <span className={s.plateName}>{p.name}</span>
                  {word !== '' && (
                    <span className={s.plateState} data-tone={tone}>
                      {word}
                    </span>
                  )}
                </button>
              )
            })}
          </section>
        </div>
      </div>

      {!st.bare && (
        <nav className={s.toolbar} aria-label="Prototype views">
          <b>The corner orrery</b>
          <span>
            {(['landscape', 'portrait'] as const).map((f) => (
              <a key={f} href={link(st, { frame: f })} aria-current={st.frame === f}>
                {f}
              </a>
            ))}
          </span>
          <span>
            {[6, 9, 12].map((b) => (
              <a key={b} href={link(st, { belt: b })} aria-current={st.belt === b}>
                {b} orbs
              </a>
            ))}
          </span>
          <span>
            {MODES.map((m) => (
              <a key={m} href={link(st, { state: m })} aria-current={st.state === m}>
                {m}
              </a>
            ))}
          </span>
          <span>
            <a href={link(st, { zoom: st.zoom === '1' ? 'fit' : '1' })}>
              {st.zoom === '1' ? 'fit the window' : 'logical px'}
            </a>
            <a href={link(st, { guides: !st.guides })}>
              {st.guides ? 'hide guides' : 'show guides'}
            </a>
            <a href={link(st, { rm: !st.rm })}>{st.rm ? 'motion on' : 'reduced motion'}</a>
          </span>
          <small>
            radius {plan.radius} · orbit {plan.orbit} · plate {plan.plates[0]?.width} ×{' '}
            {plan.plates[0]?.height} · hub {plan.hubSide}
          </small>
        </nav>
      )}
    </div>
  )
}
