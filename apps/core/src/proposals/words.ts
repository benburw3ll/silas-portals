// The one line each door shows for a proposal's change (#148): a rule's text, an automation's
// title with a short clause from its spec, or a lock rule's three values (ADR-0037). Pure, so both doors say the same. A
// param shows the value that will apply (the payload's, else its default), and every string is
// quoted, so no value can pass for more of the line.
// #159 adds a richer `summary` sentence for automations; when it lands, that issue's PR switches
// the automation line to it.
import { isParamRef, type AutomationSpec } from '@silas/sdk'
import type { AutomationPayload, MayPayload, NudgePayload, RulePayload } from './kinds.ts'

type Spec = AutomationSpec
type Values = Readonly<Record<string, unknown>>

/** A value as JSON; a param as the value that applies, or `{name}` when it has none. */
function valueText(v: unknown, values: Values): string {
  if (isParamRef(v)) {
    const value = values[v.param]
    return value === undefined ? `{${v.param}}` : JSON.stringify(value)
  }
  return JSON.stringify(v)
}

/** A clock time or an offset reads plainer unquoted: they are checked numbers and "HH:MM". */
const bare = (v: unknown, values: Values): string => valueText(v, values).replace(/^"(.*)"$/, '$1')

function triggerWords(t: Spec['trigger'], values: Values): string {
  if ('event' in t) return t.event
  if ('schedule' in t) return `schedule ${JSON.stringify(t.schedule)}`
  if ('at' in t) {
    const days = t.days === undefined ? '' : ` on ${t.days.join(', ')}`
    return `at ${bare(t.at, values)}${days}`
  }
  if ('sun' in t) {
    const raw = isParamRef(t.offsetMinutes) ? values[t.offsetMinutes.param] : t.offsetMinutes
    if (raw === undefined || raw === 0) return `at ${t.sun}`
    if (typeof raw === 'number') {
      return `${String(Math.abs(raw))} min ${raw < 0 ? 'before' : 'after'} ${t.sun}`
    }
    return `at ${t.sun} ${bare(t.offsetMinutes, values)} min`
  }
  return `an answer to ${t.answer.alert}`
}

const OPS: Record<string, string> = {
  eq: 'is',
  ne: 'is not',
  lt: '<',
  lte: '<=',
  gt: '>',
  gte: '>=',
  in: 'is one of',
}

/** Each condition in full, so the owner sees when it will run. */
function conditionWords(c: Spec['conditions'][number], values: Values): string {
  if ('payload' in c) return `${c.payload} ${OPS[c.op] ?? c.op} ${valueText(c.value, values)}`
  if ('latest' in c) {
    const age = c.maxAgeMinutes === undefined ? '' : ` (at most ${String(c.maxAgeMinutes)} min old)`
    return `${c.latest} ${c.path} ${OPS[c.op] ?? c.op} ${valueText(c.value, values)}${age}`
  }
  if ('between' in c) {
    return `between ${bare(c.between[0], values)} and ${bare(c.between[1], values)}`
  }
  if ('days' in c) return `on ${c.days.join(', ')}`
  return `the sun is ${c.sun}`
}

function actionWords(a: Spec['actions'][number], values: Values): string {
  if ('alert' in a) return `an alert ${JSON.stringify(a.alert.text)}`
  if ('nudge' in a) return `start the nudge ${a.nudge.name}`
  const input = Object.entries(a.input)
    .map(([k, v]) => `${k} ${valueText(v, values)}`)
    .join(', ')
  return input === '' ? a.call : `${a.call} (${input})`
}

/** 'When zorbulon.ding, if 1 condition holds: zorbulon.glow (lamp "porch", bright 40)'. */
export function specLine(spec: Spec, params: Values = {}): string {
  const values: Record<string, unknown> = {}
  for (const [name, def] of Object.entries(spec.params)) {
    const value = params[name] ?? (def as { default?: unknown }).default
    if (value !== undefined) values[name] = value
  }
  const conds = spec.conditions.map((c) => conditionWords(c, values))
  const cond = conds.length === 0 ? '' : `, if ${conds.join(' and ')}`
  const actions = spec.actions.map((a) => actionWords(a, values)).join(', ')
  return `When ${triggerWords(spec.trigger, values)}${cond}: ${actions}`
}

/** The change line of a checked payload. */
export function changeLine(kind: string, payload: unknown): string {
  if (kind === 'rule') return (payload as RulePayload).text
  if (kind === 'automation') {
    const p = payload as AutomationPayload
    return `${p.title}: ${specLine(p.spec, p.params ?? {})}`
  }
  if (kind === 'nudge') {
    const p = payload as NudgePayload
    // A light's rule: the proposal's own title names the light; its id is never shown.
    if ('light' in p) return `Switch on ${p.nudge} at ${p.time}, with its lock on the light above`
    return `Switch on ${p.nudge} at ${p.time}, with its lock on the lights portal's room ${JSON.stringify(p.room)}`
  }
  if (kind === 'may') return `${(payload as MayPayload).action}: ask → auto`
  // Its own buttons (#513): what each one does, the same in both doors.
  if (kind === 'checkin') {
    return 'Make it easier: Silas asks what would help. Pause it: its reminders and check-ins switch off. Leave it: nothing changes.'
  }
  return kind
}
