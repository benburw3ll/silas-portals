// The prototype's own portals: synthetic names, states and glances, shaped as the scene page
// reads them (apps/ui/src/scene/data.ts: name, glyph, state word and tone) plus one glance view
// each (a line, a still, a graph or a due item). Nothing here is anyone's data.
export type Tone = 'good' | 'warn' | 'bad' | 'info' | 'neutral'

export type Glance =
  | { kind: 'line'; value: string; note: string }
  | { kind: 'graph'; value: string; note: string; points: number[] }
  | { kind: 'still'; note: string }
  | { kind: 'due'; title: string; when: string }

export interface Portal {
  id: string
  name: string
  glyph: string
  word: string
  tone: Tone
  glance: Glance
}

const p = (name: string, glyph: string, word: string, tone: Tone, glance: Glance): Portal => ({
  id: `example-${name.toLowerCase().replaceAll(' ', '-')}`,
  name,
  glyph,
  word,
  tone,
  glance,
})

const SETUP = 'Set up in the hub'
const EMPTY = 'No data yet'
const FAILING = 'Not responding'
export const OFFLINE = 'Offline'

/** In belt order: clockwise from the lower left. */
export const PORTALS: Portal[] = [
  p('Lights', 'lamp', '3 on', 'good', { kind: 'line', value: '3 on', note: '2 off' }),
  p('Door camera', 'door', 'Idle', 'good', { kind: 'still', note: 'Still · Idle' }),
  p('Usage', 'hourglass', SETUP, 'warn', { kind: 'line', value: '--', note: SETUP }),
  p('Weight', 'scale', '42.0', 'good', {
    kind: 'graph',
    value: '42.0',
    note: '+0.0 this week',
    points: [42.4, 42.3, 42.5, 42.2, 42.1, 42.2, 42.0, 41.9, 42.1, 42.0, 42.0, 42.0],
  }),
  p('Recovery', 'band', 'Ready', 'good', {
    kind: 'graph',
    value: '70',
    note: 'Ready',
    points: [52, 61, 58, 66, 72, 64, 59, 68, 74, 71, 66, 70],
  }),
  p('Physique', 'frame', EMPTY, 'neutral', { kind: 'line', value: '--', note: EMPTY }),
  p('Habits', 'chain', 'On track', 'good', {
    kind: 'due',
    title: 'Example check-in',
    when: 'Due today',
  }),
  p('Gratitude', 'jar', '1 today', 'good', { kind: 'line', value: '1 today', note: '7 this week' }),
  p('Meals', 'dish', 'Dinner next', 'good', {
    kind: 'due',
    title: 'Example dish',
    when: 'Dinner · 6:30',
  }),
  p('Example Portal', 'generic', 'Ready', 'good', {
    kind: 'line',
    value: 'Ready',
    note: 'Nothing due',
  }),
  p('Spare', 'bulb', FAILING, 'bad', { kind: 'line', value: '--', note: FAILING }),
  p('Workshop', 'generic', 'Idle', 'good', {
    kind: 'line',
    value: 'Idle',
    note: 'Nothing running',
  }),
]

/** The belt in plain words, for the "now" plate: what needs the owner first, else all is well. */
export function summary(belt: Portal[], online: boolean): string {
  if (!online) return OFFLINE
  if (belt.length === 0) return 'No portals on the belt'
  const setup = belt.filter((b) => b.word === SETUP).length
  const failing = belt.filter((b) => b.word === FAILING).length
  const parts = [
    ...(setup > 0 ? [setup === 1 ? '1 needs setup' : `${String(setup)} need setup`] : []),
    ...(failing > 0 ? [`${String(failing)} not responding`] : []),
  ]
  return parts.length === 0 ? 'All portals ready' : parts.join(' · ')
}
