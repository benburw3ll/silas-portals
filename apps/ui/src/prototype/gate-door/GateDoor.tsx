// Gate direction B, "the tower door": prototype.html?gate=door. The gate is a tall round-topped
// doorway into the workshop, standing on a shelf of sockets (the belt as a hotbar). The crown is
// the ring's own top half, the jambs are the ring's lower half unrolled straight (unroll.tsx), and
// everything is cut to the three region shapes geometry.ts returns, as the shell would cut it.
// All state is in the URL hash: frame, belt, state, hover, limit, guides, shot. Dev only.
import { OrbGlyph, SCENE_LAYERS } from '@silas/ui'
import {
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { MONITORS, workArea, type Rect } from '../geometry.ts'
import { nextDue, PORTALS, summary, type DoorPortal, type Glance } from './data.ts'
import s from './door.module.css'
import { DOOR, placeDoor, type DoorScene } from './geometry.ts'
import { Unrolled, type Strip } from './unroll.tsx'

const STATES = ['idle', 'hover', 'body', 'offline'] as const
const DEFAULTS = {
  frame: 'landscape' as keyof typeof MONITORS,
  belt: 9,
  state: 'idle' as (typeof STATES)[number],
  /** The orb the hover and body states are about. */
  hover: 3,
  /** The belt's limit: 0 draws one empty socket past the belt, up to 12. */
  limit: 0,
  guides: false,
  shot: false,
}
type State = typeof DEFAULTS

function parse(hash: string): State {
  const q = new URLSearchParams(hash.slice(1))
  const num = (k: 'belt' | 'hover' | 'limit', min: number, max: number) => {
    const v = Number(q.get(k) ?? Number.NaN)
    return Number.isInteger(v) && v >= min && v <= max ? v : DEFAULTS[k]
  }
  const frame = q.get('frame')
  const state = STATES.find((x) => x === q.get('state'))
  return {
    frame: frame === 'portrait' ? 'portrait' : 'landscape',
    belt: num('belt', 1, 12),
    state: state ?? 'idle',
    hover: num('hover', 0, 11),
    limit: num('limit', 0, 12),
    guides: q.get('guides') === '1',
    shot: q.get('shot') === '1',
  }
}

const link = (st: State, patch: Partial<State>) => {
  // From the hash as it is, so a page drawing on the door keeps its own keys (#583).
  const q = new URLSearchParams(location.hash.slice(1))
  for (const [k, v] of Object.entries({ ...st, ...patch })) {
    q.set(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v))
  }
  return `#${q.toString()}`
}

const onHash = (cb: () => void) => {
  window.addEventListener('hashchange', cb)
  window.addEventListener('resize', cb)
  return () => {
    window.removeEventListener('hashchange', cb)
    window.removeEventListener('resize', cb)
  }
}

const place = (r: Rect): CSSProperties => ({
  left: r.x,
  top: r.y,
  width: r.width,
  height: r.height,
})
const within = (r: Rect, of: Rect): Rect => ({ ...r, x: r.x - of.x, y: r.y - of.y })
const tone = (t: string) => `var(--wb-tone-${t})`

/** The ring and the field are 1440 px squares drawn as wide as the door. */
const K = DOOR.width / SCENE_LAYERS.ring.width
const JAMB = DOOR.height - DOOR.width / 2
const ring = (side: Strip['side']): Strip => ({
  src: SCENE_LAYERS.ring.src,
  outer: 720,
  inner: 545,
  pitch: 640,
  length: JAMB / K,
  side,
})
const field = (side: Strip['side']): Strip => ({
  ...ring(side),
  src: SCENE_LAYERS.field.src,
  inner: 420,
})
const STRIPS = {
  ringL: ring('left'),
  ringR: ring('right'),
  fieldL: field('left'),
  fieldR: field('right'),
}

/** The words on the figure's blank plates, in the image's own px (as the scene's art draws). */
const FIGURE_WORDS: [string, number, number, number][] = [
  ['AND', 250, 290, 30],
  ['OR', 250, 402, 30],
  ['IF-THEN', 285, 511, 27],
  ['A', 595, 153, 24],
  ['B', 657, 153, 24],
  ['OUT', 742, 153, 24],
]

function Figure() {
  const { src, width, height } = SCENE_LAYERS.figure
  return (
    <svg className={s.figure} viewBox={`0 0 ${String(width)} ${String(height)}`} aria-hidden="true">
      <image href={src} width={width} height={height} />
      {FIGURE_WORDS.map(([word, x, y, size]) => (
        <text key={word} x={x} y={y} fontSize={size} textAnchor="middle" dominantBaseline="central">
          {word}
        </text>
      ))}
    </svg>
  )
}

function Graph({ points, w, h }: { points: number[]; w: number; h: number }) {
  const min = Math.min(...points)
  const span = Math.max(...points) - min || 1
  const xy = points.map((p, i) => [
    (i * w) / Math.max(1, points.length - 1),
    8 + (h - 16) * (1 - (p - min) / span),
  ])
  const path = xy.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${String(x)} ${String(y)}`).join(' ')
  const last = xy.at(-1) ?? [0, 0]
  return (
    <svg className={s.graph} viewBox={`0 0 ${String(w)} ${String(h)}`} aria-hidden="true">
      <path className={s.graphArea} d={`${path} L${String(w)} ${String(h)} L0 ${String(h)} Z`} />
      <path className={s.graphLine} d={path} />
      <circle className={s.graphDot} cx={last[0]} cy={last[1]} r="5" />
    </svg>
  )
}

/** A stand-in still: a lit door at night, drawn, so the board shows the shape of a camera view. */
function Still() {
  return (
    <svg className={s.still} viewBox="0 0 256 144" aria-hidden="true">
      <rect width="256" height="144" fill="#0d0b16" />
      <rect y="104" width="256" height="40" fill="#15121f" />
      <path d="M0 104 96 86h64l96 18z" fill="#1b1727" />
      <rect x="104" y="30" width="48" height="60" rx="24" fill="#2a2036" />
      <rect x="110" y="38" width="36" height="52" rx="18" fill="#ffb05a" opacity="0.85" />
      <rect x="126" y="40" width="4" height="50" fill="#2a2036" />
      <circle cx="206" cy="26" r="10" fill="#cfc8ff" opacity="0.7" />
      <path d="M24 104V58l14-12 14 12v46zM196 104V70l10-8 10 8v34z" fill="#110e1a" />
    </svg>
  )
}

/** One glance view at board size; `wide` in a body, which is wider than the board. */
function GlanceLarge({ glance, wide = false }: { glance: Glance; wide?: boolean }) {
  if (glance.kind === 'line') return <p className={s.boardLine}>{glance.text}</p>
  if (glance.kind === 'due') {
    return (
      <div className={s.due}>
        <span className={s.dueMark} aria-hidden="true" />
        <div>
          <strong>{glance.item}</strong>
          <span>{glance.when}</span>
        </div>
      </div>
    )
  }
  if (glance.kind === 'still') {
    return (
      <div className={s.stillRow}>
        <Still />
        <span>{glance.caption}</span>
      </div>
    )
  }
  return (
    <div className={s.graphBox}>
      <div className={s.graphHead}>
        <strong>{glance.value}</strong>
        <span>{glance.delta}</span>
        <em>{glance.label}</em>
      </div>
      <Graph points={glance.points} w={wide ? 536 : 400} h={wide ? 150 : 128} />
    </div>
  )
}

/** The live board hung in the crown: the hovered orb's glance, large; idle, the belt in words. */
function Board({
  belt,
  focus,
  offline,
}: {
  belt: DoorPortal[]
  focus: DoorPortal | null
  offline: boolean
}) {
  if (offline) {
    return (
      <>
        <span className={s.eyebrow}>The gate</span>
        <strong className={s.boardHead}>Offline</strong>
        <p className={s.boardText}>
          Silas cannot reach the core. The portals come back when it does.
        </p>
      </>
    )
  }
  if (focus !== null) {
    return (
      <>
        <div className={s.boardTitle}>
          <span className={s.chip} style={{ borderColor: tone(focus.tone) }}>
            <OrbGlyph name={focus.glyph} size={24} />
          </span>
          <strong>{focus.name}</strong>
          {focus.word !== '' && (
            <span className={s.word} style={{ color: tone(focus.tone) }}>
              {focus.word}
            </span>
          )}
        </div>
        <GlanceLarge glance={focus.glance} />
      </>
    )
  }
  const { head, parts } = summary(belt)
  const due = nextDue(belt)
  return (
    <>
      <span className={s.eyebrow}>The belt</span>
      <strong className={s.boardHead}>{head}</strong>
      <p className={s.boardText}>{parts.join(' · ')}</p>
      <div className={s.roster} aria-hidden="true">
        {belt.map((p) => (
          <span key={p.id} className={s.chip} style={{ borderColor: tone(p.tone) }}>
            <OrbGlyph name={p.glyph} size={18} />
          </span>
        ))}
      </div>
      <ul className={s.wants}>
        {belt
          .filter((p) => p.word !== '')
          .slice(0, 3)
          .map((p) => (
            <li key={p.id} style={{ color: tone(p.tone) }}>
              <b>{p.name}</b> {p.word.toLowerCase()}
            </li>
          ))}
      </ul>
      {due !== null && (
        <p className={s.boardNext}>
          <b>Next</b> {due.item} · {due.when}
        </p>
      )}
    </>
  )
}

const HubGlyph = () => (
  <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
    <path
      d="M5 21V10a7 7 0 0 1 14 0v11M3 21h18M12 3v18"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
    />
    <circle cx="9.3" cy="13.5" r="1.2" fill="currentColor" />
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

/** A stand-in for a portal's body, opened inside the doorway. */
function Body({ portal }: { portal: DoorPortal }) {
  return (
    <>
      <header>
        <OrbGlyph name={portal.glyph} size={24} />
        <strong>{portal.name}</strong>
        <span>The portal&rsquo;s own body opens here</span>
        <i aria-hidden="true">×</i>
      </header>
      <div className={s.bodyMain}>
        <GlanceLarge glance={portal.glance} wide />
        <div className={s.bodyRows}>
          {['Example row one', 'Example row two', 'Example row three'].map((t) => (
            <span key={t}>{t}</span>
          ))}
        </div>
      </div>
    </>
  )
}

/** What a page drawing its own rail on the door is given (slots-medium/, #583). */
export interface DoorRail {
  frame: keyof typeof MONITORS
  workArea: Rect
  scene: DoorScene
  offline: boolean
}

export function GateDoor({ rail }: { rail?: (door: DoorRail) => ReactNode }) {
  const hash = useSyncExternalStore(onHash, () => `${location.hash}|${String(innerWidth)}`)
  const st = useMemo(() => parse(hash.split('|')[0] ?? ''), [hash])
  const [pointed, setPointed] = useState<number | null>(null)
  const [drawn, setDrawn] = useState(0)
  const ready = useCallback(() => {
    setDrawn((n) => n + 1)
  }, [])

  const mon = MONITORS[st.frame]
  const wa = workArea(mon, mon.scale)
  const [W, H] = [Math.round(mon.width / mon.scale), Math.round(mon.height / mon.scale)]
  const sockets = Math.max(st.belt, st.limit === 0 ? Math.min(12, st.belt + 1) : st.limit)
  const scene = placeDoor({ workArea: wa, orbs: st.belt, sockets, slots: 3 })
  const belt = PORTALS.slice(0, st.belt)
  const offline = st.state === 'offline'
  const chosen = Math.min(st.hover, st.belt - 1)
  const hovered = st.state === 'hover' ? chosen : st.state === 'idle' ? pointed : null
  const open = st.state === 'body' ? chosen : null
  const focus = hovered === null ? null : (belt[hovered] ?? null)
  const opened = open === null ? null : (belt[open] ?? null)
  const zoom = st.shot ? 1 : Math.min(1, (innerWidth - 32) / W)
  const { gate, shelf } = scene
  const local = (r: Rect) => place(within(r, gate))
  // The door's art is authored at 760 by 1000 and scaled with the door.
  const k = scene.scale

  return (
    <div className={st.shot ? s.shot : s.page} data-wb-family="glass" data-ready={drawn >= 4}>
      {!st.shot && (
        <nav className={s.bar} aria-label="Prototype controls">
          <b>The tower door</b>
          {(['landscape', 'portrait'] as const).map((f) => (
            <a key={f} href={link(st, { frame: f })} aria-current={st.frame === f}>
              {f}
            </a>
          ))}
          <i />
          {[6, 9, 12].map((n) => (
            <a key={n} href={link(st, { belt: n })} aria-current={st.belt === n}>
              belt {n}
            </a>
          ))}
          <i />
          {STATES.map((x) => (
            <a key={x} href={link(st, { state: x })} aria-current={st.state === x}>
              {x}
            </a>
          ))}
          <i />
          <a href={link(st, { guides: !st.guides })} aria-current={st.guides}>
            guides
          </a>
          <a href={link(st, { shot: true })}>1:1</a>
        </nav>
      )}
      <div style={{ width: W * zoom, height: H * zoom }}>
        <div
          className={s.frame}
          data-frame={st.frame}
          data-state={st.state}
          style={{ width: W, height: H, transform: `scale(${String(zoom)})` }}
        >
          <div className={s.taskbar} style={{ top: wa.y + wa.height, height: H - wa.height }} />
          {rail?.({ frame: st.frame, workArea: wa, scene, offline })}
          {(rail === undefined ? scene.slots : []).map((r, i) => (
            <div key={i} className={s.slot} style={place(r)}>
              <strong>{['Door camera', 'Meals', 'Weight'][i] ?? 'Empty slot'}</strong>
              <span>
                {['Still · Idle', 'Example dish · Dinner · 6:30', '42.0 · +0.0'][i] ??
                  'Pick a view in the hub'}
              </span>
            </div>
          ))}

          {/* The shelf: one rect of the region. Every socket, orb and plate lies inside it. */}
          <section className={s.shelf} style={place(shelf)} aria-label="The belt">
            {scene.tiers.map((_, row) => (
              <div
                key={row}
                className={s.tier}
                style={{ top: (row * shelf.height) / scene.tiers.length }}
              >
                <span className={s.track} />
              </div>
            ))}
            {scene.sockets.map((r, i) => {
              const p = belt[i]
              const plate = scene.plates[i]
              if (p === undefined || plate === undefined) {
                return (
                  <span key={i} className={s.socket} style={place(within(r, shelf))} data-empty />
                )
              }
              const word = offline ? 'Offline' : p.word
              const colour = offline ? tone('neutral') : tone(p.tone)
              return (
                <button
                  key={p.id}
                  type="button"
                  className={s.cell}
                  aria-label={word === '' ? p.name : `${p.name}, ${word}`}
                  aria-pressed={open === i}
                  data-forward={hovered === i}
                  style={{
                    left: plate.x - shelf.x - 4,
                    top: r.y - shelf.y - 6,
                    width: plate.width + 8,
                    height: plate.y + plate.height - r.y + 10,
                  }}
                  onMouseEnter={() => {
                    setPointed(i)
                  }}
                  onMouseLeave={() => {
                    setPointed(null)
                  }}
                  onFocus={() => {
                    setPointed(i)
                  }}
                  onBlur={() => {
                    setPointed(null)
                  }}
                >
                  <span className={s.socket}>
                    <span className={s.orb} style={{ borderColor: colour }}>
                      <img src={SCENE_LAYERS.orb.src} alt="" draggable={false} />
                      <OrbGlyph name={p.glyph} size={40} />
                    </span>
                  </span>
                  <span className={s.plate} data-plate data-two={word !== ''}>
                    <span className={s.plateName} data-long={p.name.length > 12}>
                      {p.name}
                    </span>
                    {word !== '' && (
                      <span className={s.plateWord} style={{ color: colour }}>
                        {word}
                      </span>
                    )}
                  </span>
                </button>
              )
            })}
          </section>

          {/* The doorway: the crown's circle and the rect under its spring line. */}
          <section
            className={s.door}
            style={{ left: gate.x, top: gate.y, transform: `scale(${String(k)})` }}
            data-offline={offline}
            data-lit={hovered !== null || open !== null}
            aria-label="The gate"
          >
            <div className={s.inside}>
              <div className={s.field} data-still={offline}>
                <div className={s.half}>
                  <img src={SCENE_LAYERS.field.src} alt="" draggable={false} />
                </div>
                <Unrolled strip={STRIPS.fieldL} className={s.fieldL} onReady={ready} />
                <Unrolled strip={STRIPS.fieldR} className={s.fieldR} onReady={ready} />
              </div>
              <img className={s.wallL} src={SCENE_LAYERS.wall.src} alt="" draggable={false} />
              <img className={s.wallR} src={SCENE_LAYERS.wall.src} alt="" draggable={false} />
              {opened === null && !offline && <Figure />}
              {opened === null && (
                <>
                  <svg className={s.chains} viewBox="0 0 760 1000" aria-hidden="true">
                    <path d="M196 196V139M564 196V139" />
                  </svg>
                  <div
                    className={s.board}
                    style={local(scene.board)}
                    role="status"
                    data-view={offline ? 'offline' : focus === null ? 'idle' : focus.glance.kind}
                  >
                    <Board belt={belt} focus={focus} offline={offline} />
                  </div>
                </>
              )}
              {opened !== null && (
                <>
                  <div className={s.tympanum}>
                    <span className={s.chip} style={{ borderColor: tone(opened.tone) }}>
                      <OrbGlyph name={opened.glyph} size={24} />
                    </span>
                    <strong>{opened.name}</strong>
                    <span>Open in the doorway</span>
                  </div>
                  <div className={s.body} style={local(scene.body)} data-body>
                    <Body portal={opened} />
                  </div>
                </>
              )}
              <button type="button" className={s.hub} style={local(scene.controls.hub)}>
                <HubGlyph />
                Open the hub
              </button>
              <button type="button" className={s.all} style={local(scene.controls.all)}>
                <AllGlyph />
                All portals
              </button>
            </div>
            <div className={s.crown}>
              <img src={SCENE_LAYERS.ring.src} alt="" draggable={false} />
            </div>
            <Unrolled strip={STRIPS.ringL} className={s.jambL} onReady={ready} />
            <Unrolled strip={STRIPS.ringR} className={s.jambR} onReady={ready} />
            <span className={s.plinthL} />
            <span className={s.plinthR} />
            <span className={s.gem} />
          </section>

          {st.guides && (
            <>
              {scene.shapes.map((sh, i) => (
                <div key={i} className={s.guide} data-kind={sh.kind} style={place(sh.rect)}>
                  <span>{`region ${sh.kind}`}</span>
                </div>
              ))}
              <div className={s.guideHub} style={place(scene.hub)}>
                <span>
                  {`The hub screen opens here: ${String(scene.hub.width)} by ${String(scene.hub.height)} (${scene.hubSide === 'right' ? 'beside' : 'above'} the door)`}
                </span>
              </div>
              <div className={s.guideBody} style={place(scene.body)}>
                <span>{`A body inside: ${String(scene.body.width)} by ${String(scene.body.height)}`}</span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
