// Red Light's bulbs and rules, direction B "the ring of bulbs": the stand-in data. Every bulb,
// room, goal, time and score here is invented. Dev only; nothing is read from core.

export type Kind = 'colour' | 'white' | 'dim'
export const KIND_WORD: Record<Kind, string> = {
  colour: 'colour bulb',
  white: 'whites only',
  dim: 'brightness only',
}

export interface Bulb {
  id: string
  name: string
  /** A bulb may be in no room. */
  room: string | null
  kind: Kind
  reachable: boolean
}

export const NO_ROOM = 'No room'
export const COUNTS = [8, 22, 40] as const
export type Count = (typeof COUNTS)[number]
export const SCENES = ['empty', 'mixed', 'red', 'picking', 'waiting'] as const
export type Scene = (typeof SCENES)[number]

// The first eight are a small house, the first twenty-two a middling one, all forty a big one.
const MASTER: readonly (readonly [string, string | null, Kind])[] = [
  ['Desk lamp', 'Workshop', 'colour'],
  ['Shelf strip', 'Workshop', 'colour'],
  ['Example Lamp', 'Workshop', 'colour'],
  ['Hall ceiling', 'Hall', 'white'],
  ['Door light', 'Hall', 'colour'],
  ['Bed lamp', 'Loft', 'colour'],
  ['Reading lamp', 'Loft', 'colour'],
  ['Loft spot', 'Loft', 'dim'],
  ['Counter strip', 'Kitchen', 'colour'],
  ['Table pendant', 'Kitchen', 'white'],
  ['Stove light', 'Kitchen', 'dim'],
  ['Window lamp', 'Kitchen', 'colour'],
  ['Monitor glow', 'Study', 'colour'],
  ['Floor lamp', 'Study', 'colour'],
  ['Bookcase strip', 'Study', 'colour'],
  ['Porch lantern', 'Porch', 'colour'],
  ['Step light', 'Porch', 'white'],
  ['Bench light', 'Workshop', 'white'],
  ['Mirror light', 'Hall', 'colour'],
  ['Stair strip', 'Hall', 'colour'],
  ['Corner lamp', 'Loft', 'colour'],
  ['Spare bulb', null, 'colour'],
  ['Cellar strip', 'Cellar', 'colour'],
  ['Cellar ceiling', 'Cellar', 'dim'],
  ['Rack light', 'Cellar', 'colour'],
  ['Garden spike 1', 'Garden', 'colour'],
  ['Garden spike 2', 'Garden', 'colour'],
  ['Garden spike 3', 'Garden', 'colour'],
  ['Fence light', 'Garden', 'white'],
  ['Shed lamp', 'Garden', 'colour'],
  ['Lathe lamp', 'Workshop', 'colour'],
  ['Tool wall strip', 'Workshop', 'colour'],
  ['Coat rack light', 'Hall', 'dim'],
  ['Skylight strip', 'Loft', 'colour'],
  ['Wardrobe light', 'Loft', 'white'],
  ['Fridge strip', 'Kitchen', 'colour'],
  ['Pantry light', 'Kitchen', 'dim'],
  ['Printer shelf', 'Study', 'colour'],
  ['Wall wash', 'Study', 'colour'],
  ['Porch strip', 'Porch', 'colour'],
]

const idOf = (name: string) => name.toLowerCase().replaceAll(' ', '-')

export interface Goal {
  id: string
  name: string
  /** The goal's time, 24-hour "HH:MM": every bulb with this goal shares it. */
  time: string
}

/** The goals a rule can use: two today, drawn for up to six. */
const GOALS: readonly Goal[] = [
  { id: 'g1', name: 'Example Goal', time: '10:00' },
  { id: 'g2', name: 'Second Goal', time: '22:30' },
  { id: 'g3', name: 'Third Goal', time: '06:30' },
  { id: 'g4', name: 'Fourth Goal', time: '18:00' },
  { id: 'g5', name: 'Fifth Goal', time: '13:15' },
  { id: 'g6', name: 'Sixth Goal', time: '20:45' },
]

/** A bulb's rule: its goal, and whether the rule is switched on. */
export interface Rule {
  goal: string
  on: boolean
}

export interface Draft {
  line: string
  failed: boolean
}

export interface House {
  /** The stand-in clock, "HH:MM". */
  now: string
  bulbs: readonly Bulb[]
  goals: readonly Goal[]
  rules: Readonly<Record<string, Rule>>
  /** Bulbs a lock holds red now, with the minutes so far. */
  red: Readonly<Record<string, number>>
  drafts: Readonly<Record<string, Draft>>
  /** Rules made before a rule per bulb: a whole room turns red. */
  roomRules: readonly { room: string; goal: string }[]
  picked: string | null
  /** False while there is nothing to count yet. */
  scored: boolean
}

const RULED: readonly (readonly [string, string, boolean])[] = [
  ['desk-lamp', 'g1', true],
  ['shelf-strip', 'g1', true],
  ['bed-lamp', 'g2', true],
  ['floor-lamp', 'g2', false],
  ['porch-lantern', 'g1', true],
  ['garden-spike-1', 'g3', true],
  ['garden-spike-2', 'g3', true],
  ['cellar-strip', 'g4', true],
]

/** The house a count and a scene draw. */
export function house(count: Count, scene: Scene): House {
  const ruled = scene === 'empty' ? [] : RULED
  const bulbs = MASTER.slice(0, count).map(([name, room, kind]): Bulb => ({
    id: idOf(name),
    name,
    room,
    kind,
    reachable: !(scene !== 'empty' && name === 'Porch lantern'),
  }))
  const here = new Set(bulbs.map((b) => b.id))
  const free = 'example-lamp'
  return {
    now: scene === 'red' ? '10:14' : '08:40',
    bulbs,
    goals: GOALS.slice(0, count > 22 ? 6 : 2),
    rules: Object.fromEntries(
      ruled.filter(([id]) => here.has(id)).map(([id, goal, on]) => [id, { goal, on }]),
    ),
    red: scene === 'red' ? { 'desk-lamp': 14, 'shelf-strip': 14 } : {},
    drafts: scene === 'waiting' ? { [free]: { line: 'Second Goal by 22:30', failed: false } } : {},
    roomRules: scene === 'empty' || count === 8 ? [] : [{ room: 'Hall', goal: 'g2' }],
    picked: scene === 'picking' || scene === 'waiting' ? free : null,
    scored: scene !== 'empty',
  }
}

export type LampState =
  'cant' | 'free' | 'waiting' | 'failed' | 'armed' | 'red' | 'off' | 'unreachable'

export const STATE_WORD: Record<LampState, string> = {
  cant: "Can't show red",
  free: 'Free',
  waiting: 'Waiting for your OK',
  failed: 'Free',
  armed: 'Armed',
  red: 'Red now',
  off: 'Switched off',
  unreachable: 'Unreachable',
}

/** One bulb as every place draws it. */
export interface View {
  bulb: Bulb
  room: string
  state: LampState
  goal: Goal | null
  /** "today 10:00" or "tomorrow 10:00", for a ruled bulb. */
  next: string | null
  minutes: number | null
  draft: Draft | null
}

export const nextOf = (now: string, time: string) => `${time > now ? 'today' : 'tomorrow'} ${time}`

export const duration = (minutes: number) =>
  minutes < 60
    ? `${String(minutes)} min`
    : `${String(Math.floor(minutes / 60))} h ${String(minutes % 60)} min`

export const ruleLine = (goal: Goal) => `${goal.name} by ${goal.time}`

export function viewOf(h: House, bulb: Bulb): View {
  const rule = h.rules[bulb.id]
  const goal = rule === undefined ? null : (h.goals.find((g) => g.id === rule.goal) ?? null)
  const draft = h.drafts[bulb.id] ?? null
  const minutes = h.red[bulb.id] ?? null
  const state: LampState =
    bulb.kind !== 'colour'
      ? 'cant'
      : rule === undefined || goal === null
        ? draft === null
          ? 'free'
          : draft.failed
            ? 'failed'
            : 'waiting'
        : minutes !== null
          ? 'red'
          : !bulb.reachable
            ? 'unreachable'
            : rule.on
              ? 'armed'
              : 'off'
  return {
    bulb,
    room: bulb.room ?? NO_ROOM,
    state,
    goal,
    next: goal === null ? null : nextOf(h.now, goal.time),
    minutes,
    draft,
  }
}

export const RULED_STATES: readonly LampState[] = ['armed', 'red', 'off', 'unreachable']
export const isRuled = (v: View) => RULED_STATES.includes(v.state)
export const isOpen = (v: View) => v.state === 'free' || v.state === 'failed'

/** The state in words, as a list row and a card say it. */
export const stateWords = (v: View) =>
  v.state === 'red' && v.minutes !== null
    ? `${STATE_WORD.red} · ${duration(v.minutes)}`
    : STATE_WORD[v.state]

/** A red lamp's tag stays short: "red 14m", then "red 2h". */
const redTag = (minutes: number) =>
  minutes < 100 ? `red ${String(minutes)}m` : `red ${String(Math.round(minutes / 60))}h`

/** The small tag a lamp carries on the ring: its time, or its state in a word. */
export function tagOf(v: View): string | null {
  switch (v.state) {
    case 'armed':
      return v.goal?.time ?? null
    case 'red':
      return redTag(v.minutes ?? 0)
    case 'off':
      return 'off'
    case 'unreachable':
      // Reachable or not is the bulb's, drawn on the lamp: the tag keeps the rule's time.
      return v.goal?.time ?? null
    case 'waiting':
      return 'waiting'
    case 'cant':
    case 'free':
    case 'failed':
      return null
  }
}

/** A bulb read aloud: name, room, rule and state. */
export function spoken(v: View): string {
  const parts = [v.bulb.name, v.room]
  if (v.goal !== null) parts.push(ruleLine(v.goal), stateWords(v), `next ${v.next ?? ''}`)
  else if (v.state === 'cant') parts.push(`${KIND_WORD[v.bulb.kind]}, can't show red`)
  else parts.push(STATE_WORD[v.state])
  return parts.join(', ')
}

export interface Room {
  room: string
  views: View[]
}

/** The bulbs by room, rooms in the order the bridge first names them, bulbs with no room last. */
export function byRoom(views: readonly View[]): Room[] {
  const rooms = new Map<string, View[]>()
  for (const v of views) {
    if (v.bulb.room === null) continue
    rooms.set(v.room, [...(rooms.get(v.room) ?? []), v])
  }
  const loose = views.filter((v) => v.bulb.room === null)
  const out = [...rooms].map(([room, list]) => ({ room, views: list }))
  return loose.length === 0 ? out : [...out, { room: NO_ROOM, views: loose }]
}

/** The ruled bulbs under their goal, goals by their next deadline. */
export function byGoal(
  h: House,
  views: readonly View[],
): { goal: Goal; next: string; views: View[] }[] {
  return h.goals
    .map((goal) => ({
      goal,
      next: nextOf(h.now, goal.time),
      views: views.filter((v) => v.goal?.id === goal.id),
    }))
    .filter((g) => g.views.length > 0)
    .sort((a, b) => (a.next < b.next ? -1 : a.next > b.next ? 1 : 0))
}

/** What a typed line drafts: a goal it names and a clock time, or nothing. */
export function drafted(h: House, line: string): { goal: Goal; time: string } | null {
  const goal = h.goals.find((g) => line.toLowerCase().includes(g.name.toLowerCase()))
  const time = /\b(\d{1,2})[:.](\d{2})\b/.exec(line)
  if (goal === undefined || time === null) return null
  return { goal, time: `${(time[1] ?? '').padStart(2, '0')}:${time[2] ?? ''}` }
}

export const listed = (names: readonly string[]) =>
  names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`

/** The score's stand-in: this week against the record, the all-time counts, the week's lights. */
export const SCORE = {
  dodged: 4,
  record: 6,
  redMinutes: 37,
  lastWeekRedMinutes: 52,
  fixedAllTime: 21,
  dodgedAllTime: 63,
  fastestFix: '3 min',
  longRed: 1,
  week: ['warm', 'warm', 'red', 'warm', 'grey', 'grey', 'grey'] as const,
}
export const DAY_LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'] as const
