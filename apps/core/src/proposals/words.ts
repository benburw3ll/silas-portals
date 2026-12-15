// The one line each door shows for a proposal's change (#148): a rule's text, an automation's
// title with a short clause from its spec, or a lock rule's three values (ADR-0037). Pure, so both
// doors say the same. A param shows the value that will apply (the payload's, else its default),
// and every string is quoted, so no value can pass for more of the line. Unlike an automation's
// `summary` (#159), which never holds a value, it shows every value the owner approves. Events,
// fields and actions read as words (#812): an action by its contract's label, from the service.
import { isParamRef, type AutomationSpec } from '@silas/sdk'
import { actionName, fieldWords, nameWords } from '../automations/summary.ts'
import type {
  AutomationPayload,
  GoalPayload,
  MayPayload,
  MemoryPayload,
  NudgePayload,
  ReminderPayload,
  RulePayload,
} from './kinds.ts'

type Spec = AutomationSpec
type Values = Readonly<Record<string, unknown>>

/** An action's label, when a running portal's contract has one (#812). */
export type ActionLabel = (action: string) => string | undefined
const noLabel: ActionLabel = () => undefined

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
  if ('event' in t) return `"${nameWords(t.event)}" comes`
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
  return `an answer to "${nameWords(t.answer.alert)}"`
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
function conditionWords(c: Spec['conditions'][number], values: Values, label: ActionLabel): string {
  // A check (ADR-0088): the portal's read by its label, its input, and what it must say.
  if ('check' in c) {
    const input = Object.entries(c.input)
      .map(([k, v]) => `${fieldWords(k)} ${valueText(v, values)}`)
      .join(', ')
    const name = actionName(c.check, label(c.check))
    const says = `${fieldWords(c.path)} ${OPS[c.op] ?? c.op} ${valueText(c.value, values)}`
    return `${name}${input === '' ? '' : ` (${input})`} says ${says}`
  }
  if ('payload' in c) {
    return `${fieldWords(c.payload)} ${OPS[c.op] ?? c.op} ${valueText(c.value, values)}`
  }
  if ('latest' in c) {
    const age = c.maxAgeMinutes === undefined ? '' : ` (at most ${String(c.maxAgeMinutes)} min old)`
    const latest = `${fieldWords(c.path)} in the latest "${nameWords(c.latest)}"`
    return `${latest} ${OPS[c.op] ?? c.op} ${valueText(c.value, values)}${age}`
  }
  if ('between' in c) {
    return `between ${bare(c.between[0], values)} and ${bare(c.between[1], values)}`
  }
  if ('days' in c) return `on ${c.days.join(', ')}`
  return `the sun is ${c.sun}`
}

function actionWords(a: Spec['actions'][number], values: Values, label: ActionLabel): string {
  if ('alert' in a) return `an alert ${JSON.stringify(a.alert.text)}`
  if ('nudge' in a) return `start the nudge "${nameWords(a.nudge.name)}"`
  if ('wait' in a) {
    const { minutes, until, onEvent } = a.wait
    if (until === undefined) return `wait ${String(minutes)} min`
    const matches = (until.payload ?? []).map(
      (m) => `${fieldWords(m.path)} ${OPS[m.op] ?? m.op} ${valueText(m.value, values)}`,
    )
    const where = matches.length === 0 ? '' : ` with ${matches.join(' and ')}`
    const then = onEvent === 'stop' ? 'stop' : 'carry on'
    return `wait up to ${String(minutes)} min for "${nameWords(until.event)}"${where}, then ${then} if it comes`
  }
  const name = actionName(a.call, label(a.call))
  const input = Object.entries(a.input)
    .map(([k, v]) => `${fieldWords(k)} ${valueText(v, values)}`)
    .join(', ')
  return input === '' ? name : `${name} (${input})`
}

/**
 * 'When "zorbulon ding" comes, if the sun is down: glow a lamp (lamp "porch", bright 40)', each
 * action by its label from `label`, else its name as words.
 */
function specLine(spec: Spec, params: Values = {}, label: ActionLabel = noLabel): string {
  const values: Record<string, unknown> = {}
  for (const [name, def] of Object.entries(spec.params)) {
    const value = params[name] ?? (def as { default?: unknown }).default
    if (value !== undefined) values[name] = value
  }
  const conds = spec.conditions.map((c) => conditionWords(c, values, label))
  const cond = conds.length === 0 ? '' : `, if ${conds.join(' and ')}`
  const actions = spec.actions.map((a) => actionWords(a, values, label)).join(', ')
  return `When ${triggerWords(spec.trigger, values)}${cond}: ${actions}`
}

/** The change line of a checked payload; `label` names an action by its contract's label. */
export function changeLine(kind: string, payload: unknown, label: ActionLabel = noLabel): string {
  if (kind === 'rule') return (payload as RulePayload).text
  if (kind === 'automation') {
    const p = payload as AutomationPayload
    return `${p.title}: ${specLine(p.spec, p.params ?? {}, label)}`
  }
  if (kind === 'nudge') {
    const p = payload as NudgePayload
    // A light's rule: the proposal's own title names the light; its id is never shown.
    if ('light' in p) return `Switch on ${p.nudge} at ${p.time}, with its lock on the light above`
    return `Switch on ${p.nudge} at ${p.time}, with its lock on the lights portal's room ${JSON.stringify(p.room)}`
  }
  if (kind === 'may') {
    const { action } = payload as MayPayload
    const name = actionName(action, label(action))
    return `${name.charAt(0).toUpperCase()}${name.slice(1)}: ask → auto`
  }
  if (kind === 'memory') {
    const p = payload as MemoryPayload
    const cls = p.sensitivity === undefined ? '' : `, class ${p.sensitivity}`
    return `Remember (${p.portal}${cls}): ${JSON.stringify(p.text)}`
  }
  if (kind === 'goal') {
    const p = payload as GoalPayload
    return `${p.goal}: ${bare(p.was, {})} → ${bare(p.value, {})}`
  }
  if (kind === 'reminder') return `“${(payload as ReminderPayload).reminder}”: on → off`
  // Its own buttons (#513): what each one does, the same in both doors.
  if (kind === 'checkin') {
    return 'Make it easier: Silas asks what would help. Pause it: its reminders and check-ins switch off. Leave it: nothing changes.'
  }
  return kind
}
