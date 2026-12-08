// Automations (#109): trigger → conditions → actions, run by core with no AI at run time. This is
// the shape core, plugins and the hub share. A portal ships defaults with `defineAutomation()` in
// `definePlugin({ automations })`, always off until the owner switches them on; the owner makes
// their own (`core.<slug>`) through core's API. Core checks every spec again against the running
// portals (topics, payload paths, actions and their inputs) when it saves or loads one.
import { z } from 'zod'
import { ALERT_BUTTON_ID } from './alert.ts'
import { assertQualifiedName, MAX_NAME_LENGTH, QUALIFIED_NAME } from './names.ts'
import { MAX_NUDGE_KEY_CHARS } from './nudge.ts'

/** A time of day, 24-hour "HH:MM", read in the owner's time zone. */
export const CLOCK_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/

/** A param's name: lowerCamelCase or snake_case, at most 32 characters. */
export const PARAM_NAME = /^[a-z][a-zA-Z0-9_]{0,31}$/

/** The days `at` triggers and `days` conditions name, Monday first. */
export const AUTOMATION_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
export type AutomationDay = (typeof AUTOMATION_DAYS)[number]

/** How a condition compares a value with its own. `in` takes a list. */
export const CONDITION_OPS = ['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'in'] as const
export type ConditionOp = (typeof CONDITION_OPS)[number]

/** The most conditions, actions and params one automation may have. */
export const MAX_AUTOMATION_ITEMS = 10
/** The longest a call's input may be, as JSON. */
export const MAX_AUTOMATION_INPUT_CHARS = 4_000
/** The longest an alert action's text may be. */
export const MAX_AUTOMATION_ALERT_CHARS = 500
/** The most an `offsetMinutes` may move a sun trigger, either way. */
export const MAX_SUN_OFFSET_MINUTES = 180
/** The longest one `wait` action parks a run (ADR-0068 decision 5): twelve hours. */
export const MAX_WAIT_MINUTES = 720
/** The most payload matches a wait's `until` may hold. */
const MAX_WAIT_MATCHES = 5
/** The most `check` conditions one automation may hold (ADR-0088): each is a call into a portal. */
export const MAX_AUTOMATION_CHECKS = 3

/**
 * An automation's own rate limits (#158): the least time between two runs, and the most runs in
 * an hour. A trigger inside either is skipped and counted. Core clamps stored values to these
 * ranges again when it loads a row, so a hand edit can't lift them.
 */
export const COOLDOWN_SECONDS = { min: 0, max: 86_400, default: 60 } as const
export const MAX_RUNS_PER_HOUR = { min: 1, max: 120, default: 12 } as const

/** `{ param: "name" }`: the owner's value of one of the automation's params. */
export const ParamRef = z.strictObject({ param: z.string().regex(PARAM_NAME) })
export type ParamRef = z.output<typeof ParamRef>

/** Whether a value is a `{ param: "name" }` reference. */
export const isParamRef = (v: unknown): v is ParamRef => ParamRef.safeParse(v).success

const Name = z.string().regex(QUALIFIED_NAME).max(MAX_NAME_LENGTH)
const Clock = z.string().regex(CLOCK_TIME, 'must be a time of day like "07:30"')
const ClockOrParam = z.union([Clock, ParamRef])
const Days = z.array(z.enum(AUTOMATION_DAYS)).min(1).max(7)
/** A dot path into a payload, like "level" or "light.on". */
const Path = z
  .string()
  .max(200)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/, 'must be a dot path like "level"')
const Scalar = z.union([z.string().max(200), z.number(), z.boolean(), z.null()])
const Value = z.union([Scalar, z.array(Scalar).min(1).max(20), ParamRef])
/** A choice's id, like a light's or a room's: no free text. */
const ChoiceId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/)

/** Exactly one of these: each is a strict object, so a second trigger key is refused. */
export const AutomationTrigger = z.union([
  /** A portal's event, or one of core's (`core.alertAnswered`). */
  z.strictObject({ event: Name }),
  /** A cron pattern, read in the owner's time zone. Core checks the pattern. */
  z.strictObject({ schedule: z.string().trim().min(9).max(100) }),
  z.strictObject({ at: ClockOrParam, days: Days.optional() }),
  z.strictObject({
    sun: z.enum(['sunrise', 'sunset']),
    offsetMinutes: z
      .union([z.number().int().min(-MAX_SUN_OFFSET_MINUTES).max(MAX_SUN_OFFSET_MINUTES), ParamRef])
      .optional(),
  }),
  /** A press of one of an alert's buttons, any button unless one is named. */
  z.strictObject({
    answer: z.strictObject({ alert: Name, button: z.string().regex(ALERT_BUTTON_ID).optional() }),
  }),
])
export type AutomationTrigger = z.output<typeof AutomationTrigger>

const compares = (c: { op: ConditionOp; value: unknown }, ctx: z.RefinementCtx) => {
  if (isParamRef(c.value)) return
  const list = Array.isArray(c.value)
  if (c.op === 'in' && !list) {
    ctx.addIssue({ code: 'custom', path: ['value'], message: '"in" takes a list' })
  } else if (c.op !== 'in' && list) {
    ctx.addIssue({ code: 'custom', path: ['value'], message: `"${c.op}" takes one value` })
  }
}

const Input = z
  .record(z.string(), z.json())
  .refine(
    (input) => JSON.stringify(input).length <= MAX_AUTOMATION_INPUT_CHARS,
    `must be at most ${String(MAX_AUTOMATION_INPUT_CHARS)} characters as JSON`,
  )

/** All must hold for the actions to run. */
export const AutomationCondition = z.union([
  /**
   * On a portal's answer about now (ADR-0088): a read-only action marked `check`, asked when the
   * automation would otherwise run, with `{ param }` allowed in its input. False when the portal
   * refuses, fails, is late or answers nothing at `path`.
   */
  z
    .strictObject({
      check: Name,
      input: Input.default({}),
      path: Path,
      op: z.enum(CONDITION_OPS),
      value: Value,
    })
    .superRefine(compares),
  /** On the trigger event's payload. */
  z.strictObject({ payload: Path, op: z.enum(CONDITION_OPS), value: Value }).superRefine(compares),
  /** On the latest payload of a topic: false with none since core started, or one too old. */
  z
    .strictObject({
      latest: Name,
      path: Path,
      op: z.enum(CONDITION_OPS),
      value: Value,
      maxAgeMinutes: z
        .number()
        .int()
        .min(1)
        .max(7 * 24 * 60)
        .optional(),
    })
    .superRefine(compares),
  /** From the first time to the second, which may be past midnight. */
  z.strictObject({ between: z.tuple([ClockOrParam, ClockOrParam]) }),
  z.strictObject({ days: Days }),
  /** False with no location set. */
  z.strictObject({ sun: z.enum(['up', 'down']) }),
])
export type AutomationCondition = z.output<typeof AutomationCondition>

/** A nudge action's own key: 1 to MAX_NUDGE_KEY_CHARS characters, never a bare day. */
const NudgeKey = z
  .string()
  .min(1)
  .max(MAX_NUDGE_KEY_CHARS)
  .refine((k) => !/^\d{4}-\d{2}-\d{2}$/.test(k), "can't be a bare day, a timed run's key")

/** In order; the first that fails stops the rest. */
export const AutomationAction = z.union([
  /**
   * Any registered action but `assistant.*`, `core.*` and those with `automatable: false`. The
   * input is plain JSON (never a credential), where `{ param: "name" }` stands for a param.
   */
  z.strictObject({ call: Name, input: Input.default({}) }),
  /**
   * A core alert (`core.automation`), keyed by the automation's id. The text is fixed: it never
   * holds a payload's values.
   */
  z.strictObject({
    alert: z.strictObject({ text: z.string().trim().min(1).max(MAX_AUTOMATION_ALERT_CHARS) }),
  }),
  /**
   * Starts any portal's nudge (#525), only one the owner switched on; one off fails the run. One
   * run per nudge, key and owner day: the key defaults to the automation's id and the day, so an
   * automation that fires twice a day starts one run.
   */
  z.strictObject({ nudge: z.strictObject({ name: Name, key: NudgeKey.optional() }) }),
  /**
   * Parks the run (ADR-0068 decision 5): it carries on `minutes` later. With `until`, the event
   * coming first (its payload fitting its contract and every match holding) carries the run on or
   * stops it, as `onEvent` says. `until` and `onEvent` come together; a wait is never the last
   * action. The matches are read like a `latest` condition, from the spec when the event comes.
   */
  z.strictObject({
    wait: z
      .strictObject({
        minutes: z.int().min(1).max(MAX_WAIT_MINUTES),
        until: z
          .strictObject({
            event: Name,
            payload: z
              .array(
                z
                  .strictObject({ path: Path, op: z.enum(CONDITION_OPS), value: Value })
                  .superRefine(compares),
              )
              .min(1)
              .max(MAX_WAIT_MATCHES)
              .optional(),
          })
          .optional(),
        onEvent: z.enum(['continue', 'stop']).optional(),
      })
      .superRefine((w, ctx) => {
        if (w.until !== undefined && w.onEvent === undefined) {
          ctx.addIssue({ code: 'custom', path: ['onEvent'], message: 'needed with "until"' })
        } else if (w.until === undefined && w.onEvent !== undefined) {
          ctx.addIssue({ code: 'custom', path: ['until'], message: 'needed with "onEvent"' })
        }
      }),
  }),
])
export type AutomationAction = z.output<typeof AutomationAction>

const Label = z.string().trim().min(1).max(100)

/**
 * A value the owner sets. None holds free text, so a param can't carry a secret. One with
 * `required` (the default) and no value keeps the automation off; an optional one with no value
 * leaves its input field out.
 */
export const AutomationParam = z.union([
  z
    .strictObject({
      type: z.literal('number'),
      label: Label,
      min: z.number().optional(),
      max: z.number().optional(),
      default: z.number().optional(),
      required: z.boolean().default(true),
    })
    .refine((p) => p.min === undefined || p.max === undefined || p.min <= p.max, 'min > max')
    .refine((p) => p.default === undefined || paramValue(p).safeParse(p.default).success, {
      message: 'the default is out of range',
      path: ['default'],
    }),
  z.strictObject({
    type: z.literal('boolean'),
    label: Label,
    default: z.boolean().optional(),
    required: z.boolean().default(true),
  }),
  z.strictObject({
    type: z.literal('time'),
    label: Label,
    default: Clock.optional(),
    required: z.boolean().default(true),
  }),
  /**
   * One of the choices a read-only action answers, `{ choices: [{ id, label }] }`, such as a
   * list of rooms. The value is the choice's id.
   */
  z.strictObject({
    type: z.literal('choice'),
    label: Label,
    from: Name,
    default: ChoiceId.optional(),
    required: z.boolean().default(true),
  }),
])
export type AutomationParam = z.output<typeof AutomationParam>

/** What a `choice` param's `from` action answers. */
export const AutomationChoices = z.object({
  choices: z.array(z.object({ id: z.string(), label: z.string() })).max(200),
})

/** The schema of one param's value: what the owner may set it to. */
export function paramValue(param: {
  type: 'number' | 'boolean' | 'time' | 'choice'
  min?: number | undefined
  max?: number | undefined
}): z.ZodType {
  switch (param.type) {
    case 'number': {
      let n = z.number()
      if (param.min !== undefined) n = n.min(param.min)
      if (param.max !== undefined) n = n.max(param.max)
      return n
    }
    case 'boolean':
      return z.boolean()
    case 'time':
      return Clock
    case 'choice':
      return ChoiceId
  }
}

/** Trigger → conditions → actions, with the params the owner sets. */
export const AutomationSpec = z
  .strictObject({
    trigger: AutomationTrigger,
    conditions: z.array(AutomationCondition).max(MAX_AUTOMATION_ITEMS).default([]),
    actions: z.array(AutomationAction).min(1).max(MAX_AUTOMATION_ITEMS),
    params: z
      .record(z.string().regex(PARAM_NAME), AutomationParam)
      .refine((p) => Object.keys(p).length <= MAX_AUTOMATION_ITEMS, 'at most 10 params')
      .default({}),
    /** The least time between two runs (#158). */
    cooldownSeconds: z
      .number()
      .int()
      .min(COOLDOWN_SECONDS.min)
      .max(COOLDOWN_SECONDS.max)
      .default(COOLDOWN_SECONDS.default),
    /** The most runs in any hour (#158). */
    maxRunsPerHour: z
      .number()
      .int()
      .min(MAX_RUNS_PER_HOUR.min)
      .max(MAX_RUNS_PER_HOUR.max)
      .default(MAX_RUNS_PER_HOUR.default),
  })
  .superRefine((spec, ctx) => {
    // A wait parks the run for what comes after it, so there must be something after it.
    const last = spec.actions.length - 1
    if (last >= 0 && 'wait' in (spec.actions[last] ?? {})) {
      ctx.addIssue({
        code: 'custom',
        path: ['actions', last, 'wait'],
        message: "a wait can't be the last action",
      })
    }
    // Each check is a call into a portal, so a spec holds only a few (ADR-0088).
    const checks = spec.conditions.flatMap((c, i) => ('check' in c ? [i] : []))
    const over = checks[MAX_AUTOMATION_CHECKS]
    if (over !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['conditions', over, 'check'],
        message: `at most ${String(MAX_AUTOMATION_CHECKS)} checks`,
      })
    }
    // Each `{ param }` names one of its params, of a type that fits where it stands.
    const fits: Record<string, string> = { at: 'time', between: 'time', offsetMinutes: 'number' }
    for (const { param, at } of refsIn(
      { trigger: spec.trigger, conditions: spec.conditions, actions: spec.actions },
      '',
    )) {
      const def = spec.params[param]
      const path = at.split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p))
      if (def === undefined) {
        ctx.addIssue({ code: 'custom', path, message: `no param "${param}"` })
        continue
      }
      const want = Object.entries(fits).find(([field]) => path.includes(field))?.[1]
      if (want !== undefined && def.type !== want) {
        ctx.addIssue({ code: 'custom', path, message: `"${param}" must be a ${want} param` })
      }
    }
  })
export type AutomationSpec = z.output<typeof AutomationSpec>

/** Every `{ param }` under `v`, with its dot path. */
function refsIn(v: unknown, at: string): { param: string; at: string }[] {
  if (isParamRef(v)) return [{ param: v.param, at }]
  const join = (k: string) => (at === '' ? k : `${at}.${k}`)
  if (Array.isArray(v)) return v.flatMap((x, i) => refsIn(x, join(String(i))))
  if (typeof v === 'object' && v !== null) {
    return Object.entries(v).flatMap(([k, x]) => refsIn(x, join(k)))
  }
  return []
}

/** A portal's default automation: off until the owner switches it on. */
export interface AutomationDef {
  /** "<plugin>.<name>": the plugin's own prefix. */
  readonly id: string
  readonly title: string
  readonly description: string
  readonly spec: AutomationSpec
}

export function defineAutomation(def: {
  id: string
  title: string
  description: string
  spec: z.input<typeof AutomationSpec>
}): AutomationDef {
  assertQualifiedName('Automation', def.id)
  const spec = AutomationSpec.safeParse(def.spec)
  if (!spec.success) {
    const at = spec.error.issues.map((i) => `${i.path.join('.') || '(spec)'}: ${i.message}`)
    throw new Error(`Automation "${def.id}": ${at.join('; ')}`)
  }
  return { id: def.id, title: def.title, description: def.description, spec: spec.data }
}

/** Every `{ param }` a spec refers to, with where (for checks and error messages). */
export const paramRefs = (spec: AutomationSpec): { param: string; at: string }[] =>
  refsIn({ trigger: spec.trigger, conditions: spec.conditions, actions: spec.actions }, '')

/** The topics and actions a spec names, for the registry's and core's checks. */
export function specNames(spec: AutomationSpec): {
  topics: { name: string; at: string }[]
  actions: { name: string; at: string }[]
  alerts: { name: string; at: string }[]
} {
  const topics: { name: string; at: string }[] = []
  const actions: { name: string; at: string }[] = []
  const alerts: { name: string; at: string }[] = []
  const t = spec.trigger
  if ('event' in t) topics.push({ name: t.event, at: 'trigger.event' })
  if ('answer' in t) alerts.push({ name: t.answer.alert, at: 'trigger.answer.alert' })
  spec.conditions.forEach((c, i) => {
    if ('latest' in c) topics.push({ name: c.latest, at: `conditions.${String(i)}.latest` })
    if ('check' in c) actions.push({ name: c.check, at: `conditions.${String(i)}.check` })
  })
  spec.actions.forEach((a, i) => {
    if ('call' in a) actions.push({ name: a.call, at: `actions.${String(i)}.call` })
    if ('wait' in a && a.wait.until !== undefined) {
      topics.push({ name: a.wait.until.event, at: `actions.${String(i)}.wait.until.event` })
    }
  })
  for (const [name, p] of Object.entries(spec.params)) {
    if (p.type === 'choice') actions.push({ name: p.from, at: `params.${name}.from` })
  }
  return { topics, actions, alerts }
}

/** One field of a described kind: its shape in words, and whether it may be left out. */
export interface KindField {
  readonly type: string
  readonly optional?: true
  readonly description: string
}

/** One trigger, condition, action or param kind the engine accepts (#291). */
export interface AutomationKind {
  /** What tells the kinds apart: the first key, or a param's `type`. */
  readonly kind: string
  readonly description: string
  readonly fields: Readonly<Record<string, KindField>>
  /** A smallest value of this kind; the SDK's tests parse it with the matching schema. */
  readonly example: Readonly<Record<string, unknown>>
}

const field = (type: string, description: string, optional = false): KindField =>
  optional ? { type, description, optional: true } : { type, description }
const OR_PARAM = ' or { param }'
const LABEL = field('string', 'What the hub shows beside the value, at most 100 characters.')
const REQUIRED = field(
  'boolean',
  'With no value, a required param keeps it off (default true).',
  true,
)
const COMPARED = field(`scalar | scalar[]${OR_PARAM}`, 'What the value is compared with.')
const OP = field('op', 'One of `ops`; "in" takes a list.')

/**
 * The trigger, condition, action and param kinds of `AutomationSpec`, described for the catalog
 * (`GET /v1/catalog`), Silas and the hub's editor. Plain data beside the schemas above; a test
 * keeps the two in step.
 */
export const AUTOMATION_KINDS = {
  triggers: [
    {
      kind: 'event',
      description: "A portal's event, or core's core.alertAnswered.",
      fields: { event: field('name', 'The topic, "<portal>.<name>".') },
      example: { event: 'example.happened' },
    },
    {
      kind: 'schedule',
      description: "A cron pattern, read in the owner's time zone.",
      fields: { schedule: field('string', 'Five or six cron fields, such as "0 7 * * *".') },
      example: { schedule: '0 7 * * *' },
    },
    {
      kind: 'at',
      description: 'A time of day, on some days or every day.',
      fields: {
        at: field(`time${OR_PARAM}`, 'A 24-hour "HH:MM".'),
        days: field('day[]', 'mon to sun; every day when left out.', true),
      },
      example: { at: '07:30' },
    },
    {
      kind: 'sun',
      description: "Sunrise or sunset at the owner's location, moved by an offset.",
      fields: {
        sun: field('"sunrise" | "sunset"', 'Which one.'),
        offsetMinutes: field(
          `integer${OR_PARAM}`,
          'Minutes after (negative: before), up to 180.',
          true,
        ),
      },
      example: { sun: 'sunset' },
    },
    {
      kind: 'answer',
      description: "A press of an alert's button, any button unless one is named.",
      fields: {
        answer: field('{ alert: name, button?: string }', 'The alert, and the button id.'),
      },
      example: { answer: { alert: 'example.asked' } },
    },
  ],
  conditions: [
    {
      kind: 'check',
      description:
        'On a portal\'s answer about now: one of its checks, asked when the automation would run. Use it for how things are ("if it isn\'t done", "only while away"); false when the portal can\'t answer.',
      fields: {
        check: field('name', 'The check, "<portal>.<name>", from that portal\'s checks.'),
        input: field('json object', "The check's input, where { param } stands for a param.", true),
        path: field('path', 'A field of its answer, such as "due".'),
        op: OP,
        value: COMPARED,
      },
      example: { check: 'example.isDue', path: 'due', op: 'eq', value: true },
    },
    {
      kind: 'payload',
      description: "On the trigger event's payload.",
      fields: {
        payload: field('path', 'A dot path into the payload, such as "level".'),
        op: OP,
        value: COMPARED,
      },
      example: { payload: 'level', op: 'gt', value: 1 },
    },
    {
      kind: 'latest',
      description: "On a topic's latest payload; false with none, or one too old.",
      fields: {
        latest: field('name', 'The topic.'),
        path: field('path', 'A dot path into its payload.'),
        op: OP,
        value: COMPARED,
        maxAgeMinutes: field('integer', 'Older payloads count as none, 1 to 10080.', true),
      },
      example: { latest: 'example.happened', path: 'on', op: 'eq', value: true },
    },
    {
      kind: 'between',
      description: 'From the first time to the second, which may be past midnight.',
      fields: { between: field(`[time, time]${OR_PARAM}`, 'Two 24-hour "HH:MM" times.') },
      example: { between: ['22:00', '06:00'] },
    },
    {
      kind: 'days',
      description: 'On these days only.',
      fields: { days: field('day[]', 'mon to sun.') },
      example: { days: ['sat', 'sun'] },
    },
    {
      kind: 'sun',
      description: 'The sun is up or down; false with no location set.',
      fields: { sun: field('"up" | "down"', 'Which one.') },
      example: { sun: 'down' },
    },
  ],
  ops: CONDITION_OPS,
  actions: [
    {
      kind: 'call',
      description: "A portal's action the catalog lists as automatable.",
      fields: {
        call: field('name', 'The action, "<portal>.<name>".'),
        input: field('json object', 'The input, where { param } stands for a param.', true),
      },
      example: { call: 'example.do' },
    },
    {
      kind: 'alert',
      description: "A core alert with fixed text: it never holds a payload's values.",
      fields: { alert: field('{ text: string }', 'The text, at most 500 characters.') },
      example: { alert: { text: 'It happened.' } },
    },
    {
      kind: 'nudge',
      description: "Starts a portal's nudge, only one the owner switched on.",
      fields: {
        nudge: field(
          '{ name: name, key?: string }',
          'The nudge, "<portal>.<name>"; the key (1 to 64 characters) is the automation id and the day by default.',
        ),
      },
      example: { nudge: { name: 'example.due' } },
    },
    {
      kind: 'wait',
      description:
        'Parks the run, then carries on after the minutes; with until, the event coming first carries it on or stops it. Never the last action. "On for 30 minutes": a call, a wait of 30, then the call that undoes it. "Blue until the timer ends": a call, a wait until that event with onEvent "continue", then the clear.',
      fields: {
        wait: field(
          '{ minutes: integer, until?: { event: name, payload?: { path, op, value }[] }, onEvent?: "continue" | "stop" }',
          'Minutes 1 to 720 (12 hours), never more: the longest it waits. until (up to 5 payload matches, read like latest) always has onEvent beside it: "continue" runs the next action when the event comes or the minutes end, "stop" ends the run at the event.',
        ),
      },
      example: { wait: { minutes: 10 } },
    },
  ],
  params: [
    {
      kind: 'number',
      description: 'A number, optionally within a range.',
      fields: {
        label: LABEL,
        min: field('number', 'The least value.', true),
        max: field('number', 'The most value.', true),
        default: field('number', 'The value until the owner sets one.', true),
        required: REQUIRED,
      },
      example: { type: 'number', label: 'Level' },
    },
    {
      kind: 'boolean',
      description: 'On or off.',
      fields: {
        label: LABEL,
        default: field('boolean', 'The value until the owner sets one.', true),
        required: REQUIRED,
      },
      example: { type: 'boolean', label: 'Flag' },
    },
    {
      kind: 'time',
      description: 'A time of day.',
      fields: {
        label: LABEL,
        default: field('time', 'A 24-hour "HH:MM".', true),
        required: REQUIRED,
      },
      example: { type: 'time', label: 'When' },
    },
    {
      kind: 'choice',
      description: 'One of the choices a read-only action answers, such as a list of rooms.',
      fields: {
        label: LABEL,
        from: field('name', 'The action that answers { choices: [{ id, label }] }.'),
        default: field('string', 'A choice id.', true),
        required: REQUIRED,
      },
      example: { type: 'choice', label: 'Lamp', from: 'example.lamps' },
    },
  ],
} as const satisfies {
  triggers: readonly AutomationKind[]
  conditions: readonly AutomationKind[]
  ops: readonly ConditionOp[]
  actions: readonly AutomationKind[]
  params: readonly AutomationKind[]
}
export type AutomationKinds = typeof AUTOMATION_KINDS
