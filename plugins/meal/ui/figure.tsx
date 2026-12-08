// The body figure on Meal's calendar (the owner's ask, 2026-11-26): a small anatomy chart, front
// and back, whose muscle plates light for what a day trained; a sleeper under a crescent for a
// rest day; a heavy figure, small in the day's corner, for a fail day. Drawn as plates over one fused silhouette, so the
// seams between the plates are the silhouette showing through. Plates are drawn for the right
// half and mirrored. Decorative: the day's button or caption says the same in words. Colours are
// the family's tokens only (#358).
import type { ReactNode } from 'react'
import type { Muscle } from '../muscles.ts'

/** The silhouette under the plates, and the seams between them. */
const SEAM = 'var(--wb-menu-bg)'
/**
 * A plate that is not lit, and what is never lit (the head, the hands, the knees, the feet): the
 * text's colour, thinly, over the seam. The control tokens sat too close to the seam and to a
 * day's card on the console, so an unlit figure all but vanished (the owner's console, 2026-11-26).
 */
const PLATE = { fill: 'var(--wb-text)', fillOpacity: 0.24 }
const BONE = { fill: 'var(--wb-text)', fillOpacity: 0.12 }
const LIT = 'var(--wb-tone-info)'
const BAD = 'var(--wb-tone-bad)'
const ASLEEP = 'var(--wb-text-muted)'
/** A figure drawn faint, for a day whose training is not known: still plain on a day's card. */
const DIM = 0.6

/** One plate: the group it lights with (null: never), its path, and whether it has a twin. */
type Plate = readonly [muscle: Muscle | null, d: string, mirrored: boolean]

const UPPER_ARM =
  'M87.5,73 C90,78 94,80.5 97.5,79.5 C101.5,88 103,100 101.5,113 L92,113 C90,102 88,89 87.5,73 Z'
const FOREARM =
  'M92,116.5 L101.8,116.5 C104.5,127 106,140 105.5,153 L99.5,153 C96.5,142 93,129 92,116.5 Z'
const SHOULDER =
  'M84,49 C91,47.5 97.5,53 98.5,64 C98.6,70 96.5,75 93.5,79 C91.5,72 88.5,66 86.5,60 C85,56 84,52 84,49 Z'
const HAND =
  'M99.6,156 C103.5,155 107,157 106.8,162 C106.6,167 104.6,171 102.4,171 C100,171 98.6,166 98.8,161 Z'

const FRONT: readonly Plate[] = [
  [null, 'M54.5,33 L65.5,33 L67,45.5 L53,45.5 Z', false],
  ['traps', 'M67.5,40 C72,45 78,48 83.5,48.6 L68.4,49.4 Z', true],
  ['frontDelts', SHOULDER, true],
  ['chest', 'M61.6,52 L82,50.6 C85,56 86,63 84.2,70 C80,77.5 70,80.5 61.6,77.5 Z', true],
  ['abs', 'M61.2,83.6 C63.4,83.7 65.6,83.3 67.4,82.6 L67.2,93.4 L61.2,93.8 Z', true],
  ['abs', 'M61.2,96.2 L67.1,95.8 L66.9,106.4 L61.2,106.8 Z', true],
  ['abs', 'M61.2,109.2 L66.8,108.8 L66.6,117.6 C65.4,121.6 63.4,125.2 61.2,128.2 Z', true],
  [
    'obliques',
    'M70.4,81.5 C76,80.5 81.5,77 84.6,73.6 C85,86 82.5,100 79.6,112 C77.6,118 74,121.5 70,122.6 Z',
    true,
  ],
  ['biceps', UPPER_ARM, true],
  ['forearms', FOREARM, true],
  [null, HAND, true],
  [
    null,
    'M62.2,126 C67,124 76,121.6 81.4,116.6 C82.6,120 83.2,123 83.4,126.4 C76,131 68,134 62.2,135 Z',
    true,
  ],
  [
    'adductors',
    'M62.2,138.6 C64.6,138.2 67,137.6 69.4,136.8 C69.6,148 68.6,160 66.4,171 C64.2,160 62,150 62.2,138.6 Z',
    true,
  ],
  [
    'quads',
    'M71.8,136 C76,134.6 80,132.4 83.6,130 C85.4,148 84,168 79.4,186 L66.2,186 C66.6,181.6 67.1,177.6 67.8,174 C70.4,162 72,149 71.8,136 Z',
    true,
  ],
  [null, 'M65.6,189.5 L79,189.5 C80,193 80,196 79,199 L66,199 C65,196 65,193 65.6,189.5 Z', true],
  [
    'calves',
    'M65.8,202.4 L79.4,202.4 C82,214 81,229 77.4,243 L69.4,243 C66.4,230 64.8,215 65.8,202.4 Z',
    true,
  ],
  [null, 'M69,246 L78,246 C80.5,248.5 82,251 82,253.5 L67,253.5 C67,251 67.6,248.4 69,246 Z', true],
]

const BACK: readonly Plate[] = [
  [null, 'M54.5,31 L65.5,31 L66.4,37 L53.6,37 Z', false],
  [
    'traps',
    'M60,37.4 C64,41 72,46.4 83.6,48.6 C78,52.4 70.4,55.6 66,60 L60,64.4 L54,60 C49.6,55.6 42,52.4 36.4,48.6 C48,46.4 56,41 60,37.4 Z',
    false,
  ],
  ['midBack', 'M60,67.4 L65.8,63.2 C65.4,72 63.4,81 60,89.6 C56.6,81 54.6,72 54.2,63.2 Z', false],
  ['rearDelts', SHOULDER, true],
  [
    'lats',
    'M68.6,61.6 C73.4,57.6 79.4,54.6 84.4,53 C86.6,61 86.4,71 84.4,80 C80.6,94 73,106 63,113.6 L62.4,92 C65.4,82.6 67.6,72.4 68.6,61.6 Z',
    true,
  ],
  ['lowerBack', 'M52.4,117.6 C57,113.8 63,113.8 67.6,117.6 L68.8,127.4 L51.2,127.4 Z', false],
  ['triceps', UPPER_ARM, true],
  ['forearms', FOREARM, true],
  [null, HAND, true],
  [
    'obliques',
    'M70.6,116 C75,112 79,106 81.6,100 C82.8,107 83,114 82.6,121 C78.6,122.4 74.6,122.6 70.6,122 Z',
    true,
  ],
  [
    'glutes',
    'M61.6,130.4 C68,125.6 78,125 83.4,129.6 C85.6,139 83,149.6 75,152.4 C69,154 63.6,151.6 61.6,147 Z',
    true,
  ],
  [
    'adductors',
    'M62.2,153.8 C64,155.2 66,156.2 68,156.6 C68,164 67,172 65.6,179 C63.6,171 62.2,162 62.2,153.8 Z',
    true,
  ],
  [
    'hamstrings',
    'M70.4,156.8 C74.8,156.4 79,154.4 82.8,151.4 C84.6,163 83.4,175 79.4,186.6 L66,186.6 C66.4,184.6 66.8,182.6 67.2,180.6 C69,172.6 70.2,164.6 70.4,156.8 Z',
    true,
  ],
  [null, 'M65.8,190 L79,190 L79.2,194.6 L65.6,194.6 Z', true],
  [
    'calves',
    'M65.4,198.4 C67.4,196.8 69.6,196 71.6,195.8 L71.6,224 C69.8,225.6 68,226.2 66.4,226 C63.6,216 63.4,206 65.4,198.4 Z',
    true,
  ],
  [
    'calves',
    'M73.6,195.8 C75.8,196 77.8,196.8 79.4,198 C84,208 83.2,220 79,230.6 C77,229 75.2,226.6 73.6,224 Z',
    true,
  ],
  [
    null,
    'M67.4,229 C69.4,228.6 71,227.6 72.6,226.4 C74,228.6 75.8,230.8 77.6,232.6 C76.8,236.6 76.4,240 76.4,243.4 L69.4,243.4 C69.4,239 68.4,234 67.4,229 Z',
    true,
  ],
  [null, 'M69.4,246.4 L77,246.4 L78.4,253.5 L68,253.5 Z', true],
]

/** The figure's box: every drawing here is 120 wide by 260 tall, but the sleeper's. */
const BOX = { width: 120, height: 260 }
const MIRROR = 'translate(120,0) scale(-1,1)'

/** A plate's paint: lit in the accent, a group's plate unlit, or bone. */
interface Paint {
  fill: string
  fillOpacity?: number
}

/** Each plate and its twin, painted as `paint` says (undefined: the group's own paint). */
function plates(shapes: readonly Plate[], paint?: (m: Muscle | null) => Paint): ReactNode {
  return shapes.flatMap(([m, d, mirrored], i) => {
    const p = paint === undefined ? {} : paint(m)
    const one = <path key={i} d={d} {...p} />
    if (!mirrored) return [one]
    return [one, <path key={`${String(i)}m`} d={d} transform={MIRROR} {...p} />]
  })
}

/** A group of shapes fused into one silhouette: the seam colour, filled and stroked wide. */
function Fused({ children }: { children: ReactNode }) {
  return (
    <g fill={SEAM} stroke={SEAM} strokeWidth={5} strokeLinejoin="round">
      {children}
    </g>
  )
}

/**
 * The figure from the front or the back, `height` px tall, with the plates of `lit` in the
 * accent. `dim` draws it faint, for a day whose training is not known.
 */
export function BodyFigure(props: {
  view: 'front' | 'back'
  lit: ReadonlySet<Muscle>
  height: number
  dim?: boolean
}) {
  const shapes = props.view === 'front' ? FRONT : BACK
  const head = { cx: 60, cy: 20.5, rx: 10.6, ry: 13 }
  return (
    <svg
      viewBox={`0 0 ${String(BOX.width)} ${String(BOX.height)}`}
      width={(props.height * BOX.width) / BOX.height}
      height={props.height}
      aria-hidden="true"
      data-view={props.view}
      style={{ display: 'block', flex: 'none', opacity: props.dim === true ? DIM : 1 }}
    >
      <Fused>
        <ellipse {...head} />
        {plates(shapes)}
      </Fused>
      <ellipse {...head} {...BONE} />
      {plates(shapes, (m) => (m === null ? BONE : props.lit.has(m) ? { fill: LIT } : PLATE))}
    </svg>
  )
}

/** The front and the back side by side: what a day trained, at a glance. */
export function BodyPair(props: { lit: ReadonlySet<Muscle>; height: number; dim?: boolean }) {
  return (
    <span
      aria-hidden="true"
      style={{ display: 'inline-flex', gap: Math.max(2, Math.round(props.height / 28)) }}
    >
      <BodyFigure view="front" {...props} />
      <BodyFigure view="back" {...props} />
    </span>
  )
}

/**
 * The sleeper's box: its drawing is 120 by 70, cut to what it covers (the crescent down to the
 * floor's line), so the sleeper takes all the width it is given.
 */
const SLEEPER = { x: 2, y: 4, width: 116, height: 60 }

/**
 * A rest day: a sleeper on its back in profile, feet up, under a crescent. `width` px wide at
 * most: never wider than the room it is in (a calendar day's cell), its height to match.
 */
export function RestFigure({ width }: { width: number }) {
  const parts = (
    <>
      <ellipse cx={21.5} cy={44.6} rx={7.8} ry={7.2} />
      <path d="M31.6,41.6 C37,37.6 45,35.6 52,36.6 C58,37.6 63,40 67.6,42.4 L67.6,57.4 L33,57.4 C30.6,53 30.2,46 31.6,41.6 Z" />
      <path d="M70.6,43.4 C77,43 84,43.4 90,44.4 L90.4,57.4 L70.6,57.4 Z" />
      <path d="M93.2,45 C98,45.6 103,46.6 107,48 L107,57.4 L93.4,57.4 Z" />
      <path d="M109.6,39.6 C112.6,39 115,41 115,44 L115,57.4 L109.6,57.4 Z" />
    </>
  )
  const pillow = { x: 5, y: 52.4, width: 28, height: 7, rx: 3.5 }
  return (
    <svg
      viewBox={`${String(SLEEPER.x)} ${String(SLEEPER.y)} ${String(SLEEPER.width)} ${String(SLEEPER.height)}`}
      width={width}
      height={(width * SLEEPER.height) / SLEEPER.width}
      aria-hidden="true"
      data-view="rest"
      style={{ display: 'block', flex: 'none', maxWidth: '100%', height: 'auto' }}
    >
      <path
        d="M93,6 C88.5,8 86,12.6 86.8,17.6 C87.6,22.6 91.6,26.4 96.6,27 C92.6,29.4 87.4,29 83.8,25.6 C79.6,21.6 79.4,15 83.4,10.8 C86,8 89.6,6.4 93,6 Z"
        fill={LIT}
      />
      <circle cx={68} cy={13} r={1.4} fill={LIT} opacity={0.6} />
      <circle cx={106} cy={23} r={1.1} fill={LIT} opacity={0.45} />
      <Fused>
        <rect {...pillow} />
        {parts}
      </Fused>
      <rect {...pillow} {...BONE} />
      <g fill={ASLEEP}>{parts}</g>
      <path
        d="M38,46.4 C46,45 55,46.4 62,49.4 C64.4,50.6 64.2,53.6 61.6,53.8 C53,54.2 44,53.4 37.6,51 Z"
        fill={SEAM}
        opacity={0.5}
      />
      <path
        d="M3,61.6 H117"
        stroke={BONE.fill}
        strokeOpacity={0.3}
        strokeWidth={2}
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  )
}

/**
 * A fail day's mark: the figure front on with a round middle, in the bad tone, `height` px tall.
 * It sits beside the day's training figure, never in its place.
 */
export function SoftFigure({ height }: { height: number }) {
  const torso =
    'M60,49 C70,48.4 80,49 87,52 C92,60 95,74 96.6,90 C98,104 95,118 88,127 C80,134 68,136.4 60,136.4 C52,136.4 40,134 32,127 C25,118 22,104 23.4,90 C25,74 28,60 33,52 C40,49 50,48.4 60,49 Z'
  const arm =
    'M90,54 C97,54 102,60 103.6,70 C105.6,84 107,100 107.6,114 C107.8,120 106.6,128 105.6,134 L98.6,134 C98.6,126 97.6,118 96.4,110 C95.6,96 94,78 90,54 Z'
  const leg =
    'M62,138 C70,138 79,135.6 86.6,130 C89,146 88,166 84,186 C83,204 82,224 80,243 L69.4,243 C67.4,226 66.4,206 65.6,188 C63.4,172 61.8,154 62,138 Z'
  const foot =
    'M68.6,246 L80,246 C82.6,248.6 84,251 84,253.5 L66.6,253.5 C66.6,251 67.2,248.4 68.6,246 Z'
  const parts = (
    <>
      <ellipse cx={60} cy={21} rx={11} ry={13} />
      <path d="M54,33 L66,33 L68,47 L52,47 Z" />
      <path d={torso} />
      {[arm, leg, foot].flatMap((d) => [
        <path key={d} d={d} />,
        <path key={`${d}m`} d={d} transform={MIRROR} />,
      ])}
    </>
  )
  return (
    <svg
      viewBox={`0 0 ${String(BOX.width)} ${String(BOX.height)}`}
      width={(height * BOX.width) / BOX.height}
      height={height}
      aria-hidden="true"
      data-view="fail"
      style={{ display: 'block', flex: 'none' }}
    >
      <Fused>{parts}</Fused>
      <g fill={BAD} opacity={0.72}>
        {parts}
      </g>
    </svg>
  )
}
