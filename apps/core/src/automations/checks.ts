// What makes an automation runnable (#109): its params' values, its spec's targets and its
// inputs. Core checks a spec when the API saves it, when a default loads, and again before each
// run, so a row edited by hand can't reach what a save would refuse. Problems name the field.
import {
  isParamRef,
  ownerOf,
  paramValue,
  type ActionImpl,
  type AlertDef,
  type AutomationSpec,
  type EventContract,
  type MasterNudge,
} from '@silas/sdk'
import { Cron } from 'croner'
import { z } from 'zod'
import { ALERT_ANSWERED } from '../events/core-events.ts'
import { RESERVED_IDS } from '../plugins/registry.ts'

/** What a spec may name: the running portals' events, actions, alerts and nudges, and core's. */
export interface Targets {
  event(topic: string): EventContract | undefined
  action(name: string): ActionImpl | undefined
  alert(name: string): AlertDef | undefined
  /** A nudge a running portal declares (#525), by name. */
  nudge(name: string): MasterNudge | undefined
}

/** An automation core refuses to save or switch on; the message names the fields. */
export class AutomationError extends Error {
  override name = 'AutomationError'
  readonly problems: readonly string[]
  constructor(problems: readonly string[]) {
    super(problems.join('; '))
    this.problems = problems
  }
}

/** The params as they apply now: the owner's that fit, else the defaults. */
export interface Params {
  values: Record<string, unknown>
  /** Saved values that no longer fit (they fall back to the default). */
  dropped: string[]
  /** Required params with no value: the automation stays off. */
  missing: string[]
}

export function effectiveParams(spec: AutomationSpec, saved: Record<string, unknown>): Params {
  const values: Record<string, unknown> = {}
  const dropped: string[] = []
  const missing: string[] = []
  for (const [name, def] of Object.entries(spec.params)) {
    const mine = saved[name]
    if (mine !== undefined && paramValue(def).safeParse(mine).success) {
      values[name] = mine
      continue
    }
    if (mine !== undefined) dropped.push(name)
    if (def.default !== undefined) values[name] = def.default
    else if (def.required) missing.push(name)
  }
  return { values, dropped, missing }
}

/** The saved values that still fit, for writing back: the rest fall back to their defaults. */
export function keptParams(
  spec: AutomationSpec,
  saved: Record<string, unknown>,
): Record<string, unknown> {
  const kept: Record<string, unknown> = {}
  for (const [name, def] of Object.entries(spec.params)) {
    const mine = saved[name]
    if (mine !== undefined && paramValue(def).safeParse(mine).success) kept[name] = mine
  }
  return kept
}

/** A marker for a `{ param }` with no value. */
export const UNSET: unique symbol = Symbol('unset')

/** `v` with every `{ param }` replaced by its value, or UNSET where one has none. */
export function resolve(v: unknown, values: Record<string, unknown>): unknown {
  if (isParamRef(v)) return Object.hasOwn(values, v.param) ? values[v.param] : UNSET
  if (Array.isArray(v)) return v.map((x) => resolve(x, values))
  if (typeof v === 'object' && v !== null) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(x, values)]))
  }
  return v
}

/**
 * A call's input with its params filled in. An optional param with no value leaves its field
 * out; null when a value is still missing deeper in, so the call can't be built yet.
 */
export function fillInput(
  input: Record<string, unknown>,
  spec: AutomationSpec,
  values: Record<string, unknown>,
): Record<string, unknown> | null {
  const optional = (name: string) => spec.params[name]?.required === false
  /** Whether `v` holds a param with no value that its field can't simply leave out. */
  const blocked = (v: unknown, asField: boolean): boolean => {
    if (isParamRef(v)) return !Object.hasOwn(values, v.param) && !(asField && optional(v.param))
    if (Array.isArray(v)) return v.some((x) => blocked(x, false))
    if (typeof v === 'object' && v !== null) return Object.values(v).some((x) => blocked(x, true))
    return false
  }
  if (blocked(input, false)) return null
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(strip)
    if (typeof v === 'object' && v !== null) {
      return Object.fromEntries(
        Object.entries(v).flatMap(([k, x]) => (x === UNSET ? [] : [[k, strip(x)]])),
      )
    }
    return v
  }
  return strip(resolve(input, values)) as Record<string, unknown>
}

type JsonSchema = Record<string, unknown>

/** Whether a dot path names a field of a payload's JSON Schema. */
function hasPath(schema: JsonSchema, path: string): boolean {
  let nodes: JsonSchema[] = [schema]
  for (const part of path.split('.')) {
    nodes = nodes
      .flatMap((n) => (Array.isArray(n.anyOf) ? (n.anyOf as JsonSchema[]) : [n]))
      .flatMap((n) => {
        const child = (n.properties as Record<string, JsonSchema> | undefined)?.[part]
        return child === undefined ? [] : [child]
      })
    if (nodes.length === 0) return false
  }
  return true
}

const payloadSchema = (event: EventContract): JsonSchema =>
  z.toJSONSchema(event.payload, { io: 'output', reused: 'inline' })

/**
 * A portal's default starts only its own nudges (#525), as the portal's code does: one naming
 * another portal's never runs. The owner's own (`core`) may start any switched-on nudge.
 */
export function foreignNudges(spec: AutomationSpec, owner: string): string[] {
  if (owner === 'core') return []
  return spec.actions.flatMap((a, i) =>
    'nudge' in a && ownerOf(a.nudge.name) !== owner
      ? [`actions.${String(i)}.nudge.name: "${a.nudge.name}" isn't the "${owner}" portal's own`]
      : [],
  )
}

/**
 * Warnings that don't stop a save (#158): a call to an action of the portal whose event triggers
 * the automation may trigger it again. The loop guard and the rate limits stop such a loop; the
 * owner is told here and in the dry run.
 */
export function loopWarnings(spec: AutomationSpec): string[] {
  const t = spec.trigger
  if (!('event' in t)) return []
  const portal = ownerOf(t.event)
  return spec.actions.flatMap((a, i) =>
    'call' in a && ownerOf(a.call) === portal
      ? [
          `actions.${String(i)}.call: "${a.call}" is the "${portal}" portal's, whose event triggers this automation, so it may trigger itself`,
        ]
      : [],
  )
}

/** Why an automation may not call this action, or null. */
export function refusedAction(action: ActionImpl | undefined, name: string): string | null {
  if (RESERVED_IDS.has(ownerOf(name))) return `"${name}" is core's or Silas's own`
  // An internal action is answered as one that isn't here (ADR-0036 decision 6).
  if (action === undefined || action.contract.internal === true)
    return `no action "${name}" runs here`
  if (action.contract.automatable === false) return `"${name}" is marked automatable: false`
  return null
}

/**
 * Why an automation may not ask this action as a check (ADR-0088), or null: it must be one an
 * automation may call at all, change nothing, and be marked `check` by its portal.
 */
export function refusedCheck(action: ActionImpl | undefined, name: string): string | null {
  const refused = refusedAction(action, name)
  if (refused !== null || action === undefined) return refused ?? `no action "${name}" runs here`
  if (action.contract.mutates) return `"${name}" changes something`
  if (action.contract.check !== true) return `"${name}" isn't a check`
  return null
}

/**
 * Every problem with a spec against what runs now, each naming its field. `values` are the
 * params as they apply; a call whose input still misses a param is checked once it has them.
 */
export function specProblems(
  spec: AutomationSpec,
  values: Record<string, unknown>,
  targets: Targets,
): string[] {
  const problems: string[] = []
  const t = spec.trigger
  let payload: EventContract | undefined
  if ('event' in t) {
    payload = targets.event(t.event)
    if (payload === undefined) problems.push(`trigger.event: no event "${t.event}" runs here`)
  } else if ('answer' in t) {
    payload = ALERT_ANSWERED
    if (targets.alert(t.answer.alert) === undefined) {
      problems.push(`trigger.answer.alert: no alert "${t.answer.alert}" runs here`)
    }
  } else if ('schedule' in t) {
    try {
      new Cron(t.schedule, { paused: true })
    } catch {
      problems.push('trigger.schedule: not a cron pattern')
    }
  }
  spec.conditions.forEach((c, i) => {
    const at = `conditions.${String(i)}`
    if ('payload' in c) {
      if (payload === undefined) {
        if (!('event' in t)) problems.push(`${at}.payload: only an event trigger has a payload`)
      } else if (!hasPath(payloadSchema(payload), c.payload)) {
        problems.push(`${at}.payload: "${c.payload}" isn't in "${payload.topic}"'s payload`)
      }
    } else if ('latest' in c) {
      const event = targets.event(c.latest)
      if (event === undefined) problems.push(`${at}.latest: no event "${c.latest}" runs here`)
      else if (!hasPath(payloadSchema(event), c.path)) {
        problems.push(`${at}.path: "${c.path}" isn't in "${c.latest}"'s payload`)
      }
    } else if ('check' in c) {
      // A check (ADR-0088): a running portal's read marked as one, its input and its answer's field.
      const action = targets.action(c.check)
      const refused = refusedCheck(action, c.check)
      if (refused !== null || action === undefined) {
        problems.push(`${at}.check: ${refused ?? 'unknown'}`)
        return
      }
      const answer = z.toJSONSchema(action.contract.output, { io: 'output', reused: 'inline' })
      if (!hasPath(answer, c.path)) {
        problems.push(`${at}.path: "${c.path}" isn't in "${c.check}"'s answer`)
      }
      const input = fillInput(c.input, spec, values)
      if (input === null) return
      const parsed = action.contract.input.safeParse(input)
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          const field = [`${at}.input`, ...issue.path.map(String)].join('.')
          problems.push(`${field}: ${issue.message}`)
        }
      }
    }
  })
  spec.actions.forEach((a, i) => {
    if ('nudge' in a && targets.nudge(a.nudge.name) === undefined) {
      problems.push(`actions.${String(i)}.nudge.name: no nudge "${a.nudge.name}" runs here`)
    }
    // A wait's event, and each match's path in its payload, as a `latest` condition's (ADR-0068).
    if ('wait' in a && a.wait.until !== undefined) {
      const { until } = a.wait
      const at = `actions.${String(i)}.wait.until`
      const event = targets.event(until.event)
      if (event === undefined) {
        problems.push(`${at}.event: no event "${until.event}" runs here`)
        return
      }
      const schema = payloadSchema(event)
      for (const [j, m] of (until.payload ?? []).entries()) {
        if (hasPath(schema, m.path)) continue
        problems.push(
          `${at}.payload.${String(j)}.path: "${m.path}" isn't in "${until.event}"'s payload`,
        )
      }
      return
    }
    if (!('call' in a)) return
    const at = `actions.${String(i)}`
    const action = targets.action(a.call)
    const refused = refusedAction(action, a.call)
    if (refused !== null || action === undefined) {
      problems.push(`${at}.call: ${refused ?? 'unknown'}`)
      return
    }
    const input = fillInput(a.input, spec, values)
    if (input === null) return
    const parsed = action.contract.input.safeParse(input)
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const field = [`${at}.input`, ...issue.path.map(String)].join('.')
        problems.push(`${field}: ${issue.message}`)
      }
    }
  })
  for (const [name, p] of Object.entries(spec.params)) {
    if (p.type !== 'choice') continue
    const at = `params.${name}.from`
    const action = targets.action(p.from)
    const refused = refusedAction(action, p.from)
    if (refused !== null || action === undefined) problems.push(`${at}: ${refused ?? 'unknown'}`)
    else if (action.contract.mutates) problems.push(`${at}: "${p.from}" changes something`)
    else if (!action.contract.input.safeParse({}).success) {
      problems.push(`${at}: "${p.from}" needs an input`)
    }
  }
  // A setting nothing reads does nothing (#1352): a room picked for a spec that never compares
  // it would fire for every room. Named so the spec's author fixes it, not the owner.
  const used = paramsNamed([spec.trigger, spec.conditions, spec.actions])
  for (const name of Object.keys(spec.params)) {
    if (!used.has(name)) problems.push(`params.${name}: nothing uses it`)
  }
  return problems
}

/**
 * Input keys a call or a check names that its action doesn't take (#1417): the action would drop
 * them unread, so a misspelt setting quietly does nothing. For whoever writes a new spec, each by
 * its field with the names the action does take. Not one of `specProblems`: a saved automation
 * with a spare key runs as it always did.
 */
export function strayInputs(spec: AutomationSpec, targets: Targets): string[] {
  const out: string[] = []
  const stray = (at: string, name: string, input: Readonly<Record<string, unknown>>) => {
    const action = targets.action(name)
    if (action === undefined) return
    const shape: JsonSchema = z.toJSONSchema(action.contract.input, {
      io: 'input',
      reused: 'inline',
    })
    const known = shape.properties as Record<string, unknown> | undefined
    // Only a plain object's names are a closed list: one that takes any key has no stray ones.
    const open = shape.additionalProperties !== undefined && shape.additionalProperties !== false
    if (known === undefined || open) return
    for (const key of Object.keys(input)) {
      if (Object.hasOwn(known, key)) continue
      const takes = Object.keys(known).join(', ')
      out.push(
        `${at}.input.${key}: "${name}" takes no "${key}"${takes === '' ? '' : ` (it takes ${takes})`}`,
      )
    }
  }
  spec.conditions.forEach((c, i) => {
    if ('check' in c) stray(`conditions.${String(i)}`, c.check, c.input ?? {})
  })
  spec.actions.forEach((a, i) => {
    if ('call' in a) stray(`actions.${String(i)}`, a.call, a.input)
  })
  return out
}

/** Every `{ param }` a part of a spec names, at any depth. */
function paramsNamed(v: unknown, out = new Set<string>()): Set<string> {
  if (typeof v !== 'object' || v === null) return out
  if (isParamRef(v)) {
    out.add(v.param)
    return out
  }
  for (const x of Array.isArray(v) ? v : Object.values(v)) paramsNamed(x, out)
  return out
}
