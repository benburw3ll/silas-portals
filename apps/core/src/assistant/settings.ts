// The assistant's settings (ADR-0011), ported from v0.1's hub/rules.mjs: its name and voice
// (ADR-0018), the owner's rules, the tools switched off, the limits and the model. Stored rows
// are read leniently, cleaned the way v0.1's clean() does it (fields no longer used, such as the migration's `areas`, are dropped),
// so a hand edit never stops the assistant. Changes over HTTP are checked strictly.
import { AI_EFFORTS, AI_MODELS, QUALIFIED_NAME, type AiEffort } from '@silas/sdk'
import { z } from 'zod'

export const MAX_RULES = 50
export const MAX_RULE_LEN = 300

/** Where a rule came from: built in, typed in the hub, or taught to the assistant in a chat. */
export const RULE_SOURCES = ['default', 'hub', 'chat'] as const
export type RuleSource = (typeof RULE_SOURCES)[number]

export interface Rule {
  id: string
  text: string
  on: boolean
  from: RuleSource
  /** The owner's day it was added (YYYY-MM-DD). */
  added: string
}

/** The assistant's name until the owner gives it another (ADR-0018). */
export const DEFAULT_NAME = 'Silas'
/** Telegram's limit for a bot's name, which `cli telegram profile` sets from this one. */
export const MAX_NAME_LEN = 64
export const MAX_VOICE_LEN = 500

export interface AssistantSettings {
  /** What the assistant is called: in its prompt, its Telegram texts and the bot's profile. */
  name: string
  /** How it sounds, in the owner's words; empty for no particular voice. */
  voice: string
  rules: Rule[]
  /** Action names switched off for the assistant; only `false` is ever stored. */
  tools: Record<string, false>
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
    name: oneLine(s.name).slice(0, MAX_NAME_LEN) || DEFAULT_NAME,
    voice: oneLine(s.voice).slice(0, MAX_VOICE_LEN),
    rules,
    tools: Object.fromEntries(
      Object.entries(obj(s.tools))
        .filter(([k, v]) => QUALIFIED_NAME.test(k) && v === false)
        .map(([k]) => [k, false as const]),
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

const oneLineText = (min: number, max: number, what: string) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((t) => !/[\r\n]/.test(t), `${what} is one line`)

const RuleText = oneLineText(1, MAX_RULE_LEN, 'a rule')

/**
 * A change over HTTP. Limits and model merge field by field; rules and tools are replaced
 * whole, as in v0.1. A rule without an id gets one, and one without a source is the hub's.
 */
export const SettingsPatch = z
  .strictObject({
    name: oneLineText(1, MAX_NAME_LEN, 'a name'),
    voice: oneLineText(0, MAX_VOICE_LEN, 'the voice'),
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
