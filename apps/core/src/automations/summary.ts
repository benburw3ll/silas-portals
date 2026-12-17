// What the hub and Telegram say about an automation (#159), with no AI: a one-line summary built
// from its spec, its params' labels, the actions' labels and the events' descriptions, and
// whether it can run here, with the one reason it can't. Core computes both in one place; the
// doors only show them. Neither ever holds a payload's or a param's value. Where a contract has
// no label or description, an id reads as words (#812): no dotted id reaches the owner. An
// automation waiting for the owner's Save reads otherwise (#1351, `partLines`): a line per part
// with every value shown, since those values are what the press saves.
import {
  COOLDOWN_SECONDS,
  MAX_RUNS_PER_HOUR,
  ownerOf,
  specNames,
  type AutomationCondition,
  type AutomationSpec,
  type ConditionOp,
} from '@silas/sdk'
import type { Targets } from './checks.ts'

const OPS: Record<ConditionOp, string> = {
  eq: 'is',
  ne: 'is not',
  lt: 'is below',
  lte: 'is at most',
  gt: 'is above',
  gte: 'is at least',
  in: 'is one of',
}

const lower = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1)

/** One name as words: "buttonPressed" is "button pressed", "edit_plan" is "edit plan". */
const words = (name: string): string =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase()

/**
 * An event's, alert's or nudge's name as words, its portal first (core's own have none):
 * "hue.buttonPressed" is "hue button pressed", "core.nudgeStarted" is "nudge started".
 */
export function nameWords(name: string): string {
  const dot = name.indexOf('.')
  if (dot < 0) return words(name)
  const owner = ownerOf(name)
  const rest = words(name.slice(dot + 1))
  return owner === 'core' ? rest : `${words(owner)} ${rest}`
}

/** A payload's field as words, each step of its path: "lightsOn" is "lights on". */
export const fieldWords = (path: string): string => path.split('.').map(words).join(' ')

/**
 * An action as the owner reads it, mid-sentence: its contract's label, else its name as words,
 * its portal first, so two portals' actions never read the same ("weight.log" is "weight log",
 * "meal.today" is "meal today").
 */
export const actionName = (name: string, label: string | undefined): string =>
  label === undefined ? nameWords(name) : lower(label)

const isParam = (v: unknown): v is { param: unknown } =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && 'param' in v

/**
 * A param's label with its help cut (#1276): a trailing "(…)" and whatever follows a comma, so
 * "Minutes from sunset (negative is before)" is "Minutes from sunset" and "Brightness, 1 dim to
 * 254 full" is "Brightness". With no label, its name as words.
 */
function paramName(name: string, spec: AutomationSpec): string {
  const label = spec.params[name]?.label
  if (label === undefined) return words(name)
  const cut = (label.replace(/\s*\([^()]*\)\s*$/, '').split(', ')[0] ?? '').trim()
  return cut === '' ? label : cut
}

/**
 * A `{ param }` mid-sentence reads as a placeholder, "the set time", never as the label alone
 * (which read as a literal value) and never as its value; anything else is the spec's constant.
 */
function shown(v: unknown, spec: AutomationSpec): string {
  if (isParam(v)) return `the set ${lower(paramName(String(v.param), spec))}`
  if (Array.isArray(v)) return v.map((x) => shown(x, spec)).join(', ')
  return typeof v === 'string' ? v : JSON.stringify(v)
}

/**
 * An event's description as a "When …" clause: its first sentence, with "Sent when" or
 * "Sent once when" read as "When", "Sent once per" as "On each" and "Sent once for each" as
 * "For each", and what follows ", with" or ":" left out (after "per", what follows a comma too).
 * With no such description, the topic as words.
 */
function whenEvent(topic: string, targets: Targets): string {
  const description = targets.event(topic)?.description ?? ''
  const first = (description.split(/\.\s/)[0] ?? '').replace(/\.$/, '')
  const clause = (first.split(/, with |: /)[0] ?? '').trim()
  const m = /^Sent (?:once )?(when|after|by) (.+)$/i.exec(clause)
  if (m?.[1] !== undefined && m[2] !== undefined) {
    const lead =
      m[1].toLowerCase() === 'by'
        ? 'When sent by'
        : m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase()
    return `${lead} ${m[2]}`
  }
  const each = /^Sent (?:once )?(per|for each) ([^,]+)/i.exec(clause)
  if (each?.[1] !== undefined && each[2] !== undefined) {
    return `${each[1].toLowerCase() === 'per' ? 'On each' : 'For each'} ${each[2].trim()}`
  }
  const label = targets.event(topic)?.label?.trim()
  return label === undefined || label === '' ? `When "${nameWords(topic)}" comes` : `When ${label}`
}

/** An event by its contract's label, else its name as words: "the lights change". */
function eventName(topic: string, targets: Targets): string {
  const label = targets.event(topic)?.label?.trim()
  return label === undefined || label === '' ? nameWords(topic) : label
}

/** "on or off" in an action's label, as the label words it. */
const ON_OR_OFF = /\b(?:on or off|off or (back )?on)\b/i

/**
 * An action's label as the call's constant switch picks it (#1492): a boolean `on`, or a `power` of
 * "on" or "off", makes "Turn lights on or off" read "Turn lights off". A switch the owner sets
 * (a `{ param }`) leaves it whole.
 */
function switched(label: string, input: Readonly<Record<string, unknown>>): string {
  const v = input.on ?? input.power
  const on = v === true || v === 'on' ? true : v === false || v === 'off' ? false : null
  if (on === null) return label
  return label.replace(ON_OR_OFF, (_m, back: string | undefined) =>
    on ? `${back ?? ''}on` : 'off',
  )
}

function trigger(spec: AutomationSpec, targets: Targets): string {
  const t = spec.trigger
  if ('event' in t) return whenEvent(t.event, targets)
  if ('schedule' in t) return `On the schedule "${t.schedule}"`
  if ('at' in t)
    return `At ${shown(t.at, spec)}${t.days === undefined ? '' : ` on ${t.days.join(', ')}`}`
  if ('sun' in t) {
    const o = t.offsetMinutes
    if (o === undefined || o === 0) return `At ${t.sun}`
    if (typeof o === 'number') {
      const n = Math.abs(o)
      return `${String(n)} minute${n === 1 ? '' : 's'} ${o < 0 ? 'before' : 'after'} ${t.sun}`
    }
    return `Some minutes from ${t.sun}`
  }
  const alert = targets.alert(t.answer.alert)?.title ?? t.answer.alert
  return `When "${alert}" is answered${t.answer.button === undefined ? '' : ` with "${t.answer.button}"`}`
}

function condition(c: AutomationCondition, spec: AutomationSpec, targets: Targets): string {
  // A check (ADR-0088): its portal's read by its label, the params it asks with, and what it
  // must say. A yes-or-no answer reads as the field alone: "today's weigh-in says not logged".
  if ('check' in c) {
    const name = actionName(c.check, targets.action(c.check)?.contract.label)
    const params = paramLabels(c.input, spec)
    const yesNo = typeof c.value === 'boolean' && (c.op === 'eq' || c.op === 'ne')
    const says = yesNo
      ? `${(c.op === 'eq') === c.value ? '' : 'not '}${fieldWords(c.path)}`
      : `${fieldWords(c.path)} ${OPS[c.op]} ${shown(c.value, spec)}`
    return `${name}${params.length === 0 ? '' : ` (${params.join(', ')})`} says ${says}`
  }
  if ('payload' in c) return `${fieldWords(c.payload)} ${OPS[c.op]} ${shown(c.value, spec)}`
  if ('latest' in c) {
    const latest = `${fieldWords(c.path)} in the latest "${eventName(c.latest, targets)}"`
    return `${latest} ${OPS[c.op]} ${shown(c.value, spec)}`
  }
  if ('between' in c) return `between ${shown(c.between[0], spec)} and ${shown(c.between[1], spec)}`
  if ('days' in c) return `on ${c.days.join(', ')}`
  return `the sun is ${c.sun}`
}

/** The params a call's input names, by label with its help cut, in order and once each. */
function paramLabels(input: unknown, spec: AutomationSpec): string[] {
  const out: string[] = []
  const walk = (v: unknown) => {
    if (typeof v !== 'object' || v === null) return
    if (isParam(v)) {
      const label = paramName(String(v.param), spec)
      if (!out.includes(label)) out.push(label)
      return
    }
    for (const x of Array.isArray(v) ? v : Object.values(v)) walk(x)
  }
  walk(input)
  return out
}

/**
 * The one-line summary, such as "When the doorbell rings, if the sun is down: turn a room on
 * (Room)". Deterministic: the same spec and contracts always give the same words. A label or
 * description a contract doesn't have falls back to the name as words.
 */
export function summarize(spec: AutomationSpec, targets: Targets): string {
  const conditions = spec.conditions.map((c) => condition(c, spec, targets))
  // Each action joins with ", then", but the one after a wait, whose words already say when.
  let actions = ''
  let afterWait = false
  for (let i = 0; i < spec.actions.length; i++) {
    const a = spec.actions[i]
    if (a === undefined) continue
    // A hold is three actions read as one: the words say what is held, until what, how long at
    // most, and what ends it.
    const held = holdAt(spec.actions, i)
    const text =
      held !== null
        ? holdWords(held, spec, targets)
        : 'wait' in a
          ? waitWords(a.wait, spec, targets)
          : actionWords(a, spec, targets)
    actions += actions === '' ? text : afterWait ? `, ${text}` : `, then ${text}`
    afterWait = held === null && 'wait' in a
    if (held !== null) i += 2
  }
  const when = conditions.length === 0 ? '' : `, if ${conditions.join(' and ')}`
  return `${trigger(spec, targets)}${when}: ${actions}`
}

type Action = AutomationSpec['actions'][number]
type Call = Extract<Action, { call: unknown }>
type Wait = Extract<Action, { wait: unknown }>['wait']

interface Hold {
  start: Call
  wait: Wait
  end: Call
}

/**
 * A hold (ADR-0088), at `i`: a call given a `key`, a wait until an event that then goes on, and a
 * call given that same key and nothing else, which undoes the first ("lock the lights with a key,
 * wait until the task is done, end the lock with the key"). Null for anything else. Nothing here
 * can tell that the last call undoes the first, so the words name it too.
 */
function holdAt(actions: readonly Action[], i: number): Hold | null {
  const [start, wait, end] = [actions[i], actions[i + 1], actions[i + 2]]
  if (start === undefined || wait === undefined || end === undefined) return null
  if (!('call' in start) || !('wait' in wait) || !('call' in end)) return null
  if (wait.wait.until === undefined || wait.wait.onEvent === 'stop') return null
  const key = keyOf(start.input)
  if (key === undefined || Object.keys(end.input).length !== 1) return null
  if (JSON.stringify(keyOf(end.input)) !== JSON.stringify(key)) return null
  return { start, wait: wait.wait, end }
}

const keyOf = (input: Readonly<Record<string, unknown>>): unknown => input.key

/**
 * A hold in words: "lock lights in a colour (Room) until a task is marked done, at most 4 hours,
 * then end a lock". The action that ends it is always named: no call rides in the line unseen.
 */
function holdWords(h: Hold, spec: AutomationSpec, targets: Targets): string {
  const until = untilWords(h.wait, spec, targets).replace(/^when /, '')
  const held = `${actionWords(h.start, spec, targets)} until ${until}`
  return `${held}, at most ${duration(h.wait.minutes)}, then ${actionWords(h.end, spec, targets)}`
}

function actionWords(a: Exclude<Action, { wait: unknown }>, spec: AutomationSpec, t: Targets) {
  if ('nudge' in a) {
    const title = t.nudge(a.nudge.name)?.title
    return `start the nudge ${title === undefined ? a.nudge.name : `"${title}"`}`
  }
  if (!('call' in a)) return 'send an alert'
  const label = t.action(a.call)?.contract.label
  const name = actionName(a.call, label === undefined ? undefined : switched(label, a.input))
  const params = paramLabels(a.input, spec)
  return `${name}${params.length === 0 ? '' : ` (${params.join(', ')})`}`
}

/**
 * A wait in words (ADR-0068), after ", then": "after 10 min", "when the timer ends, or after 60
 * min", or, when the event stops the run, "after 60 min (or stop when the timer ends)". A match
 * reads as a condition does, its value a param's label or the spec's own constant.
 */
function waitWords(
  w: Extract<Action, { wait: unknown }>['wait'],
  spec: AutomationSpec,
  targets: Targets,
): string {
  const after = `after ${String(w.minutes)} min`
  if (w.until === undefined) return after
  const event = untilWords(w, spec, targets)
  return w.onEvent === 'stop' ? `${after} (or stop ${event})` : `${event}, or ${after}`
}

/** The event a wait ends on, with what it must match: "when a task is marked done and …". */
function untilWords(
  w: Extract<Action, { wait: unknown }>['wait'],
  spec: AutomationSpec,
  targets: Targets,
): string {
  if (w.until === undefined) return ''
  const matches = (w.until.payload ?? []).map(
    (m) => ` and ${fieldWords(m.path)} ${OPS[m.op]} ${shown(m.value, spec)}`,
  )
  return `${lower(whenEvent(w.until.event, targets))}${matches.join('')}`
}

/** The spec's parts as they would run, every value whole, a line per part (#293). */
export function exactLines(spec: AutomationSpec): string[] {
  return [
    exactTrigger(spec.trigger),
    ...spec.conditions.map(exactCondition),
    ...spec.actions.map(exactAction),
    ...(Object.keys(spec.params).length === 0 ? [] : [exactParams(spec)]),
  ]
}

const json = (v: unknown): string => JSON.stringify(v)
const exactTrigger = (t: AutomationSpec['trigger']): string => `When: ${json(t)}`
const exactCondition = (c: AutomationCondition): string => `If: ${json(c)}`
const exactAction = (a: Action): string =>
  'call' in a ? `Do: ${a.call} ${json(a.input)}` : `Do: ${json(a)}`
const exactParams = (spec: AutomationSpec): string => `Params: ${json(spec.params)}`

/** What a `{ param }` with no value reads as on an automation waiting for Save (#1351). */
export const NOT_SET = 'not set yet'

/** What an automation's words read its params as (#1351). */
export interface PartValues {
  /** Each param's value as it applies now: the owner's that fits, else its default. */
  values: Readonly<Record<string, unknown>>
  /** A choice param's value by its choice's label, by the param's name; one left out is its id. */
  choices?: ReadonlyMap<string, string>
}

/** A count of minutes in hours and minutes: "2 hours", "45 minutes", "1 hour 30 minutes". */
export function duration(minutes: number): string {
  const unit = (n: number, one: string) => `${String(n)} ${one}${n === 1 ? '' : 's'}`
  if (minutes < 60) return unit(minutes, 'minute')
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m === 0 ? unit(h, 'hour') : `${unit(h, 'hour')} ${unit(m, 'minute')}`
}

const DAY_WORDS = (days: readonly string[]): string =>
  days.map((d) => d.charAt(0).toUpperCase() + d.slice(1)).join(', ')

/**
 * The words of one part and the values a door must see for it (#1351): `held` is each text and
 * number of the part as its words write them (a switch as yes or no, a choice by its label), so
 * the part reads whole only when the words hold every one.
 */
interface Part {
  words: string
  held: string[]
  exact: string
}

/**
 * The lines an automation waiting for Save reads as (#1351): one `When:` line, one `Only if:`
 * line when it has conditions, and a `Then:` line per action, every value shown: a `{ param }`
 * as the value that applies (a choice by its label), a switch as yes or no, a wait in hours and
 * minutes. Nothing hidden: a part whose values the words don't hold (a call's nested input, a
 * param no part names) keeps its exact JSON line after the words. Built from the spec and the
 * contracts alone, the same every time; no AI.
 */
export function partLines(spec: AutomationSpec, targets: Targets, known: PartValues): string[] {
  /** The params whose value the words say: one only inside a nested input is not one of them. */
  const rendered = new Set<string>()
  const param = (name: string): { text: string; held: string[] } => {
    rendered.add(name)
    const label = known.choices?.get(name)
    // A choice shown by its label counts as held: the owner reads which one, not its id.
    if (label !== undefined) return { text: label, held: [] }
    const v = known.values[name]
    if (v === undefined || v === null) {
      return { text: `(${lower(paramName(name, spec))}: ${NOT_SET})`, held: [] }
    }
    const text = said(v)
    return { text, held: [text] }
  }
  /**
   * A value as words, and the texts and numbers in it a door must see. A nested object (or a
   * list of them) has no words of its own: it holds its JSON, which no words ever say, so its
   * part keeps its JSON line.
   */
  const value = (v: unknown): { text: string; held: string[] } => {
    if (isParam(v)) return param(String(v.param))
    const nested = (x: unknown) => typeof x === 'object' && x !== null && !isParam(x)
    if (Array.isArray(v) ? v.some(nested) : nested(v)) return { text: '', held: [json(v)] }
    // An empty list is said, so it never drops out of the words.
    if (Array.isArray(v) && v.length === 0) return { text: 'none', held: ['none'] }
    if (Array.isArray(v)) {
      const each = v.map(value)
      return { text: each.map((e) => e.text).join(', '), held: each.flatMap((e) => e.held) }
    }
    const text = said(v)
    return { text, held: [text] }
  }
  const compare = (path: string, op: ConditionOp, v: unknown) => {
    const shownValue = value(v)
    return { words: `${fieldWords(path)} ${OPS[op]} ${shownValue.text}`, held: shownValue.held }
  }

  const trigger = ((): Part => {
    const t = spec.trigger
    const exact = exactTrigger(t)
    if ('event' in t) return { words: eventClause(t.event, targets), held: [], exact }
    if ('schedule' in t) {
      return { words: `on the schedule "${t.schedule}"`, held: [t.schedule], exact }
    }
    if ('at' in t) {
      const at = value(t.at)
      const days = t.days === undefined ? '' : ` on ${DAY_WORDS(t.days)}`
      return { words: `at ${at.text}${days}`, held: [...at.held, ...(t.days ?? [])], exact }
    }
    if ('sun' in t) {
      // A param offset is said below as its minutes, or as not set yet.
      if (isParam(t.offsetMinutes)) rendered.add(t.offsetMinutes.param)
      const o = isParam(t.offsetMinutes)
        ? known.values[t.offsetMinutes.param]
        : (t.offsetMinutes ?? 0)
      if (typeof o !== 'number') {
        return { words: `some minutes from ${t.sun} (${NOT_SET})`, held: [], exact }
      }
      if (o === 0) return { words: `at ${t.sun}`, held: [], exact }
      const by = duration(Math.abs(o))
      return { words: `${by} ${o < 0 ? 'before' : 'after'} ${t.sun}`, held: [by], exact }
    }
    const alert = targets.alert(t.answer.alert)?.title ?? nameWords(t.answer.alert)
    const button = t.answer.button === undefined ? '' : ` with "${t.answer.button}"`
    return {
      words: `"${alert}" is answered${button}`,
      held: t.answer.button === undefined ? [] : [t.answer.button],
      exact,
    }
  })()

  const conditions = spec.conditions.map((c): Part => {
    const exact = exactCondition(c)
    // A check (ADR-0088): what it asks with, each value shown, and what the answer must say.
    if ('check' in c) {
      const name = actionName(c.check, targets.action(c.check)?.contract.label)
      const fields: string[] = []
      const held: string[] = []
      for (const [field, v] of Object.entries(c.input)) {
        const shownValue = value(v)
        held.push(...shownValue.held)
        if (shownValue.text !== '') fields.push(`${fieldWords(field)} ${shownValue.text}`)
      }
      const cmp = compare(c.path, c.op, c.value)
      return {
        words: `${name}${fields.length === 0 ? '' : ` (${fields.join(' · ')})`} says ${cmp.words}`,
        held: [...held, ...cmp.held],
        exact,
      }
    }
    if ('payload' in c) return { ...compare(c.payload, c.op, c.value), exact }
    if ('latest' in c) {
      const cmp = compare(c.path, c.op, c.value)
      const age = c.maxAgeMinutes === undefined ? '' : duration(c.maxAgeMinutes)
      return {
        words: `${cmp.words} in the latest "${eventName(c.latest, targets)}"${age === '' ? '' : `, at most ${age} old`}`,
        held: [...cmp.held, ...(age === '' ? [] : [age])],
        exact,
      }
    }
    if ('between' in c) {
      const [from, to] = c.between.map(value)
      return {
        words: `between ${from?.text ?? ''} and ${to?.text ?? ''}`,
        held: [...(from?.held ?? []), ...(to?.held ?? [])],
        exact,
      }
    }
    if ('days' in c) return { words: `on ${DAY_WORDS(c.days)}`, held: [...c.days], exact }
    return { words: `the sun is ${c.sun}`, held: [c.sun], exact }
  })

  const actions = spec.actions.map((a): Part => {
    const exact = exactAction(a)
    if ('wait' in a) {
      const w = a.wait
      const time = duration(w.minutes)
      if (w.until === undefined) return { words: `wait ${time}`, held: [time], exact }
      const matches = (w.until.payload ?? []).map((m) => compare(m.path, m.op, m.value))
      const event = `${eventClause(w.until.event, targets)}${
        matches.length === 0 ? '' : ` (${matches.map((m) => m.words).join(' · ')})`
      }`
      return {
        words:
          w.onEvent === 'stop'
            ? `wait ${time}, unless ${event} first`
            : `wait until ${event}, or ${time} at most`,
        held: [time, ...matches.flatMap((m) => m.held)],
        exact,
      }
    }
    if ('alert' in a) {
      return { words: `send an alert: "${a.alert.text}"`, held: [a.alert.text], exact }
    }
    if ('nudge' in a) {
      const title = targets.nudge(a.nudge.name)?.title
      const key = a.nudge.key === undefined ? '' : ` (key ${a.nudge.key})`
      return {
        words: `start the nudge "${title ?? nameWords(a.nudge.name)}"${key}`,
        held: a.nudge.key === undefined ? [] : [a.nudge.key],
        exact,
      }
    }
    const name = actionName(a.call, targets.action(a.call)?.contract.label)
    const fields: string[] = []
    const held: string[] = []
    for (const [field, v] of Object.entries(a.input)) {
      const shownValue = value(v)
      held.push(...shownValue.held)
      // A nested value has no words: what it holds isn't said, so the JSON line shows it.
      if (shownValue.text !== '') fields.push(`${fieldWords(field)} ${shownValue.text}`)
    }
    return { words: fields.length === 0 ? name : `${name}: ${fields.join(' · ')}`, held, exact }
  })

  /** A part's words, then its JSON line when the words don't hold its values. */
  const whole = (p: Part, words: string): boolean => {
    const text = words.toLowerCase()
    return p.held.every((v) => text.includes(v.trim().toLowerCase()))
  }
  const lines: string[] = []
  const add = (line: string, parts: readonly Part[]) => {
    lines.push(line)
    for (const p of parts) if (!whole(p, line)) lines.push(p.exact)
  }
  add(`When: ${trigger.words}`, [trigger])
  if (conditions.length > 0) {
    add(`Only if: ${conditions.map((c) => c.words).join(' · ')}`, conditions)
  }
  for (const a of actions) add(`Then: ${a.words}`, [a])
  // Its own limits, when the spec sets them other than the defaults (#158).
  const limits: string[] = []
  const cooldown = spec.cooldownSeconds
  if (cooldown !== COOLDOWN_SECONDS.default) {
    const gap = cooldown % 60 === 0 ? duration(cooldown / 60) : `${String(cooldown)} seconds`
    limits.push(cooldown === 0 ? 'no least time between runs' : `at least ${gap} between runs`)
  }
  if (spec.maxRunsPerHour !== MAX_RUNS_PER_HOUR.default) {
    limits.push(`at most ${String(spec.maxRunsPerHour)} runs an hour`)
  }
  if (limits.length > 0) lines.push(`Limits: ${limits.join(' · ')}`)
  // A param whose value no words said (one no part names, or one only inside a nested input,
  // whose JSON line holds just its name) is shown in the params' JSON, with the values that
  // apply where they aren't its default.
  const unsaid = Object.keys(spec.params).filter(
    (p) => !rendered.has(p) && known.values[p] !== undefined,
  )
  if (unsaid.length > 0) {
    lines.push(exactParams(spec))
    const set = unsaid.filter((p) => known.values[p] !== spec.params[p]?.default)
    if (set.length > 0) {
      lines.push(`Values: ${json(Object.fromEntries(set.map((p) => [p, known.values[p]])))}`)
    }
  }
  return lines
}

/**
 * A plain value as the owner reads it: a switch as yes or no, nothing as "none", an empty text as
 * `""`, so no value ever reads as nothing at all.
 */
const said = (v: unknown): string => {
  if (v === true) return 'yes'
  if (v === false) return 'no'
  if (v === null || v === undefined) return 'none'
  if (v === '') return '""'
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : JSON.stringify(v)
}

/**
 * What happened, as a clause after "When" (#1351): the event's own label, else its description's
 * "When …" clause with the "When" left out, as `whenEvent()` reads it.
 */
export function eventClause(topic: string, targets: Targets): string {
  const label = targets.event(topic)?.label?.trim()
  if (label !== undefined && label !== '') return label
  return lower(whenEvent(topic, targets).replace(/^When /, ''))
}

/** Whether a spec needs the owner's location: a sun trigger or a sun condition. */
export const needsLocation = (spec: AutomationSpec): boolean =>
  'sun' in spec.trigger || spec.conditions.some((c) => 'sun' in c)

/** Whether an automation can run here, and the one reason it can't. */
export interface Availability {
  available: boolean
  reason: string | null
}

/**
 * The first reason an automation can't run, in this order: its spec, gone from code, a required
 * param with no value, a portal that isn't loaded (its own or one it names), no location for the
 * sun, then any other problem core found.
 */
export function availability(input: {
  spec: AutomationSpec | null
  owner: string
  gone: boolean
  missing: readonly string[]
  problems: readonly string[]
  loaded: ReadonlySet<string>
  hasLocation: boolean
}): Availability {
  const no = (reason: string): Availability => ({ available: false, reason })
  const { spec } = input
  if (spec === null) return no('Its saved spec is no longer valid.')
  if (input.gone) return no('Its portal no longer ships it.')
  const param = input.missing[0]
  if (param !== undefined) return no(`"${spec.params[param]?.label ?? param}" needs a value.`)
  const portal = (id: string) => id === 'core' || input.loaded.has(id)
  if (!portal(input.owner)) return no(`The "${input.owner}" portal isn't loaded.`)
  const names = specNames(spec)
  for (const { name } of [...names.topics, ...names.actions, ...names.alerts]) {
    const id = ownerOf(name)
    if (!portal(id)) return no(`The "${id}" portal isn't loaded.`)
  }
  if (needsLocation(spec) && !input.hasLocation) {
    return no('It uses the sun, and no location is set: set one in Settings.')
  }
  const other = input.problems[0]
  if (other !== undefined) return no(problemReason(other))
  return { available: true, reason: null }
}

/**
 * The reason for any other problem core found: only the problem's field, never its text, since a
 * check's message could hold a value. A door that lists the problems themselves needn't repeat it.
 */
export const problemReason = (problem: string): string =>
  `It can't run here: check ${problem.split(':')[0] ?? problem}.`
