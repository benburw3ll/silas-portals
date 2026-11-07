// The one line each door shows for a proposal's change (#148): a rule's text, or an
// automation's title with a short clause from its spec. Pure, so both doors say the same.
// #159 adds a richer `summary` sentence for automations; when it lands, that issue's PR switches
// the automation line to it.
import type { AutomationSpec } from '@silas/sdk'
import type { AutomationPayload, RulePayload } from './kinds.ts'

type Spec = AutomationSpec

const valueText = (v: unknown): string =>
  typeof v === 'object' && v !== null && 'param' in v ? `{${String(v.param)}}` : String(v)

function triggerWords(t: Spec['trigger']): string {
  if ('event' in t) return t.event
  if ('schedule' in t) return `schedule "${t.schedule}"`
  if ('at' in t) {
    const days = t.days === undefined ? '' : ` on ${t.days.join(', ')}`
    return `at ${valueText(t.at)}${days}`
  }
  if ('sun' in t) {
    const off = t.offsetMinutes
    if (off === undefined || off === 0) return `at ${t.sun}`
    if (typeof off === 'number') {
      return `${String(Math.abs(off))} min ${off < 0 ? 'before' : 'after'} ${t.sun}`
    }
    return `at ${t.sun} ${valueText(off)} min`
  }
  return `an answer to ${t.answer.alert}`
}

function actionWords(a: Spec['actions'][number]): string {
  if ('alert' in a) return 'an alert'
  const input = Object.entries(a.input)
    .map(
      ([k, v]) =>
        `${k} ${valueText(typeof v === 'object' && v !== null && !('param' in v) ? JSON.stringify(v) : v)}`,
    )
    .join(', ')
  return input === '' ? a.call : `${a.call} (${input})`
}

/** "When zorbulon.ding, if 1 condition holds: zorbulon.glow (lamp porch, bright 40)". */
export function specLine(spec: Spec): string {
  const n = spec.conditions.length
  const cond = n === 0 ? '' : `, if ${String(n)} condition${n === 1 ? ' holds' : 's hold'}`
  return `When ${triggerWords(spec.trigger)}${cond}: ${spec.actions.map(actionWords).join(', ')}`
}

/** The change line of a checked payload. */
export function changeLine(kind: string, payload: unknown): string {
  if (kind === 'rule') return (payload as RulePayload).text
  if (kind === 'automation') {
    const p = payload as AutomationPayload
    return `${p.title}: ${specLine(p.spec)}`
  }
  return kind
}
