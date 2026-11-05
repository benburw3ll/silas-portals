// The assistant's settings (ADR-0011), ported from v0.1's hub/rules.mjs: the owner's rules, the
// tools switched off, which side answers for an area both systems have, the limits and the model.
// Stored rows and imports are read leniently, cleaned the way v0.1's clean() does it, so a hand
// edit or an old file never stops the assistant. Changes over HTTP are checked strictly.
import { AI_EFFORTS, AI_MODELS, PLUGIN_ID, QUALIFIED_NAME, type AiEffort } from '@widgetbutler/sdk'
import { z } from 'zod'

export const MAX_RULES = 50
export const MAX_RULE_LEN = 300

/** Where a rule came from: built in, typed in the hub, or taught to the assistant in a chat. */
export const RULE_SOURCES = ['default', 'hub', 'chat'] as const
export type RuleSource = (typeof RULE_SOURCES)[number]

/**
 * Which system's tools answered for an area both had, during the migration. The prompt no longer
 * reads it since v0.1's bridge went (M8); `cli plugins mode` still writes it until plugin modes go.
 */
export const AREA_SIDES = ['legacy', 'core'] as const
export type AreaSide = (typeof AREA_SIDES)[number]

export interface Rule {
  id: string
  text: string
  on: boolean
  from: RuleSource
  /** The owner's day it was added (YYYY-MM-DD). */
  added: string
}

export interface AssistantSettings {
  rules: Rule[]
  /** Action names switched off for the assistant; only `false` is ever stored. */
  tools: Record<string, false>
  areas: Record<string, AreaSide>
  limits: { asksPerDay: number; memoryTurns: number }
  model: { model: (typeof AI_MODELS)[number]; effort: AiEffort; maxTokens: number }
  /** Send the profile's "about me" text with every message. */
  aboutMe: boolean
}

export const LIMITS = {
  asksPerDay: { min: 1, max: 500, default: 50 },
  memoryTurns: { min: 0, max: 20, default: 6 },
  maxTokens: { min: 1024, max: 16_000, default: 4096 },
} as const

/** v0.1's chat settings: Sonnet 5.5 at low effort. */
export const DEFAULT_MODEL: AssistantSettings['model'] = {
  model: 'claude-sonnet-5-5',
  effort: 'low',
  maxTokens: LIMITS.maxTokens.default,
}

/**
 * v0.1's style rules, with fixed ids so they stay the same until first saved. v0.1's other two
 * defaults (units and time zone) come from the owner profile instead.
 */
export const DEFAULT_RULES: readonly Pick<Rule, 'id' | 'text'>[] = [
  {
    id: 'default-1',
    text: 'Ask a short clarifying question only when the request is truly ambiguous or a write would be a guess, such as a weigh-in with no number.',
  },
  {
    id: 'default-2',
    text: 'Write for a Telegram chat: plain and brief, one to three short sentences or a short bullet list, no headers or tables. **Bold** is fine sparingly.',
  },
]

const RULE_ID = /^[\w-]{1,40}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/

export const oneLine = (s: unknown): string =>
  (typeof s === 'string' ? s : typeof s === 'number' ? String(s) : '').replace(/\s+/g, ' ').trim()

export const newRuleId = (): string =>
  'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)

/** v0.1's clamp: a number in range, or the default when it isn't a number at all. */
function clamp(v: unknown, lo: number, hi: number, d: number): number {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d
}

const obj = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const oneOf = <T extends string>(values: readonly T[], v: unknown, d: T): T =>
  values.includes(v as T) ? (v as T) : d

/**
 * Fills in defaults and cleans every field, as v0.1's clean() does: bad ids are replaced, rules
 * are trimmed to one line and capped, limits are clamped, and unknown values are dropped.
 * `today` dates rules that have no valid date.
 */
export function cleanSettings(raw: unknown, today: string): AssistantSettings {
  const s = obj(raw)
  const ids = new Set<string>()
  const rules = (Array.isArray(s.rules) ? s.rules : [])
    .map((value): Rule => {
      const r = obj(value)
      let id = RULE_ID.test(str(r.id)) ? str(r.id) : newRuleId()
      while (ids.has(id)) id = newRuleId()
      ids.add(id)
      return {
        id,
        text: oneLine(r.text).slice(0, MAX_RULE_LEN),
        on: r.on !== false,
        from: oneOf(RULE_SOURCES, r.from, 'hub'),
        added: DAY.test(str(r.added)) ? str(r.added) : today,
      }
    })
    .filter((r) => r.text !== '')
    .slice(0, MAX_RULES)
  const limits = obj(s.limits)
  const model = obj(s.model)
  const { asksPerDay, memoryTurns, maxTokens } = LIMITS
  return {
    rules,
    tools: Object.fromEntries(
      Object.entries(obj(s.tools))
        .filter(([k, v]) => QUALIFIED_NAME.test(k) && v === false)
        .map(([k]) => [k, false as const]),
    ),
    areas: Object.fromEntries(
      Object.entries(obj(s.areas)).filter(
        (e): e is [string, AreaSide] =>
          PLUGIN_ID.test(e[0]) && AREA_SIDES.includes(e[1] as AreaSide),
      ),
    ),
    limits: {
      asksPerDay: Math.round(
        clamp(limits.asksPerDay, asksPerDay.min, asksPerDay.max, asksPerDay.default),
      ),
      memoryTurns: Math.round(
        clamp(limits.memoryTurns, memoryTurns.min, memoryTurns.max, memoryTurns.default),
      ),
    },
    model: {
      model: oneOf(AI_MODELS, model.model, DEFAULT_MODEL.model),
      effort: oneOf(AI_EFFORTS, model.effort, DEFAULT_MODEL.effort),
      maxTokens: Math.round(
        clamp(model.maxTokens, maxTokens.min, maxTokens.max, maxTokens.default),
      ),
    },
    aboutMe: s.aboutMe === true,
  }
}

/** The settings before anything is saved: v0.1's style rules and its limits and model. */
export function defaultSettings(today: string): AssistantSettings {
  return cleanSettings(
    { rules: DEFAULT_RULES.map((r) => ({ ...r, from: 'default', added: today })) },
    today,
  )
}

const RuleText = z
  .string()
  .trim()
  .min(1)
  .max(MAX_RULE_LEN)
  .refine((t) => !/[\r\n]/.test(t), 'a rule is one line')

/**
 * A change over HTTP. Limits and model merge field by field; rules, tools and areas are replaced
 * whole, as in v0.1. A rule without an id gets one, and one without a source is the hub's.
 */
export const SettingsPatch = z
  .strictObject({
    rules: z
      .array(
        z.strictObject({
          id: z.string().regex(RULE_ID).optional(),
          text: RuleText,
          on: z.boolean().default(true),
          from: z.enum(RULE_SOURCES).default('hub'),
          added: z.string().regex(DAY).optional(),
        }),
      )
      .max(MAX_RULES),
    tools: z.record(z.string().regex(QUALIFIED_NAME), z.literal(false)),
    areas: z.record(z.string().regex(PLUGIN_ID), z.enum(AREA_SIDES)),
    limits: z
      .strictObject({
        asksPerDay: z.int().min(LIMITS.asksPerDay.min).max(LIMITS.asksPerDay.max),
        memoryTurns: z.int().min(LIMITS.memoryTurns.min).max(LIMITS.memoryTurns.max),
      })
      .partial(),
    model: z
      .strictObject({
        model: z.enum(AI_MODELS),
        effort: z.enum(AI_EFFORTS),
        maxTokens: z.int().min(LIMITS.maxTokens.min).max(LIMITS.maxTokens.max),
      })
      .partial(),
    aboutMe: z.boolean(),
  })
  .partial()
export type SettingsPatch = z.output<typeof SettingsPatch>

/** Applies a checked patch: limits and model field by field, everything else replaced whole. */
export function applyPatch(
  s: AssistantSettings,
  patch: SettingsPatch,
  today: string,
): AssistantSettings {
  return cleanSettings(
    {
      ...s,
      ...patch,
      limits: { ...s.limits, ...patch.limits },
      model: { ...s.model, ...patch.model },
    },
    today,
  )
}
