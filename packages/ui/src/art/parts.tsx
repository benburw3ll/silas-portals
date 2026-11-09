// The scene's art (docs/design/desktop-scene.md section 11). The defaults (#435) are image layers
// cut from the owner's renders (layers.ts); the vector parts (#394), in SVG and CSS on the art
// tokens (Art.module.css), are their still fallbacks when an image cannot load. All decorative
// (aria-hidden, no pointer events) and never drawn over content: the frames sit outside their box.
// The field is the one animated layer; each part takes `still`.
import { useState, type CSSProperties, type ReactNode } from 'react'
import styles from './Art.module.css'
import { RING_BORDER, SCENE_FRAMES, SCENE_LAYERS, type FrameLayer } from './layers.ts'

export interface StillProps {
  /** Draw without motion: reduced motion, hidden, covered or on battery. */
  still?: boolean | undefined
}

const art = (name: string, still: boolean | undefined) => ({
  'aria-hidden': true as const,
  'data-art': name,
  'data-still': still === true,
})

/** The violet energy inside the ring: the one animated layer (transform and opacity, 30 fps). */
export function GateBackground({ still }: StillProps) {
  return (
    <div className={styles.background} {...art('gate.background', still)}>
      <div className={still === true ? styles.fieldStill : styles.field} />
    </div>
  )
}

const RIVETS = Array.from({ length: 16 }, (_, i) => (i * Math.PI) / 8)

/** Blackened iron with aged brass edges, rivets and a keystone. Static. */
export function GateRing({ still }: StillProps) {
  return (
    <svg className={styles.ring} viewBox="0 0 100 100" {...art('gate.ring', still)}>
      <circle className={styles.iron} cx="50" cy="50" r="47" strokeWidth="6" />
      <circle className={styles.brassLine} cx="50" cy="50" r="50" strokeWidth="0.6" />
      <circle className={styles.brassLine} cx="50" cy="50" r="44" strokeWidth="0.8" />
      {RIVETS.map((a) => (
        <circle
          key={a}
          className={styles.brass}
          cx={50 + 47 * Math.cos(a)}
          cy={50 + 47 * Math.sin(a)}
          r="0.9"
        />
      ))}
      <path className={styles.brass} d="M50 0.5 53 4 50 8 47 4z" />
    </svg>
  )
}

/** The ember circuits up the wall, outside the gate; `glow` after something ran. Static. */
export function GateWall({ glow = false, still }: StillProps & { glow?: boolean }) {
  return (
    <svg
      className={styles.wall}
      viewBox="0 0 100 160"
      preserveAspectRatio="xMaxYMax meet"
      data-glow={glow}
      {...art('gate.wall', still)}
    >
      <path
        className={styles.circuit}
        d="M96 156V128H72V96H56V56H36V8M72 128V104H88V64M56 96H30V64H14V30M36 56H22V40"
      />
      {[
        [72, 128],
        [56, 96],
        [36, 56],
        [88, 64],
        [14, 30],
        [22, 40],
        [36, 8],
      ].map(([x, y]) => (
        <circle key={`${String(x)}-${String(y)}`} className={styles.node} cx={x} cy={y} r="2.2" />
      ))}
    </svg>
  )
}

/** Silas at his AND / OR / IF-THEN bench with relays and a truth table; idle or `busy`. */
export function Bench({ busy = false, still }: StillProps & { busy?: boolean }) {
  return (
    <svg
      className={styles.bench}
      viewBox="0 0 200 120"
      data-busy={busy}
      {...art('gate.bench', still)}
    >
      <rect className={styles.panel} x="6" y="16" width="70" height="76" rx="3" />
      {['AND', 'OR', 'IF-THEN'].map((label, i) => (
        <g key={label}>
          <rect className={styles.gateBox} x="12" y={24 + i * 22} width="46" height="14" rx="2" />
          <text className={styles.label} x="35" y={34 + i * 22} textAnchor="middle">
            {label}
          </text>
          <path className={styles.wire} d={`M58 ${String(31 + i * 22)}h30`} />
        </g>
      ))}
      <rect className={styles.panel} x="150" y="6" width="44" height="58" rx="3" />
      {Array.from({ length: 12 }, (_, i) => (
        <circle
          key={i}
          className={i % 3 === 2 && i !== 2 ? styles.lampOn : styles.lamp}
          cx={160 + (i % 3) * 12}
          cy={16 + Math.floor(i / 3) * 13}
          r="3"
        />
      ))}
      {[96, 110, 124].map((x) => (
        <g key={x}>
          <rect className={styles.panel} x={x} y="78" width="10" height="16" rx="1.5" />
          <circle className={styles.relay} cx={x + 5} cy="74" r="2.6" />
        </g>
      ))}
      <rect className={styles.brass} x="2" y="94" width="196" height="5" rx="2" />
      <g className={styles.figure}>
        <path d="M150 94c0-14 6-22 15-22s15 8 15 22z" />
        <path d="M152 58l4-12 5 10M178 58l-4-12-5 10" />
        <circle cx="165" cy="62" r="10" />
        <path className={styles.arm} d="M156 80 140 86" />
      </g>
      <circle className={styles.goggle} cx="161" cy="62" r="2.6" />
      <circle className={styles.goggle} cx="169" cy="62" r="2.6" />
    </svg>
  )
}

/** An orb's glass sphere with a warm interior; the glyph sits inside, the state ring outside. */
export function OrbSphere({ children, still }: StillProps & { children?: ReactNode }) {
  return (
    <span className={styles.sphere} data-art="orb.sphere" data-still={still === true}>
      <span className={styles.glass} aria-hidden="true" />
      <span className={styles.glyph}>{children}</span>
    </span>
  )
}

function Corners({ name, still, large }: StillProps & { name: string; large: boolean }) {
  return (
    <div className={large ? styles.frameLarge : styles.frame} {...art(name, still)}>
      <span />
      <span />
      <span />
      <span />
    </div>
  )
}

/** A glance slot's brass corners, outside its box so nothing is drawn over the view. */
export function SlotFrame({ still }: StillProps) {
  return <Corners name="slot.frame" still={still} large={false} />
}

/** The focus view's brass corners, outside its box. */
export function FocusFrame({ still }: StillProps) {
  return <Corners name="focus.frame" still={still} large />
}

// The image defaults (#435). Each draws its layer from the owner's renders and, if the image
// cannot load, its vector part above as a still.

/** Where the gate's box sits in the work area: its distance from the left and bottom edges. */
export interface WallAnchor {
  left: number
  bottom: number
}

/** True once the layer's image failed to load: the part then draws its vector still. */
function useFailed(): [boolean, () => void] {
  const [failed, setFailed] = useState(false)
  return [
    failed,
    () => {
      setFailed(true)
    },
  ]
}

/** The violet energy disc inside the ring: the one animated layer, a slow opacity pulse. */
export function GateFieldImage({ still }: StillProps) {
  const [failed, fail] = useFailed()
  if (failed) return <GateBackground still />
  return (
    <div className={`${styles.layer} ${styles.fieldBack}`} {...art('gate.background', still)}>
      <img
        className={still === true ? styles.pulseStill : styles.pulse}
        src={SCENE_LAYERS.field.src}
        alt=""
        draggable={false}
        onError={fail}
      />
    </div>
  )
}

/** The iron and brass ring with its studs, scaled to the gate's box. Static. */
export function GateRingImage({ still }: StillProps) {
  const [failed, fail] = useFailed()
  if (failed) return <GateRing still />
  return (
    <img
      className={styles.layer}
      src={SCENE_LAYERS.ring.src}
      alt=""
      draggable={false}
      onError={fail}
      {...art('gate.ring', still)}
    />
  )
}

/** The ember circuits and arches up the left edge, behind the ring, from the work area's left
 * and bottom when the page says where they are; `glow` after something ran. Static. */
export function GateWallImage({
  glow = false,
  anchor,
  still,
}: StillProps & { glow?: boolean; anchor?: WallAnchor | undefined }) {
  const [failed, fail] = useFailed()
  if (failed) return <GateWall glow={glow} still />
  // Placed from the gate's padding box, inside its border.
  const at: CSSProperties | undefined =
    anchor === undefined
      ? undefined
      : {
          left: -(anchor.left + RING_BORDER),
          bottom: -(anchor.bottom + RING_BORDER),
          right: 'auto',
        }
  return (
    <img
      className={styles.wallImage}
      style={at}
      src={SCENE_LAYERS.wall.src}
      alt=""
      draggable={false}
      onError={fail}
      data-glow={glow}
      {...art('gate.wall', still)}
    />
  )
}

/** The panel's words, drawn over the figure's blank plates (the image carries no text), in the
 * image's own px: word, x, y, size. */
const FIGURE_WORDS: [string, number, number, number][] = [
  ['AND', 250, 290, 30],
  ['OR', 250, 402, 30],
  ['IF-THEN', 285, 511, 27],
  ['A', 595, 153, 24],
  ['B', 657, 153, 24],
  ['OUT', 742, 153, 24],
]

/** Silas at his AND / OR / IF-THEN panel with the relays and the tubes, in the ring's inside;
 * idle or `busy`, and gone while a body or the hub is `inside` the ring. */
export function FigureImage({
  busy = false,
  inside = false,
  still,
}: StillProps & { busy?: boolean; inside?: boolean }) {
  const [failed, fail] = useFailed()
  if (inside) return null
  if (failed) return <Bench busy={busy} still />
  const { src, width, height } = SCENE_LAYERS.figure
  return (
    <svg
      className={styles.figureImage}
      viewBox={`0 0 ${String(width)} ${String(height)}`}
      data-busy={busy}
      {...art('gate.bench', still)}
    >
      <image href={src} width={width} height={height} onError={fail} />
      {FIGURE_WORDS.map(([word, x, y, size]) => (
        <text
          key={word}
          className={styles.figureWord}
          x={x}
          y={y}
          fontSize={size}
          textAnchor="middle"
          dominantBaseline="central"
        >
          {word}
        </text>
      ))}
    </svg>
  )
}

/** One glass sphere with its warm interior; the glyph sits over it, the state ring outside. */
export function OrbSphereImage({ children, still }: StillProps & { children?: ReactNode }) {
  const [failed, fail] = useFailed()
  if (failed) return <OrbSphere still>{children}</OrbSphere>
  return (
    <span className={styles.sphereImage} data-art="orb.sphere" data-still={still === true}>
      <img
        className={styles.sphereGlass}
        src={SCENE_LAYERS.orb.src}
        alt=""
        aria-hidden="true"
        draggable={false}
        onError={fail}
      />
      <span className={styles.glyph}>{children}</span>
    </span>
  )
}

/** A nine-slice border all outside the box: the corners never stretch and the edges repeat in
 * whole tiles, so one image fits every slot size and the focus rect. Its glass middle (`fill`)
 * lies under the view, filling the view's rounded corners; nothing is drawn over the view. */
export const nineSlice = ({ src, slice, border }: FrameLayer): CSSProperties => ({
  top: -border,
  right: -border,
  bottom: -border,
  left: -border,
  borderStyle: 'solid',
  borderColor: 'transparent',
  borderWidth: border,
  borderImageSource: `url("${src}")`,
  borderImageSlice: `${String(slice)} fill`,
  borderImageWidth: `${String(border)}px`,
  borderImageRepeat: 'round',
})

function NineSlice({
  name,
  frame,
  still,
  large,
}: StillProps & { name: string; frame: FrameLayer; large: boolean }) {
  const [failed, fail] = useFailed()
  if (failed) return <Corners name={name} still large={large} />
  return (
    <div className={styles.nine} style={nineSlice(frame)} {...art(name, still)}>
      {/* Never shown: it only tells whether the frame's image loads. */}
      <img className={styles.probe} src={frame.src} alt="" onError={fail} />
    </div>
  )
}

/** A glance slot's dark glass edge with its corners, outside its box. */
export function SlotFrameImage({ still }: StillProps) {
  return <NineSlice name="slot.frame" frame={SCENE_FRAMES.slot} still={still} large={false} />
}

/** The focus view's frame in the same material, outside its box. */
export function FocusFrameImage({ still }: StillProps) {
  return <NineSlice name="focus.frame" frame={SCENE_FRAMES.focus} still={still} large />
}
