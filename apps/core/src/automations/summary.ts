// What the hub and Telegram say about an automation (#159), with no AI: a one-line summary built
// from its spec, its params' labels, the actions' labels and the events' descriptions, and
// whether it can run here, with the one reason it can't. Core computes both in one place; the
// doors only show them. Neither ever holds a payload's or a param's value. Where a contract has
// no label or description, an id reads as words (#812): no dotted id reaches the owner.
import {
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
 * its portal first, so two portals' actions never read the same ("gratitude.add" is "gratitude
 * add", "meal.today" is "meal today").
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
  return `When "${nameWords(topic)}" comes`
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

function condition(c: AutomationCondition, spec: AutomationSpec): string {
  if ('payload' in c) return `${fieldWords(c.payload)} ${OPS[c.op]} ${shown(c.value, spec)}`
  if ('latest' in c) {
    const latest = `${fieldWords(c.path)} in the latest "${nameWords(c.latest)}"`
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
  const conditions = spec.conditions.map((c) => condition(c, spec))
  // Each action joins with ", then", but the one after a wait, whose words already say when.
  let actions = ''
  let afterWait = false
  for (const [i, a] of spec.actions.entries()) {
    const text = 'wait' in a ? waitWords(a.wait, spec, targets) : actionWords(a, spec, targets)
    actions += i === 0 ? text : afterWait ? `, ${text}` : `, then ${text}`
    afterWait = 'wait' in a
  }
  const when = conditions.length === 0 ? '' : `, if ${conditions.join(' and ')}`
  return `${trigger(spec, targets)}${when}: ${actions}`
}

type Action = AutomationSpec['actions'][number]

function actionWords(a: Exclude<Action, { wait: unknown }>, spec: AutomationSpec, t: Targets) {
  if ('nudge' in a) {
    const title = t.nudge(a.nudge.name)?.title
    return `start the nudge ${title === undefined ? a.nudge.name : `"${title}"`}`
  }
  if (!('call' in a)) return 'send an alert'
  const name = actionName(a.call, t.action(a.call)?.contract.label)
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
  const matches = (w.until.payload ?? []).map(
    (m) => ` and ${fieldWords(m.path)} ${OPS[m.op]} ${shown(m.value, spec)}`,
  )
  const event = `${lower(whenEvent(w.until.event, targets))}${matches.join('')}`
  return w.onEvent === 'stop' ? `${after} (or stop ${event})` : `${event}, or ${after}`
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
