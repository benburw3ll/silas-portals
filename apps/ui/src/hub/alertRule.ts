// The owner's own alerts (#937): the builder's form, and how it turns into an automation spec and
// back. An owner alert is an owner automation (`core.<slug>`) whose one action is `{ alert: { text
// } }`, triggered by a portal's event (with at most one "only if" on its payload), a time of day or
// sunrise or sunset. Pure, so the tests read it without a window.
import {
  AUTOMATION_DAYS,
  type AutomationDay,
  AutomationSpec,
  CLOCK_TIME,
  COOLDOWN_SECONDS,
  MAX_AUTOMATION_ALERT_CHARS,
  MAX_RUNS_PER_HOUR,
  MAX_SUN_OFFSET_MINUTES,
} from '@silas/sdk'
import type { CoreError } from '@silas/sdk/client'
import { z } from 'zod'

/** GET /v1/catalog, the parts the builder reads: each portal's events and their payloads. */
export const CatalogView = z.object({
  portals: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      on: z.boolean(),
      events: z.array(
        z.object({
          topic: z.string(),
          description: z.string(),
          /** The payload's JSON Schema. */
          payload: z.record(z.string(), z.unknown()),
        }),
      ),
    }),
  ),
})
export type CatalogView = z.output<typeof CatalogView>
export type CatalogPortal = CatalogView['portals'][number]
export type CatalogEvent = CatalogPortal['events'][number]

/** What starts an alert: a portal's event, a time of day, or sunrise or sunset. */
export const ALERT_WHEN = ['event', 'time', 'sun'] as const
export type AlertWhen = (typeof ALERT_WHEN)[number]
export const WHEN_WORDS: Record<AlertWhen, string> = {
  event: 'Something happens',
  time: 'At a time',
  sun: 'Sunrise or sunset',
}

/** The comparisons an "only if" offers; `in` stays in Automations. */
export const ALERT_OPS = ['eq', 'ne', 'lt', 'lte', 'gt', 'gte'] as const
export type AlertOp = (typeof ALERT_OPS)[number]
export const OP_WORDS: Record<AlertOp, string> = {
  eq: 'is',
  ne: 'is not',
  lt: 'below',
  lte: 'at most',
  gt: 'above',
  gte: 'at least',
}
/** The same in the preview's sentence: "if level is at least 3". */
const OP_SENTENCE: Record<AlertOp, string> = {
  eq: 'is',
  ne: 'is not',
  lt: 'is below',
  lte: 'is at most',
  gt: 'is above',
  gte: 'is at least',
}
/** The ops a field of this kind offers: only a number is above or below anything. */
export const opsFor = (kind: FieldKind): readonly AlertOp[] =>
  kind === 'number' ? ALERT_OPS : ['eq', 'ne']

export const DAY_WORDS: Record<AutomationDay, string> = {
  mon: 'Mon',
  tue: 'Tue',
  wed: 'Wed',
  thu: 'Thu',
  fri: 'Fri',
  sat: 'Sat',
  sun: 'Sun',
}

export const MAX_TITLE_CHARS = 100
/** "At most once every N minutes": up to a day. */
export const MAX_COOLDOWN_MINUTES = COOLDOWN_SECONDS.max / 60

/** A payload field's kind: what its value input is and which ops it offers. */
export type FieldKind = 'string' | 'number' | 'boolean'

/** The builder's form, flat: each "when" keeps its own fields while the owner switches between them. */
export interface AlertForm {
  title: string
  when: AlertWhen
  /** Something happens: the portal, its event's topic, and the optional "only if". */
  portal: string
  topic: string
  onlyIf: boolean
  field: string
  kind: FieldKind
  op: AlertOp
  /** As typed; a number or a boolean is read from it when the spec is built. */
  value: string
  /** At a time: "HH:MM", and the days (all seven: every day). */
  at: string
  days: AutomationDay[]
  /** Sunrise or sunset, moved by an offset in minutes (negative: before). */
  sun: 'sunrise' | 'sunset'
  offsetMinutes: number
  text: string
  cooldownMinutes: number
}

export const blankForm = (): AlertForm => ({
  title: '',
  when: 'event',
  portal: '',
  topic: '',
  onlyIf: false,
  field: '',
  kind: 'string',
  op: 'eq',
  value: '',
  at: '08:00',
  days: [...AUTOMATION_DAYS],
  sun: 'sunset',
  offsetMinutes: 0,
  text: '',
  cooldownMinutes: COOLDOWN_SECONDS.default / 60,
})

type Scalar = string | number | boolean
/** The spec the builder saves: one trigger, at most one condition, one alert. */
export interface AlertSpec {
  trigger:
    | { event: string }
    | { at: string; days?: AutomationDay[] }
    | { sun: 'sunrise' | 'sunset'; offsetMinutes?: number }
  conditions: { payload: string; op: AlertOp; value: Scalar }[]
  actions: [{ alert: { text: string } }]
  cooldownSeconds: number
}

const valueOf = (kind: FieldKind, value: string): Scalar =>
  kind === 'number' ? Number(value) : kind === 'boolean' ? value === 'true' : value

const inOrder = (days: readonly AutomationDay[]): AutomationDay[] =>
  AUTOMATION_DAYS.filter((d) => days.includes(d))

/** The form as the automation spec core saves. */
export function formToSpec(form: AlertForm): AlertSpec {
  const days = inOrder(form.days)
  const trigger: AlertSpec['trigger'] =
    form.when === 'event'
      ? { event: form.topic }
      : form.when === 'time'
        ? { at: form.at, ...(days.length === AUTOMATION_DAYS.length ? {} : { days }) }
        : {
            sun: form.sun,
            ...(form.offsetMinutes === 0 ? {} : { offsetMinutes: form.offsetMinutes }),
          }
  const conditions =
    form.when === 'event' && form.onlyIf && form.field !== ''
      ? [{ payload: form.field, op: form.op, value: valueOf(form.kind, form.value) }]
      : []
  return {
    trigger,
    conditions,
    actions: [{ alert: { text: form.text.trim() } }],
    cooldownSeconds: Math.round(form.cooldownMinutes * 60),
  }
}

const isOp = (op: string): op is AlertOp => (ALERT_OPS as readonly string[]).includes(op)

/**
 * A saved spec as the builder's form, or null when it doesn't fit the builder: more than one
 * action or condition, an action that isn't an alert, params, a cron schedule, a path into the
 * payload, its own hourly limit, a cooldown that isn't whole minutes. Those stay in Automations.
 */
export function specToForm(spec: unknown, title: string): AlertForm | null {
  const parsed = AutomationSpec.safeParse(spec)
  if (!parsed.success) return null
  const s = parsed.data
  const [action, ...moreActions] = s.actions
  if (action === undefined || !('alert' in action) || moreActions.length > 0) return null
  if (Object.keys(s.params).length > 0 || s.maxRunsPerHour !== MAX_RUNS_PER_HOUR.default)
    return null
  if (s.cooldownSeconds % 60 !== 0) return null
  const form: AlertForm = {
    ...blankForm(),
    title,
    text: action.alert.text,
    cooldownMinutes: s.cooldownSeconds / 60,
  }
  const t = s.trigger
  const [condition, ...moreConditions] = s.conditions
  if ('event' in t) {
    const dot = t.event.indexOf('.')
    const topic = {
      when: 'event',
      portal: dot < 0 ? '' : t.event.slice(0, dot),
      topic: t.event,
    } as const
    if (condition === undefined) return { ...form, ...topic }
    if (moreConditions.length > 0 || !('payload' in condition) || condition.payload.includes('.'))
      return null
    const v = condition.value
    if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') return null
    const kind: FieldKind =
      typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : 'string'
    const { op } = condition
    if (!isOp(op) || !opsFor(kind).includes(op)) return null
    return { ...form, ...topic, onlyIf: true, field: condition.payload, kind, op, value: String(v) }
  }
  if (condition !== undefined) return null
  if ('at' in t) {
    if (typeof t.at !== 'string') return null
    return { ...form, when: 'time', at: t.at, days: inOrder(t.days ?? AUTOMATION_DAYS) }
  }
  if ('sun' in t) {
    const offset = t.offsetMinutes ?? 0
    if (typeof offset !== 'number') return null
    return { ...form, when: 'sun', sun: t.sun, offsetMinutes: offset }
  }
  return null
}

/** What stops the form from saving, in words; none when it can go to core. */
export function formProblems(form: AlertForm): string[] {
  const problems: string[] = []
  const title = form.title.trim()
  if (title === '') problems.push('Give it a name.')
  if (title.length > MAX_TITLE_CHARS) {
    problems.push(`The name is longer than ${String(MAX_TITLE_CHARS)} characters.`)
  }
  if (form.when === 'event') {
    if (form.topic === '') problems.push('Choose a portal and what happens.')
    if (form.onlyIf && form.field === '')
      problems.push('Choose a field for “Only if”, or untick it.')
    const notNumber = form.value.trim() === '' || !Number.isFinite(Number(form.value))
    if (form.onlyIf && form.kind === 'number' && notNumber) {
      problems.push('The “Only if” value must be a number.')
    }
  } else if (form.when === 'time') {
    if (!CLOCK_TIME.test(form.at)) problems.push('Set a time like 07:30.')
    if (form.days.length === 0) problems.push('Pick at least one day.')
  } else {
    const o = form.offsetMinutes
    if (!Number.isInteger(o) || Math.abs(o) > MAX_SUN_OFFSET_MINUTES) {
      problems.push(
        `The offset is whole minutes, at most ${String(MAX_SUN_OFFSET_MINUTES)} either way.`,
      )
    }
  }
  const text = form.text.trim()
  if (text === '') problems.push('Write the message.')
  if (text.length > MAX_AUTOMATION_ALERT_CHARS) {
    problems.push(`The message is longer than ${String(MAX_AUTOMATION_ALERT_CHARS)} characters.`)
  }
  const c = form.cooldownMinutes
  if (!Number.isInteger(c) || c < 0 || c > MAX_COOLDOWN_MINUTES) {
    problems.push(`“At most once every” is 0 to ${String(MAX_COOLDOWN_MINUTES)} whole minutes.`)
  }
  if (problems.length > 0) return problems
  // The SDK's own check, as core will run it: a backstop for what the words above miss.
  const checked = AutomationSpec.safeParse(formToSpec(form))
  return checked.success
    ? []
    : checked.error.issues.map((i) => `${i.path.join('.') || 'spec'}: ${i.message}`)
}

/** Core's slug rule for `core.<slug>` (apps/core's automations). */
export const SLUG = /^[a-z][a-zA-Z0-9_]{0,58}$/
const SUFFIX_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'

/**
 * A new alert's slug: the title's ASCII letters and digits in lowerCamelCase ("alert" first when
 * that doesn't start with a letter), then "_" and four random characters, at most 59 in all.
 */
export function alertSlug(title: string, random: () => number = Math.random): string {
  const words = title.split(/[^A-Za-z0-9]+/).filter((w) => w !== '')
  const camel = words
    .map((w, i) =>
      i === 0 ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(),
    )
    .join('')
  const base = /^[a-z]/.test(camel)
    ? camel
    : `alert${camel.charAt(0).toUpperCase()}${camel.slice(1)}`
  const last = SUFFIX_CHARS.length - 1
  const suffix = Array.from({ length: 4 }, () =>
    SUFFIX_CHARS.charAt(Math.min(last, Math.floor(random() * SUFFIX_CHARS.length))),
  ).join('')
  return `${base.slice(0, 54)}_${suffix}`
}

/** One of an event payload's top-level fields an "only if" can compare. */
export interface PayloadField {
  name: string
  kind: FieldKind
  /** A string field's allowed values, when its schema lists them. */
  options: string[] | null
  min?: number
  max?: number
}

const Prop = z.looseObject({
  type: z.union([z.string(), z.array(z.string())]).optional(),
  enum: z.array(z.unknown()).optional(),
  const: z.unknown().optional(),
  anyOf: z.array(z.unknown()).optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
})
type Prop = z.output<typeof Prop>

/** A nullable field's one other type, or the property itself. */
function unwrap(raw: unknown): Prop | null {
  const p = Prop.safeParse(raw)
  if (!p.success) return null
  if (p.data.anyOf !== undefined) {
    const rest = p.data.anyOf.filter((x) => Prop.safeParse(x).data?.type !== 'null')
    return rest.length === 1 ? unwrap(rest[0]) : null
  }
  if (Array.isArray(p.data.type)) {
    const rest = p.data.type.filter((t) => t !== 'null')
    const [only] = rest
    return rest.length === 1 && only !== undefined ? { ...p.data, type: only } : null
  }
  return p.data
}

/** A bound zod writes for any integer is no bound worth showing. */
const bound = (n: number | undefined) =>
  n === undefined || Math.abs(n) >= Number.MAX_SAFE_INTEGER ? undefined : n

/** The payload's top-level strings, numbers and booleans, in the schema's order. */
export function payloadFields(payload: Record<string, unknown>): PayloadField[] {
  const props = z.record(z.string(), z.unknown()).safeParse(payload.properties)
  if (!props.success) return []
  return Object.entries(props.data).flatMap(([name, raw]): PayloadField[] => {
    const p = unwrap(raw)
    if (p === null) return []
    if (p.type === 'boolean') return [{ name, kind: 'boolean', options: null }]
    if (p.type === 'number' || p.type === 'integer') {
      const min = bound(p.minimum)
      const max = bound(p.maximum)
      return [
        {
          name,
          kind: 'number',
          options: null,
          ...(min === undefined ? {} : { min }),
          ...(max === undefined ? {} : { max }),
        },
      ]
    }
    if (p.type === 'string') {
      const listed =
        p.enum?.filter((v) => typeof v === 'string') ??
        (typeof p.const === 'string' ? [p.const] : null)
      return [
        { name, kind: 'string', options: listed !== null && listed.length > 0 ? listed : null },
      ]
    }
    return []
  })
}

/** "roomSwitched" → "room switched": a name in words. */
export const words = (name: string): string =>
  name
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .trim()

/** An event's description, cut to its first sentence: the option text of the event select. */
export const firstSentence = (text: string): string => {
  const m = /^.*?[.!?](?=\s|$)/.exec(text.trim())
  return (m?.[0] ?? text).trim()
}

const listWords = (items: string[]): string =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1) ?? ''}`

const minutes = (n: number) => `${String(n)} minute${n === 1 ? '' : 's'}`

/**
 * One sentence on what the alert does: "When Hue reports room switched, if on is true, Silas
 * sends: “…”". `portalName` names the event's portal; `sender` is the assistant's name.
 */
export function previewOf(form: AlertForm, portalName: string, sender: string): string {
  let when: string
  if (form.when === 'event') {
    const event =
      form.topic === '' ? 'something happens' : words(form.topic.slice(form.topic.indexOf('.') + 1))
    when = form.topic === '' ? 'When something happens' : `When ${portalName} reports ${event}`
    if (form.onlyIf && form.field !== '') {
      const value = form.value === '' && form.kind === 'string' ? '“”' : form.value
      when += `, if ${words(form.field)} ${OP_SENTENCE[form.op]} ${value}`
    }
  } else if (form.when === 'time') {
    const days = inOrder(form.days)
    const on =
      days.length === AUTOMATION_DAYS.length
        ? 'Every day'
        : days.length === 0
          ? 'On no day'
          : `On ${listWords(days.map((d) => DAY_WORDS[d]))}`
    when = `${on} at ${form.at}`
  } else {
    const o = form.offsetMinutes
    when =
      !Number.isFinite(o) || o === 0
        ? `At ${form.sun}`
        : `${minutes(Math.abs(o))} ${o < 0 ? 'before' : 'after'} ${form.sun}`
  }
  const text = form.text.trim()
  return `${when}, ${sender} sends: “${text === '' ? '…' : text}”`
}

/**
 * Why core refused a save, one problem a line. Core answers a refused spec 400 with `problems`;
 * the client keeps the body's `message` and zod `issues`, so those are what reach the hub.
 */
export function problemsOf(err: CoreError): string[] {
  const issues = (err.issues ?? []).map(
    (i) => `${i.path.map(String).join('.') || 'spec'}: ${i.message}`,
  )
  if (issues.length > 0) return issues
  if (err.code === 'invalid_automation' && err.message.startsWith('Something went wrong')) {
    return ['Core refused this alert: check that its portal and event are still there.']
  }
  return err.message.split('; ').filter((p) => p !== '')
}
