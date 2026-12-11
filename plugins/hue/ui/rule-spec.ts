// The rule builder's parts and the automation spec they make (#1262, ADR-0068 decisions 3 to 6):
// When (a time, the sun, this room switched, a Hue sensor, another portal's event), Only if
// (dark, between two times, some days, someone home or nobody, this light on or off) and Do (a
// routine or a signal). A pure module: the builder renders the parts, core's
// automations.checkOwn says what the spec would be, and only the owner's Save keeps one. A
// starting point is parts filled in, never a rule. No AI.
import { AutomationSpec } from '@silas/sdk'

/** What a rule reaches: a room or zone, or a light, by bridge id; room "0" is every light. */
export interface RuleTarget {
  kind: 'room' | 'light'
  id: string
}

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
export type Day = (typeof DAYS)[number]
export const WEEKDAYS: readonly Day[] = ['mon', 'tue', 'wed', 'thu', 'fri']

export type Colour = { hue: number; sat: number } | { ct: number }

/** The colours the builder offers, by name: the hues, then the whites. */
export const SWATCHES: readonly (readonly [string, Colour])[] = [
  ['Red', { hue: 0, sat: 254 }],
  ['Orange', { hue: 5461, sat: 254 }],
  ['Yellow', { hue: 10923, sat: 254 }],
  ['Green', { hue: 21845, sat: 254 }],
  ['Cyan', { hue: 32768, sat: 254 }],
  ['Blue', { hue: 43690, sat: 254 }],
  ['Purple', { hue: 49151, sat: 254 }],
  ['Pink', { hue: 56000, sat: 254 }],
  ['Warm white', { ct: 454 }],
  ['White', { ct: 333 }],
  ['Cool white', { ct: 233 }],
]

const same = (a: Colour, b: Colour) =>
  'ct' in a ? 'ct' in b && a.ct === b.ct : 'hue' in b && a.hue === b.hue && a.sat === b.sat

/** A colour's name from the swatches, or "a colour". */
export const colourWords = (c: Colour): string =>
  SWATCHES.find(([, s]) => same(s, c))?.[0] ?? 'a colour'

export type When =
  | { kind: 'time'; at: string; days: Day[] }
  | { kind: 'sun'; sun: 'sunrise' | 'sunset'; offset: number }
  | { kind: 'switched'; on: boolean }
  | { kind: 'motion'; sensor: string }
  | { kind: 'button'; sensor: string }
  | { kind: 'event'; topic: string }

export interface OnlyIf {
  dark: boolean
  between: [string, string] | null
  /** Some days only; null or all seven is every day. */
  days: Day[] | null
  /** Presence: true someone home, false nobody, null either. */
  home: boolean | null
  /** This light or room: true on, false off, null either. */
  state: boolean | null
}

/** What ends a routine or a signal: nothing, so many minutes, or another portal's event. */
export type Then =
  { kind: 'none' } | { kind: 'minutes'; minutes: number } | { kind: 'event'; topic: string }

export type Act =
  | {
      kind: 'routine'
      on: boolean
      /** Percent, 1 to 100. */
      bri: number
      colour: Colour | null
      /** A room's theme or animation instead of a colour. */
      theme: string | null
      effect: string | null
      /** Then off. */
      then: Then
    }
  | { kind: 'signal'; colour: Colour; show: 'steady' | 'pulse' | 'flash'; until: Then }
  /** A room's own timer (#1240): saved with hue.setRoomTimer, never as a rule. */
  | { kind: 'timer'; minutes: number }

export interface Parts {
  when: When
  only: OnlyIf
  act: Act
}

export const NO_CONDITIONS: OnlyIf = {
  dark: false,
  between: null,
  days: null,
  home: null,
  state: null,
}

/** The longest a wait holds a run: core's MAX_WAIT_MINUTES. */
const LONGEST_WAIT = 720

/** A percent as the bridge's 1–254 level. */
export const levelOf = (pct: number) => Math.max(1, Math.min(254, Math.round((pct / 100) * 254)))
const pctOf = (bri: number) => Math.max(1, Math.round((bri / 254) * 100))

type Json = Record<string, unknown>

const colourInput = (c: Colour | null): Json =>
  c === null ? {} : 'ct' in c ? { ct: c.ct } : { hue: c.hue, sat: c.sat }

const fullWeek = (days: readonly Day[] | null): boolean =>
  days === null || days.length === 0 || days.length === 7

function triggerOf(w: When, t: RuleTarget): { trigger: Json; conditions: Json[] } {
  switch (w.kind) {
    case 'time':
      return {
        trigger: { at: w.at, ...(fullWeek(w.days) ? {} : { days: w.days }) },
        conditions: [],
      }
    case 'sun':
      return {
        trigger: { sun: w.sun, ...(w.offset === 0 ? {} : { offsetMinutes: w.offset }) },
        conditions: [],
      }
    case 'switched':
      return {
        trigger: { event: 'hue.roomSwitched' },
        conditions: [
          { payload: 'roomId', op: 'eq', value: t.id },
          { payload: 'on', op: 'eq', value: w.on },
        ],
      }
    case 'motion':
      return {
        trigger: { event: 'hue.motion' },
        conditions: [{ payload: 'sensorId', op: 'eq', value: w.sensor }],
      }
    case 'button':
      return {
        trigger: { event: 'hue.buttonPressed' },
        conditions: [{ payload: 'sensorId', op: 'eq', value: w.sensor }],
      }
    case 'event':
      return { trigger: { event: w.topic }, conditions: [] }
  }
}

/** Presence knows whether the owner is home. */
const KNOWN: Json = { check: 'presence.now', path: 'known', op: 'eq', value: true }

function conditionsOf(o: OnlyIf, t: RuleTarget): Json[] {
  const out: Json[] = []
  if (o.dark) out.push({ sun: 'down' })
  if (o.between !== null) out.push({ between: o.between })
  if (!fullWeek(o.days) && o.days !== null) out.push({ days: o.days })
  if (o.home !== null) out.push({ check: 'presence.now', path: 'home', op: 'eq', value: o.home })
  // presence.now says home false while it knows nothing (no device named yet, or just deleted),
  // so nobody home holds only once it knows.
  if (o.home === false) out.push({ ...KNOWN })
  if (o.state !== null) {
    out.push({
      check: 'hue.isOn',
      input: { kind: t.kind, id: t.id },
      path: 'on',
      op: 'eq',
      value: o.state,
    })
  }
  return out
}

/** A wait for `then`: so many minutes, or until the event (at most 12 hours), then go on. */
const waitOf = (then: Then): Json | null =>
  then.kind === 'minutes'
    ? { wait: { minutes: then.minutes } }
    : then.kind === 'event'
      ? { wait: { minutes: LONGEST_WAIT, until: { event: then.topic }, onEvent: 'continue' } }
      : null

function actionsOf(a: Exclude<Act, { kind: 'timer' }>, t: RuleTarget, key: string): Json[] {
  const target = { kind: t.kind, id: t.id }
  if (a.kind === 'signal') {
    const minutes = a.until.kind === 'minutes' ? { minutes: a.until.minutes } : {}
    const show = {
      call: 'hue.signal',
      input: { target, colour: a.colour, show: a.show, key, ...minutes },
    }
    if (a.until.kind !== 'event') return [show]
    return [show, waitOf(a.until) ?? {}, { call: 'hue.clearSignal', input: { key } }]
  }
  const off = { call: 'hue.apply', input: { ...target, on: false } }
  if (!a.on) return [off]
  const room = t.kind === 'room'
  const start =
    room && a.effect !== null
      ? { call: 'hue.startEffect', input: { room: t.id, effect: a.effect } }
      : room && a.theme !== null
        ? { call: 'hue.applyTheme', input: { room: t.id, theme: a.theme } }
        : {
            call: 'hue.apply',
            input: { ...target, on: true, bri: levelOf(a.bri), ...colourInput(a.colour) },
          }
  const wait = waitOf(a.then)
  if (wait === null) return [start]
  const stop =
    room && a.effect !== null
      ? [{ call: 'hue.stopEffect', input: { room: t.id, restore: false } }]
      : []
  return [start, wait, ...stop, off]
}

/** The spec the parts make for `target`, or null for a room's timer, which is no rule. */
export function specOf(p: Parts, t: RuleTarget, key: string): Json | null {
  if (p.act.kind === 'timer') return null
  const { trigger, conditions } = triggerOf(p.when, t)
  return {
    trigger,
    conditions: [...conditions, ...conditionsOf(p.only, t)],
    actions: actionsOf(p.act, t, key),
  }
}

const rec = (v: unknown): Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : {}
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const isDay = (d: unknown): d is Day =>
  typeof d === 'string' && (DAYS as readonly string[]).includes(d)
const daysIn = (v: unknown): Day[] => (Array.isArray(v) ? v.filter(isDay) : [])

/** The signal key a spec already uses, so a changed rule keeps its signal. */
export function keyOf(spec: Json): string | null {
  const actions = Array.isArray(spec.actions) ? (spec.actions as unknown[]) : []
  for (const a of actions) {
    const { call, input } = rec(a)
    if (call === 'hue.signal') return str(rec(input).key)
  }
  return null
}

function colourIn(i: Json): Colour | null {
  if (typeof i.ct === 'number') return { ct: i.ct }
  if (typeof i.hue === 'number' && typeof i.sat === 'number') return { hue: i.hue, sat: i.sat }
  return null
}

function thenIn(wait: unknown): Then | null {
  if (wait === undefined) return { kind: 'none' }
  const w = rec(rec(wait).wait)
  const until = str(rec(w.until).event)
  if (until !== null) return { kind: 'event', topic: until }
  return typeof w.minutes === 'number' ? { kind: 'minutes', minutes: w.minutes } : null
}

/** A value with its objects' keys in order, so two specs compare as JSON. */
const sorted = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(sorted)
    : typeof v === 'object' && v !== null
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, sorted((v as Json)[k])]),
        )
      : v

/** A spec as core keeps it (its defaults filled in), as JSON; null for one core would refuse. */
function asKept(spec: unknown): string | null {
  const parsed = AutomationSpec.safeParse(spec)
  return parsed.success ? JSON.stringify(sorted(parsed.data)) : null
}

/**
 * A rule as the builder would write it: a brightness goes through its percent, all seven days
 * are no days, an offset of 0 is none, and a nobody home saved before the known check gets it,
 * so Save adds it.
 */
function asBuilt(spec: Json): Json {
  const actions = (Array.isArray(spec.actions) ? (spec.actions as unknown[]) : []).map((a) => {
    const { call, input } = rec(a)
    const i = rec(input)
    return call === 'hue.apply' && typeof i.bri === 'number'
      ? { ...rec(a), input: { ...i, bri: levelOf(pctOf(i.bri)) } }
      : a
  })
  const conditions = Array.isArray(spec.conditions) ? (spec.conditions as unknown[]) : []
  const presence = (c: unknown, path: string) => {
    const r = rec(c)
    return r.check === 'presence.now' && r.path === path
  }
  const known = conditions.some((c) => presence(c, 'known'))
  // All seven days is every day, and an offset of 0 is none: the builder writes neither.
  const everyDay = (v: unknown) => new Set(daysIn(v)).size === DAYS.length
  const { days, offsetMinutes, ...rest } = rec(spec.trigger)
  const trigger = {
    ...rest,
    ...(everyDay(days) ? {} : days === undefined ? {} : { days }),
    ...(offsetMinutes === 0 || offsetMinutes === undefined ? {} : { offsetMinutes }),
  }
  return {
    ...spec,
    trigger,
    conditions: conditions.flatMap((c) =>
      everyDay(rec(c).days)
        ? []
        : !known && presence(c, 'home') && rec(c).value === false
          ? [c, { ...KNOWN }]
          : [c],
    ),
    actions,
  }
}

/**
 * The parts a spec was made from, for Change; null for one the builder can't show (made by
 * asking Silas, say), which the panel then starts afresh and saves over. Parts that would save
 * as a different rule are null too: another target (a light's rule opened under every light),
 * a step they leave out, a param, or limits of its own, since Save writes only what they hold.
 */
export function partsOf(spec: Json, t: RuleTarget): Parts | null {
  const parts = readParts(spec, t)
  if (parts === null) return null
  const again = specOf(parts, t, keyOf(spec) ?? '')
  const kept = asKept(asBuilt(spec))
  return kept !== null && asKept(again) === kept ? parts : null
}

/** What partsOf reads, before it checks the parts make the same rule again. */
function readParts(spec: Json, t: RuleTarget): Parts | null {
  const trigger = rec(spec.trigger)
  const conditions = (Array.isArray(spec.conditions) ? spec.conditions : []).map(rec)
  const actions = (Array.isArray(spec.actions) ? spec.actions : []).map(rec)
  const payload = (path: string) => conditions.find((c) => c.payload === path)?.value
  let when: When | null = null
  let used = 0
  if (typeof trigger.at === 'string') {
    when = { kind: 'time', at: trigger.at, days: daysIn(trigger.days) }
  } else if (trigger.sun === 'sunrise' || trigger.sun === 'sunset') {
    const offset = typeof trigger.offsetMinutes === 'number' ? trigger.offsetMinutes : 0
    when = { kind: 'sun', sun: trigger.sun, offset }
  } else if (trigger.event === 'hue.roomSwitched' && payload('roomId') === t.id) {
    when = { kind: 'switched', on: payload('on') === true }
    used = 2
  } else if (trigger.event === 'hue.motion' || trigger.event === 'hue.buttonPressed') {
    const sensor = str(payload('sensorId'))
    if (sensor === null) return null
    when = { kind: trigger.event === 'hue.motion' ? 'motion' : 'button', sensor }
    used = 1
  } else if (typeof trigger.event === 'string') {
    when = { kind: 'event', topic: trigger.event }
  }
  if (when === null) return null
  const only: OnlyIf = { ...NO_CONDITIONS }
  for (const c of conditions.slice(used)) {
    if (c.sun === 'down') only.dark = true
    else if (Array.isArray(c.between) && c.between.length === 2) {
      const [a, b] = c.between as unknown[]
      if (typeof a !== 'string' || typeof b !== 'string') return null
      only.between = [a, b]
    } else if (Array.isArray(c.days)) only.days = daysIn(c.days)
    else if (c.check === 'presence.now' && c.path === 'home' && typeof c.value === 'boolean')
      only.home = c.value
    // Read with nobody home, which makes it again.
    else if (c.check === 'presence.now' && c.path === 'known') continue
    else if (c.check === 'hue.isOn' && typeof c.value === 'boolean') only.state = c.value
    else return null
  }
  const [first, wait, ...rest] = actions
  const call = str(first?.call)
  const input = rec(first?.input)
  if (call === 'hue.signal') {
    const colour = rec(input.colour)
    const c = colourIn(colour)
    const show = input.show === 'pulse' || input.show === 'flash' ? input.show : 'steady'
    if (c === null) return null
    const until: Then =
      typeof input.minutes === 'number'
        ? { kind: 'minutes', minutes: input.minutes }
        : (thenIn(wait) ?? { kind: 'none' })
    return { when, only, act: { kind: 'signal', colour: c, show, until } }
  }
  const then = thenIn(wait)
  if (then === null || (then.kind === 'none' && rest.length > 0)) return null
  const routine = { theme: null, effect: null, then, colour: null, bri: 100 }
  if (call === 'hue.apply' && input.on === false && actions.length === 1) {
    return { when, only, act: { kind: 'routine', on: false, ...routine } }
  }
  if (call === 'hue.apply' && input.on === true) {
    const bri = typeof input.bri === 'number' ? pctOf(input.bri) : 100
    return {
      when,
      only,
      act: { kind: 'routine', on: true, ...routine, bri, colour: colourIn(input) },
    }
  }
  if (call === 'hue.applyTheme' && typeof input.theme === 'string') {
    return { when, only, act: { kind: 'routine', on: true, ...routine, theme: input.theme } }
  }
  if (call === 'hue.startEffect' && typeof input.effect === 'string') {
    return { when, only, act: { kind: 'routine', on: true, ...routine, effect: input.effect } }
  }
  return null
}

/** "07:30" as the owner reads it: "7:30". */
const clock = (at: string) => at.replace(/^0(\d)/, '$1')

const DAY_WORDS: Record<Day, string> = {
  mon: 'Mon',
  tue: 'Tue',
  wed: 'Wed',
  thu: 'Thu',
  fri: 'Fri',
  sat: 'Sat',
  sun: 'Sun',
}

const daysWords = (days: readonly Day[]) =>
  days.length === 5 && WEEKDAYS.every((d) => days.includes(d))
    ? 'weekdays'
    : days.length === 2 && days.includes('sat') && days.includes('sun')
      ? 'weekends'
      : days.map((d) => DAY_WORDS[d]).join(' ')

/** "45 min", "1 h", "1 h 30". */
export const span = (m: number): string =>
  m < 60
    ? `${String(m)} min`
    : `${String(Math.floor(m / 60))} h${m % 60 === 0 ? '' : ` ${String(m % 60)}`}`

/** What an event's label says, from the list; the topic when it isn't there. */
export type EventWords = (topic: string) => string

function whenWords(w: When, words: EventWords): string {
  switch (w.kind) {
    case 'time':
      return fullWeek(w.days) ? clock(w.at) : `${clock(w.at)} ${daysWords(w.days)}`
    case 'sun': {
      const sun = w.sun === 'sunset' ? 'Sunset' : 'Sunrise'
      if (w.offset === 0) return sun
      return `${sun} ${w.offset < 0 ? '−' : '+'}${span(Math.abs(w.offset))}`
    }
    case 'switched':
      return w.on ? 'Turned on' : 'Turned off'
    case 'motion':
      return 'Motion'
    case 'button':
      return 'Button'
    case 'event':
      return `When ${words(w.topic)}`
  }
}

function thenWords(then: Then, words: EventWords, verb: string): string {
  if (then.kind === 'minutes') return ` ${verb} ${span(then.minutes)}`
  if (then.kind === 'event') return ` until ${words(then.topic)}`
  return ''
}

/**
 * The rule as a chip says it: "Sunset → on 60% warm white", "When a block ends → blue until
 * cleared". At most 100 characters, as core keeps a title.
 */
export function titleOf(
  p: Parts,
  words: EventWords,
  look: (kind: 'theme' | 'effect', id: string) => string,
): string {
  const when = whenWords(p.when, words)
  const a = p.act
  let act: string
  if (a.kind === 'timer') act = `off after ${span(a.minutes)}`
  else if (a.kind === 'signal') {
    const lasts = a.until.kind === 'none' ? ' until cleared' : thenWords(a.until, words, 'for')
    act = `${colourWords(a.colour).toLowerCase()}${a.show === 'steady' ? '' : ` ${a.show}`}${lasts}`
  } else if (!a.on) act = 'off'
  else {
    const shown =
      a.effect !== null
        ? look('effect', a.effect)
        : a.theme !== null
          ? look('theme', a.theme)
          : `${String(a.bri)}%${a.colour === null ? '' : ` ${colourWords(a.colour).toLowerCase()}`}`
    act = `on ${shown}${thenWords(a.then, words, 'for')}`
  }
  return `${when} → ${act}`.slice(0, 100)
}

/** The starting points, each parts filled in: nothing is saved until the owner presses Save. */
export interface Start {
  id: string
  label: string
  parts: Parts
}

const routine = (over: Partial<Extract<Act, { kind: 'routine' }>>): Act => ({
  kind: 'routine',
  on: true,
  bri: 100,
  colour: null,
  theme: null,
  effect: null,
  then: { kind: 'none' },
  ...over,
})

/**
 * The starting points for a target: those that need a To-do timer only while To-do is on, a
 * motion sensor only when there is one, a wake-up fade and a timer on rooms only.
 */
export function startsFor(opts: {
  target: RuleTarget
  isRoom: boolean
  topics: ReadonlySet<string>
  motionSensor: string | null
}): Start[] {
  const out: Start[] = [
    {
      id: 'sunset',
      label: 'On at sunset',
      parts: {
        when: { kind: 'sun', sun: 'sunset', offset: 0 },
        only: NO_CONDITIONS,
        act: routine({ bri: 60, colour: { ct: 454 } }),
      },
    },
    {
      id: 'bedtime',
      label: 'Off at bedtime',
      parts: {
        when: { kind: 'time', at: '23:00', days: [] },
        only: NO_CONDITIONS,
        act: routine({ on: false }),
      },
    },
  ]
  if (opts.target.kind === 'room') {
    out.push({
      id: 'wake',
      label: 'Wake-up fade',
      parts: {
        when: { kind: 'time', at: '07:00', days: [...WEEKDAYS] },
        only: NO_CONDITIONS,
        act: routine({ effect: 'sunrise' }),
      },
    })
  }
  if (opts.motionSensor !== null) {
    out.push({
      id: 'night',
      label: 'Motion night light',
      parts: {
        when: { kind: 'motion', sensor: opts.motionSensor },
        only: { ...NO_CONDITIONS, dark: true, between: ['23:00', '06:00'] },
        act: routine({ bri: 10, colour: { ct: 454 }, then: { kind: 'minutes', minutes: 5 } }),
      },
    })
  }
  if (opts.topics.has('todo.timerStarted') && opts.topics.has('todo.timerEnded')) {
    out.push({
      id: 'focus',
      label: 'Focus while a timer runs',
      parts: {
        when: { kind: 'event', topic: 'todo.timerStarted' },
        only: NO_CONDITIONS,
        act: routine({ colour: { ct: 233 }, then: { kind: 'event', topic: 'todo.timerEnded' } }),
      },
    })
  }
  if (opts.topics.has('todo.timerEnded')) {
    out.push({
      id: 'laundry',
      label: 'Signal when a timer ends',
      parts: {
        when: { kind: 'event', topic: 'todo.timerEnded' },
        only: NO_CONDITIONS,
        act: {
          kind: 'signal',
          colour: { hue: 43690, sat: 254 },
          show: 'steady',
          until: { kind: 'none' },
        },
      },
    })
  }
  if (opts.isRoom) {
    out.push({
      id: 'timer',
      label: 'Off after a while',
      parts: {
        when: { kind: 'switched', on: true },
        only: NO_CONDITIONS,
        act: { kind: 'timer', minutes: 60 },
      },
    })
  }
  return out
}
