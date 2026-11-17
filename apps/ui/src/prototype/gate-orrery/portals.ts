// The prototype's own portals: synthetic names and glance views, in the shape the scene page
// already reads (a name, a glyph, a state word with its tone, and one glance view each).
export type Tone = 'good' | 'warn' | 'bad' | 'neutral'

export type GlanceView =
  | { kind: 'line'; text: string }
  | { kind: 'graph'; value: string; label: string; points: number[] }
  | { kind: 'due'; title: string; when: string }
  | { kind: 'still'; caption: string }

export interface ProtoPortal {
  name: string
  glyph: string
  /** Empty when the portal is ready: a live portal says nothing beyond its own view. */
  word: string
  tone: Tone
  glance: GlanceView
}

const ready = (name: string, glyph: string, glance: GlanceView): ProtoPortal => ({
  name,
  glyph,
  word: '',
  tone: 'good',
  glance,
})

export const PORTALS: ProtoPortal[] = [
  ready('Lights', 'lamp', { kind: 'line', text: 'Three lamps on, warm white' }),
  ready('Door camera', 'door', { kind: 'still', caption: 'Front step · quiet' }),
  ready('Meals', 'dish', { kind: 'due', title: 'Example dish', when: 'Dinner · 6:30' }),
  ready('Weight', 'scale', {
    kind: 'graph',
    value: '42.0',
    label: 'Seven-day trend · +0.0',
    points: [41.2, 41.6, 41.4, 41.9, 41.7, 42.1, 42.0],
  }),
  {
    name: 'Recovery',
    glyph: 'band',
    word: 'No data yet',
    tone: 'neutral',
    glance: { kind: 'line', text: 'No data yet' },
  },
  ready('Physique', 'frame', { kind: 'still', caption: 'Latest set · example' }),
  {
    name: 'Habits',
    glyph: 'chain',
    word: 'Set up in the hub',
    tone: 'warn',
    glance: { kind: 'line', text: 'Set up in the hub' },
  },
  ready('Gratitude', 'jar', { kind: 'line', text: 'Three entries this week' }),
  ready('Usage', 'hourglass', {
    kind: 'graph',
    value: '42%',
    label: 'Of this week’s budget',
    points: [4, 9, 15, 21, 30, 36, 42],
  }),
  ready('Night lamp', 'bulb', { kind: 'due', title: 'Wind down', when: 'Tonight · 10:00' }),
  {
    name: 'Example Portal',
    glyph: 'generic',
    word: 'Not responding',
    tone: 'bad',
    glance: { kind: 'line', text: 'Not responding' },
  },
  ready('Spare', 'generic', { kind: 'line', text: 'All quiet' }),
]

/** The glance slots along the rail, as the plain prototype draws them. */
export const SLOTS = [
  { title: 'Door camera', body: 'Still · quiet' },
  { title: 'Meals', body: 'Example dish · Dinner · 6:30' },
  { title: 'Weight', body: '42.0 · +0.0' },
]

/** The lens's idle line: what the belt says as a whole, from the state words alone. */
export function beltSummary(belt: ProtoPortal[]): { ready: number; look: ProtoPortal[] } {
  const look = belt.filter((p) => p.word !== '')
  return { ready: belt.length - look.length, look }
}
