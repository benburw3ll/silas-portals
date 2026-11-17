// The medium views' stand-in data (#583): one synthetic view per glance shape, each with the
// payload the shape carries today (packages/sdk/src/glance.ts) and, apart from it, the fields a
// medium view would want that no payload has yet (`later`). Dev only; nothing here is anyone's
// data: the names, the numbers and the day are invented.
import type { DueGlance, GraphGlance, LineGlance, StillGlance } from '@silas/sdk'

/** The page's clock: an invented afternoon, so every capture reads the same. */
export const NOW = new Date(2000, 0, 3, 15, 5)
const at = (day: number, hour: number, minute = 0) =>
  new Date(2000, 0, day, hour, minute).toISOString()

/** A label and a value the portal words itself. */
export interface Pair {
  label: string
  value: string
}

interface ViewBase {
  /** The portal's name and orb glyph. */
  portal: string
  glyph: string
  /** The view's label, as the slot picker calls it. */
  label: string
  /** When the view's data was built. */
  updatedAt: Date
}

export type SlotView = ViewBase &
  (
    | { kind: 'line'; payload: LineGlance; later: { values: Pair[] } }
    | { kind: 'still'; payload: StillGlance; src: string }
    | { kind: 'graph'; payload: GraphGlance; later: { stats: Pair[] } }
    | { kind: 'due'; payload: DueGlance; later: { next: DueGlance[] } }
    | { kind: 'card' }
  )
export type ViewKind = SlotView['kind']

/** A drawn stand-in still: a lit door at night with a parcel on the step. No photograph. */
const STILL_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">
<defs>
<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0b0a1c"/><stop offset="1" stop-color="#1c1a34"/></linearGradient>
<radialGradient id="glow" cx="0.5" cy="0.45" r="0.6"><stop offset="0" stop-color="#ffb05a" stop-opacity="0.5"/><stop offset="1" stop-color="#ffb05a" stop-opacity="0"/></radialGradient>
<linearGradient id="path" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3a3148"/><stop offset="1" stop-color="#17131f"/></linearGradient>
</defs>
<rect width="640" height="360" fill="url(#sky)"/>
<circle cx="540" cy="58" r="22" fill="#d8d2ff" opacity="0.8"/>
<g fill="#fff" opacity="0.7"><circle cx="70" cy="40" r="1.5"/><circle cx="150" cy="84" r="1.2"/><circle cx="420" cy="34" r="1.4"/><circle cx="600" cy="130" r="1.2"/><circle cx="258" cy="26" r="1"/></g>
<rect x="150" y="60" width="340" height="210" fill="#221c2e"/>
<path d="M130 64 320 8l190 56z" fill="#17131f"/>
<rect x="178" y="110" width="66" height="78" rx="3" fill="#120f1a"/><path d="M211 110v78M178 149h66" stroke="#2c2538" stroke-width="3"/>
<rect x="396" y="110" width="66" height="78" rx="3" fill="#2b2233"/><rect x="402" y="116" width="54" height="66" fill="#ffc77a" opacity="0.35"/><path d="M429 110v78M396 149h66" stroke="#2c2538" stroke-width="3"/>
<ellipse cx="320" cy="210" rx="150" ry="120" fill="url(#glow)"/>
<path d="M284 270V150a36 36 0 0 1 72 0v120z" fill="#3a2a22"/>
<path d="M291 270V152a29 29 0 0 1 58 0v118z" fill="#ffb05a" opacity="0.9"/>
<path d="M320 124v146" stroke="#3a2a22" stroke-width="5"/><circle cx="329" cy="212" r="3.5" fill="#3a2a22"/>
<rect x="364" y="150" width="12" height="20" rx="3" fill="#ffd9a0"/>
<path d="M0 270h640v90H0z" fill="#15121e"/>
<path d="M262 270h116l70 90H192z" fill="url(#path)"/>
<rect x="256" y="264" width="128" height="12" fill="#4a3f58"/>
<rect x="338" y="238" width="34" height="27" fill="#a47c4c"/><path d="M338 251h34M355 238v27" stroke="#6f5230" stroke-width="2"/>
<path d="M40 270c0-40 22-62 36-62s36 22 36 62zM520 270c0-34 20-54 34-54s34 20 34 54z" fill="#0f0d17"/>
</svg>`
export const STILL_SRC = `data:image/svg+xml,${encodeURIComponent(STILL_SVG.replaceAll('\n', ''))}`

const WEIGHTS = [42.6, 42.5, 42.7, 42.4, 42.3, 42.4, 42.2, 42.3, 42.1, 42.2, 42.0, 42.1, 42.0, 42.0]

export const VIEWS: Record<ViewKind, SlotView> = {
  still: {
    kind: 'still',
    portal: 'Door camera',
    glyph: 'door',
    label: 'Latest still',
    updatedAt: new Date(2000, 0, 3, 15, 2),
    payload: { blob: null, caption: 'Parcel on the step', state: 'Motion, 3 minutes ago' },
    src: STILL_SRC,
  },
  graph: {
    kind: 'graph',
    portal: 'Weight',
    glyph: 'scale',
    label: 'Last 14 days',
    updatedAt: new Date(2000, 0, 3, 7, 30),
    payload: {
      points: WEIGHTS.map((value, i) => ({ at: at(i - 10, 7, 30), value })),
      value: '42.0',
      change: '-0.6 in 14 days',
    },
    later: {
      stats: [
        { label: 'Lowest', value: '42.0' },
        { label: 'Highest', value: '42.7' },
        { label: 'Average', value: '42.3' },
      ],
    },
  },
  due: {
    kind: 'due',
    portal: 'Meals',
    glyph: 'dish',
    label: 'Up next',
    updatedAt: new Date(2000, 0, 3, 12, 0),
    payload: { title: 'Example dish', at: at(3, 18, 30), state: 'Dinner' },
    later: {
      next: [
        { title: 'Example porridge', at: at(4, 8, 0), state: 'Breakfast' },
        { title: 'Example soup', at: at(4, 12, 30), state: 'Lunch' },
        { title: 'Example stew', at: at(4, 18, 30), state: 'Dinner' },
      ],
    },
  },
  line: {
    kind: 'line',
    portal: 'Lights',
    glyph: 'lamp',
    label: 'At a glance',
    updatedAt: new Date(2000, 0, 3, 14, 40),
    payload: { value: '3 lamps on, evening scene', state: '', tone: 'good' },
    later: {
      values: [
        { label: 'On', value: '3 of 8' },
        { label: 'Scene', value: 'Evening' },
        { label: 'Brightest', value: '80%' },
        { label: 'Last change', value: '2:40 PM' },
      ],
    },
  },
  card: {
    kind: 'card',
    portal: 'Example Portal',
    glyph: 'bulb',
    label: 'Switches',
    updatedAt: new Date(2000, 0, 3, 15, 0),
  },
}

export const VIEW_KINDS = Object.keys(VIEWS) as ViewKind[]
/** The rail the page opens with: the three shapes that draw the most. */
export const DEFAULT_VIEWS: ViewKind[] = ['still', 'graph', 'due']
