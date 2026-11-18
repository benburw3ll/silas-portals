// The invented house behind the Red Light bulbs prototype, direction A, "the switchboard"
// (prototype.html?bulbs=shelf): forty synthetic bulbs in nine rooms, up to six goals, and the
// pure rules of the ledger (who is free, who is tied to which goal, what comes first). Dev only;
// nothing here is read from core or from anyone's home.

export type Kind = 'colour' | 'white' | 'dim'
export type RuleState = 'armed' | 'red' | 'off' | 'unreachable'
export type Count = 8 | 22 | 40
export type State = 'empty' | 'mixed' | 'red' | 'picking' | 'waiting'
export type Place = 'ring' | 'page' | 'widget'

export interface Bulb {
  id: string
  name: string
  /** A bulb may be in no room. */
  room: string | null
  kind: Kind
}

export interface Goal {
  id: string
  name: string
  /** The goal's time, "HH:MM"; null until its first rule gives it one. */
  time: string | null
}

export interface OldRule {
  id: string
  goal: string
  time: string
  room: string
}

export interface Model {
  bulbs: readonly Bulb[]
  goals: readonly Goal[]
  /** At most one rule per bulb: the bulb's id to its goal and state. */
  rules: Readonly<Record<string, { goal: string; state: RuleState }>>
  /** Drafts waiting for the owner's OK, by bulb id: the drafted line. */
  waiting: Readonly<Record<string, string>>
  oldRules: readonly OldRule[]
  picked: string | null
  /** The clock, minutes after midnight. */
  now: number
  /** Minutes the red bulbs have been red. */
  redFor: number
  /** False while there is nothing to count yet. */
  scored: boolean
}

const B = (name: string, room: string | null, kind: Kind = 'colour'): Bulb => ({
  id: name.toLowerCase().replaceAll(' ', '-'),
  name,
  room,
  kind,
})

/** The first 8 hold 6 colour bulbs, the first 22 hold 17, all 40 hold 30. */
export const BULBS: readonly Bulb[] = [
  B('Example Lamp', 'Workshop'),
  B('Desk lamp', 'Workshop'),
  B('Bench light', 'Workshop', 'white'),
  B('Shelf strip', 'Hall'),
  B('Hall lamp', 'Hall'),
  B('Reading light', 'Loft'),
  B('Loft strip', 'Loft'),
  B('Stair light', 'Loft', 'dim'),
  B('Porch lantern', 'Porch'),
  B('Door light', 'Porch', 'white'),
  B('Step light', 'Porch'),
  B('Pantry spot', 'Pantry'),
  B('Counter strip', 'Pantry'),
  B('Study lamp', 'Study'),
  B('Globe lamp', 'Study'),
  B('Wall wash', 'Study'),
  B('Ceiling light', 'Study', 'dim'),
  B('Floor lamp', 'Hall'),
  B('Work light', 'Workshop'),
  B('Spare bulb', null),
  B('Plug lamp', null, 'white'),
  B('Corner lamp', 'Loft'),
  B('Cellar strip', 'Cellar'),
  B('Cellar spot', 'Cellar', 'white'),
  B('Rack light', 'Cellar'),
  B('Landing lamp', 'Landing'),
  B('Landing spot', 'Landing', 'dim'),
  B('Window strip', 'Landing'),
  B('Den lamp', 'Den'),
  B('Den strip', 'Den'),
  B('Screen glow', 'Den'),
  B('Side lamp', 'Den', 'white'),
  B('Tall lamp', 'Hall'),
  B('Coat light', 'Hall', 'dim'),
  B('Tool wall strip', 'Workshop'),
  B('Vice light', 'Workshop'),
  B('Attic bulb', 'Loft', 'white'),
  B('Bookcase strip', 'Study'),
  B('Pantry door light', 'Pantry'),
  B('Test bulb', null),
]

const GOALS: readonly Goal[] = [
  { id: 'example', name: 'Example Goal', time: '10:00' },
  { id: 'second', name: 'Second Goal', time: '21:30' },
  { id: 'third', name: 'Third Goal', time: '07:15' },
  { id: 'fourth', name: 'Fourth Goal', time: '13:00' },
  { id: 'fifth', name: 'Fifth Goal', time: null },
  { id: 'sixth', name: 'Sixth Goal', time: null },
]

/** The mixed house's rules: about a quarter of the colour bulbs, one off, one unreachable. */
const RULED: readonly (readonly [bulb: string, goal: string, state: RuleState])[] = [
  ['desk-lamp', 'example', 'armed'],
  ['shelf-strip', 'example', 'armed'],
  ['counter-strip', 'example', 'unreachable'],
  ['reading-light', 'second', 'armed'],
  ['wall-wash', 'second', 'off'],
  ['rack-light', 'third', 'armed'],
  ['den-strip', 'third', 'armed'],
  ['bookcase-strip', 'fourth', 'armed'],
]

/** The bulb a draft is being written for (picking) or waits on (waiting). */
const SUBJECT = 'hall-lamp'

export function modelFor(count: Count, state: State): Model {
  const bulbs = BULBS.slice(0, count)
  const goals = GOALS.slice(0, count === 40 ? 6 : 2)
  const empty = state === 'empty'
  const rules: Record<string, { goal: string; state: RuleState }> = {}
  if (!empty) {
    for (const [bulb, goal, was] of RULED) {
      if (!bulbs.some((b) => b.id === bulb)) continue
      const red = state === 'red' && goal === 'example' && was === 'armed'
      rules[bulb] = { goal, state: red ? 'red' : was }
    }
  }
  return {
    bulbs,
    goals,
    rules,
    waiting: state === 'waiting' ? { [SUBJECT]: 'Second Goal by 21:30' } : {},
    oldRules: empty ? [] : [{ id: 'old-loft', goal: 'Second Goal', time: '21:30', room: 'Loft' }],
    picked: state === 'picking' ? SUBJECT : null,
    now: state === 'red' ? 10 * 60 + 25 : 9 * 60 + 20,
    redFor: 25,
    scored: !empty,
  }
}

export const minutesOf = (time: string): number => {
  const [h = '0', m = '0'] = time.split(':')
  return Number(h) * 60 + Number(m)
}

/** The next deadline of a time: today while it is still ahead, else tomorrow. */
export const dayOf = (time: string, now: number): 'today' | 'tomorrow' =>
  minutesOf(time) > now ? 'today' : 'tomorrow'

export const duration = (minutes: number): string =>
  minutes < 60
    ? `${String(minutes)} min`
    : `${String(Math.floor(minutes / 60))} h ${String(minutes % 60)} min`

/** Room names sort A to Z; bulbs in no room come last. */
const byRoom = (a: string | null, b: string | null): number =>
  a === b ? 0 : a === null ? 1 : b === null ? -1 : a.localeCompare(b)

export interface RuleRow {
  bulb: Bulb
  state: RuleState
}

export interface RuleGroup {
  goal: Goal
  time: string
  day: 'today' | 'tomorrow'
  red: boolean
  rows: readonly RuleRow[]
}

/**
 * The ledger's top half: the ruled bulbs under their goal, since the time is the goal's. A goal
 * with a red bulb comes first, then goals by their next deadline; rows inside by room, then name.
 */
export function groupsOf(m: Model): RuleGroup[] {
  const groups: RuleGroup[] = []
  for (const goal of m.goals) {
    const rows = m.bulbs
      .filter((b) => m.rules[b.id]?.goal === goal.id)
      .map((bulb) => ({ bulb, state: m.rules[bulb.id]?.state ?? 'armed' }))
      .sort((a, b) => byRoom(a.bulb.room, b.bulb.room) || a.bulb.name.localeCompare(b.bulb.name))
    if (rows.length === 0 || goal.time === null) continue
    groups.push({
      goal,
      time: goal.time,
      day: dayOf(goal.time, m.now),
      red: rows.some((r) => r.state === 'red'),
      rows,
    })
  }
  const until = (g: RuleGroup) => (minutesOf(g.time) - m.now + 1440) % 1440
  return groups.sort((a, b) => Number(b.red) - Number(a.red) || until(a) - until(b))
}

export interface RoomGroup {
  room: string | null
  bulbs: readonly Bulb[]
}

const matches = (b: Bulb, filter: string): boolean => {
  const q = filter.trim().toLowerCase()
  return q === '' || b.name.toLowerCase().includes(q) || (b.room ?? '').toLowerCase().includes(q)
}

const inRooms = (bulbs: readonly Bulb[]): RoomGroup[] => {
  const rooms = [...new Set(bulbs.map((b) => b.room))].sort(byRoom)
  return rooms.map((room) => ({ room, bulbs: bulbs.filter((b) => b.room === room) }))
}

/** A colour bulb with no rule and no draft waiting. */
export const isFree = (m: Model, b: Bulb): boolean =>
  b.kind === 'colour' && !(b.id in m.rules) && !(b.id in m.waiting)

/** The ledger's lower half: the free colour bulbs by room, narrowed by the filter. */
export const freeByRoom = (m: Model, filter = ''): RoomGroup[] =>
  inRooms(m.bulbs.filter((b) => isFree(m, b) && matches(b, filter)))

/** The bulbs that can take no rule, with what each can show. */
export const cantShowRed = (m: Model): Bulb[] =>
  m.bulbs
    .filter((b) => b.kind !== 'colour')
    .sort((a, b) => byRoom(a.room, b.room) || a.name.localeCompare(b.name))

export const SHOWS: Record<Kind, string> = {
  colour: 'colour',
  white: 'whites only',
  dim: 'brightness only',
}

/** A filter shows only once the list is long enough to need one. */
export const needsFilter = (m: Model): boolean => m.bulbs.length > 16

/**
 * What the stand-in draft reads in a typed line: a known goal and a time. The time is the goal's
 * once it has one, so a second bulb joins it; null when the line names no goal or no time at all.
 */
export function draftOf(m: Model, text: string): { goal: Goal; time: string } | null {
  const line = text.toLowerCase()
  const goal = m.goals.find((g) => line.includes(g.name.toLowerCase()))
  if (goal === undefined) return null
  const typed = /\b(\d{1,2}):(\d{2})\b/.exec(text)
  const time =
    goal.time ?? (typed === null ? null : `${(typed[1] ?? '').padStart(2, '0')}:${typed[2] ?? ''}`)
  return time === null ? null : { goal, time }
}

/** The stand-in score, as the portal's score panels show it. */
export const SCORE = {
  dodged: 3,
  record: 'record 5, week of 2 Nov',
  redMinutes: 42,
  lastWeekRedMinutes: 65,
  fixedAllTime: 12,
  dodgedAllTime: 31,
  fastest: '4 min',
  longRed: 0,
  fixed: 2,
  gaveUp: 0,
  cleanWeeks: 3,
  week: ['warm', 'warm', 'red', 'warm', 'grey', 'grey', 'grey'],
} as const
