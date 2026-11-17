// The tower door's stand-in data: synthetic portals with the fields the scene page already
// reads (name, glyph, state word, tone) and one glance view each, in the four shapes a portal may
// declare (a line, a still, a graph, a due item). Dev only; nothing here is anyone's data.
export type Tone = 'good' | 'warn' | 'bad' | 'info' | 'neutral'

export type Glance =
  | { kind: 'line'; text: string }
  | { kind: 'still'; caption: string }
  | { kind: 'graph'; label: string; value: string; delta: string; points: number[] }
  | { kind: 'due'; item: string; when: string }

export interface DoorPortal {
  id: string
  name: string
  glyph: string
  /** The state word: empty while the portal is ready. */
  word: string
  tone: Tone
  glance: Glance
}

const portal = (
  name: string,
  glyph: string,
  glance: Glance,
  word = '',
  tone: Tone = 'good',
): DoorPortal => ({
  id: `example-portal-${name.toLowerCase().replaceAll(' ', '-')}`,
  name,
  glyph,
  word,
  tone,
  glance,
})

const line = (text: string): Glance => ({ kind: 'line', text })

/** Twelve portals: the belt's limit. The first nine are the default belt. */
export const PORTALS: DoorPortal[] = [
  portal('Lights', 'lamp', line('3 lamps on, evening scene')),
  portal('Door camera', 'door', { kind: 'still', caption: 'Idle, last still a moment ago' }),
  portal('Meals', 'dish', { kind: 'due', item: 'Example dish', when: 'Dinner, due 6:30' }),
  portal('Weight', 'scale', {
    kind: 'graph',
    label: 'Last 14 days',
    value: '42.0',
    delta: '+0.0 this week',
    points: [42.6, 42.5, 42.7, 42.4, 42.3, 42.4, 42.2, 42.3, 42.1, 42.2, 42.0, 42.1, 42.0, 42.0],
  }),
  portal(
    'Recovery',
    'band',
    line('Connect it in the hub to see it here'),
    'Set up in the hub',
    'warn',
  ),
  portal('Physique', 'frame', { kind: 'due', item: 'Example check-in', when: 'Due in 3 days' }),
  portal('Habits', 'chain', line('Nothing logged yet'), 'No data yet', 'neutral'),
  portal('Gratitude', 'jar', line('1 entry today')),
  portal('Usage', 'hourglass', {
    kind: 'graph',
    label: 'This month',
    value: '64%',
    delta: 'of the example budget',
    points: [4, 9, 13, 18, 22, 29, 33, 38, 41, 47, 52, 55, 60, 64],
  }),
  portal('Spare', 'generic', line('No answer for 5 minutes'), 'Not responding', 'bad'),
  portal('Example Portal', 'bulb', line('All quiet')),
  portal('Timer', 'hourglass', { kind: 'due', item: 'Example timer', when: 'Rings in 12 minutes' }),
]

/** The belt in plain words: how many portals, and how many in each state. */
export function summary(belt: DoorPortal[]): { head: string; parts: string[] } {
  const count = new Map<string, number>()
  for (const p of belt) count.set(p.word, (count.get(p.word) ?? 0) + 1)
  const parts = [...count].map(([word, n]) =>
    word === '' ? `${String(n)} ready` : `${String(n)} ${word.toLowerCase()}`,
  )
  const head = `${String(belt.length)} ${belt.length === 1 ? 'portal' : 'portals'} on the belt`
  return { head, parts }
}

/** The first due item on the belt, for the idle board. */
export function nextDue(belt: DoorPortal[]): { name: string; item: string; when: string } | null {
  for (const p of belt) {
    if (p.word === '' && p.glance.kind === 'due') return { name: p.name, ...p.glance }
  }
  return null
}
