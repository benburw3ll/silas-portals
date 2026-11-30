import { z } from 'zod'
import { assertQualifiedName } from './names.ts'

/** An event a plugin publishes and widgets subscribe to over /v1/events. */
export interface EventContract<P extends z.ZodType = z.ZodType> {
  /** "<plugin>.<name>", like "usage.updated". */
  readonly topic: string
  readonly description: string
  /**
   * What happened, as a short clause that reads after "When" ("a room's or zone's lights go on or
   * off", #1351): how an automation waiting for Save names it. At most EVENT_LABEL_CHARS
   * characters and no full stop at its end (`pnpm check`); without one, the description is read.
   */
  readonly label?: string
  readonly payload: P
  /**
   * Keep the latest payload and send it to widgets that subscribe later. True for state
   * ("usage.updated"), false for one-off news ("meal.logged").
   */
  readonly retain: boolean
  /**
   * Old topics of this event, after a rename (ADR-0026, rule 9 in AGENTS.md): core resolves
   * them for listeners, `listens` and widget subscriptions. Each starts with the plugin's id.
   */
  readonly aliases?: readonly string[]
}

/** The longest an event's `label` may be. */
export const EVENT_LABEL_CHARS = 80

export function defineEvent<P extends z.ZodType>(def: {
  topic: string
  description: string
  label?: string
  payload: P
  retain?: boolean
  aliases?: readonly string[]
}): EventContract<P> {
  assertQualifiedName('Event', def.topic)
  for (const alias of def.aliases ?? []) assertQualifiedName('Event alias', alias)
  return { ...def, retain: def.retain ?? true }
}

/**
 * The name of a portal's own widget event, "<id>.updated": it may carry what the widget shows,
 * within its tables' class. Every other event is a named event (ADR-0026), which other portals,
 * automations and nudges listen to.
 */
export const WIDGET_EVENT_NAME = 'updated'

/** Whether a topic is a named event: anything but "<id>.updated". */
export const isNamedEvent = (topic: string): boolean =>
  topic.slice(topic.indexOf('.') + 1) !== WIDGET_EVENT_NAME

/**
 * An id in a named event's payload, such as a light's, a habit's or a camera's: letters, digits
 * and "_.:-", at most 64 characters, so it can't hold a name or a sentence.
 */
export const EventId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/)

type JsonSchema = Record<string, unknown>

const isSchema = (v: unknown): v is JsonSchema =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const jsonSchema = (s: z.ZodType): JsonSchema =>
  z.toJSONSchema(s, { io: 'output', reused: 'inline' })

/** What makes a string field what it is: its format and its patterns. */
const stringKind = (s: JsonSchema): string =>
  JSON.stringify([s.format ?? null, s.pattern ?? null, s.allOf ?? null])

/**
 * The only strings a named event may hold: an id (EventId), a date, a date and time, or a time of
 * day, exactly as the SDK and zod define them. Any other format or pattern (`.lowercase()`,
 * `.includes()`, `z.email()`, a regex of the plugin's own) could carry free text.
 */
const STRING_KINDS: ReadonlySet<string> = new Set(
  [EventId, z.iso.date(), z.iso.datetime(), z.iso.time()].map((s) => stringKind(jsonSchema(s))),
)

/** A named event's field: a number, a switch, an enum, an id, a date or a time. */
function plainField(s: JsonSchema): boolean {
  if (Array.isArray(s.anyOf)) {
    return s.anyOf.every((b) => isSchema(b) && (b.type === 'null' || plainField(b)))
  }
  if (Array.isArray(s.enum) || s.const !== undefined) return true
  const types = (Array.isArray(s.type) ? (s.type as unknown[]) : [s.type]).filter(
    (t) => t !== 'null',
  )
  const [type] = types
  if (types.length !== 1) return false
  if (type === 'number' || type === 'integer' || type === 'boolean') return true
  return type === 'string' && STRING_KINDS.has(stringKind(s))
}

/**
 * Problems with a named event's payload, for core's startup check and `pnpm check` (ADR-0026):
 * one flat, closed z.object() of ids, numbers, switches, enums, dates and times. No free text,
 * lists, objects or extra fields, so it carries what happened and never a personal value.
 */
export function namedEventProblems(event: EventContract): string[] {
  const why = `event "${event.topic}": a named event's payload`
  let schema: JsonSchema
  try {
    schema = jsonSchema(event.payload)
  } catch {
    return [`${why} must be a z.object() JSON Schema can express`]
  }
  if (schema.type !== 'object' || !isSchema(schema.properties)) {
    return [`${why} must be a z.object()`]
  }
  // checkPayload() refuses fields outside the schema only where the schema drops them.
  if (schema.additionalProperties !== false) {
    return [`${why} must be a plain z.object(): no z.looseObject() or .catchall()`]
  }
  return Object.entries(schema.properties).flatMap(([field, s]) =>
    isSchema(s) && plainField(s)
      ? []
      : [
          `${why} holds ids (EventId), numbers, switches, enums, dates and times only: "${field}" is free text, a list or an object`,
        ],
  )
}

/** A payload as core checked it: what it publishes, or why it refused. */
export type PayloadCheck = { ok: true; payload: unknown } | { ok: false; problems: string[] }

const isRecord = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v) as unknown
  return proto === Object.prototype || proto === null
}

/** Fields of `input` that its parsed `output` dropped: fields the schema doesn't know. */
function unknownFields(input: unknown, output: unknown, at: string): string[] {
  if (Array.isArray(input) && Array.isArray(output)) {
    return input.flatMap((v, i) => unknownFields(v, output[i], `${at}[${String(i)}]`))
  }
  if (!isRecord(input) || !isRecord(output)) return []
  return Object.entries(input).flatMap(([key, value]) => {
    const path = at === '' ? key : `${at}.${key}`
    // An undefined field carries nothing, and JSON leaves it out anyway.
    if (value === undefined) return []
    return Object.hasOwn(output, key) ? unknownFields(value, output[key], path) : [path]
  })
}

const pathOf = (path: readonly PropertyKey[]): string =>
  path.length === 0 ? '(the payload)' : path.map(String).join('.')

/**
 * Checks a payload against its event's schema, as core does on every emit: a missing or
 * ill-typed field, and a field the schema doesn't know (at any depth), are refused. Problems name
 * the field and what was wrong with it, never its value.
 */
export function checkPayload(event: EventContract, payload: unknown): PayloadCheck {
  const parsed = event.payload.safeParse(payload)
  if (!parsed.success) {
    return {
      ok: false,
      problems: parsed.error.issues.map((i) =>
        i.code === 'invalid_type'
          ? `${pathOf(i.path)}: expected ${i.expected}`
          : `${pathOf(i.path)}: ${i.code}`,
      ),
    }
  }
  const extra = unknownFields(payload, parsed.data, '')
  return extra.length === 0
    ? { ok: true, payload: parsed.data }
    : { ok: false, problems: extra.map((f) => `${f}: not in the schema`) }
}

/**
 * What `fakeContext()` throws for an emit outside its schema, so a plugin's tests catch it. Core
 * logs "event refused" in the portal's log and drops the event instead: the data it reports is
 * already saved, so the call goes on (ADR-0026 accepts a lost event).
 */
export class PayloadError extends Error {
  override name = 'PayloadError'
  readonly topic: string
  readonly problems: readonly string[]
  constructor(topic: string, problems: readonly string[]) {
    super(`"${topic}" was not sent: its payload is outside its schema (${problems.join('; ')}).`)
    this.topic = topic
    this.problems = problems
  }
}
