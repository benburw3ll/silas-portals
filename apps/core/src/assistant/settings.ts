// The assistant's settings (ADR-0011), ported from v0.1's hub/rules.mjs: its name and voice
// (ADR-0018), the coach's tone (#144), the owner's rules, the tools switched off, the limits and the model. Stored rows
// are read leniently, cleaned the way v0.1's clean() does it (fields no longer used, such as the migration's `areas`, are dropped),
// so a hand edit never stops the assistant. Changes over HTTP are checked strictly.
import {
  AI_EFFORTS,
  AI_MODELS,
  clamp,
  QUALIFIED_NAME,
  squash,
  type AiEffort,
  type AiModel,
} from '@silas/sdk'
import { z } from 'zod'

export const MAX_RULES = 50
export const MAX_RULE_LEN = 300

/**
 * Where a rule came from: built in, typed in the hub, taught to the assistant in a chat, or
 * Silas's own proposal the owner approved (#148).
 */
export const RULE_SOURCES = ['default', 'hub', 'chat', 'silas'] as const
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

/** How Silas coaches (#144): each is one fixed sentence in the prompt (`TONES` in prompt.ts). */
export const COACH_TONES = ['gentle', 'steady', 'direct'] as const
export type CoachTone = (typeof COACH_TONES)[number]
export const DEFAULT_TONE: CoachTone = 'gentle'

/** The days the weekly report can go on (#147), Monday first. */
export const BRIEF_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
export type BriefDay = (typeof BRIEF_DAYS)[number]
/** A clock time, "HH:MM" on a 24-hour clock, in the owner's zone. */
export const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/

/**
 * The weekly report (#147): the one turn Silas starts himself, once a week at the owner's day and
 * time. Off until the owner turns it on in the hub; Sunday evening until they pick another time.
 */
export const DEFAULT_BRIEF: { on: boolean; day: BriefDay; at: string } = {
  on: false,
  day: 'sun',
  at: '18:00',
}

export interface AssistantSettings {
  /** What the assistant is called: in its prompt, its Telegram texts and the bot's profile. */
  name: string
  /** How it sounds, in the owner's words; empty for no particular voice. */
  voice: string
  /** The coach's tone, picked from fixed ones so none can turn shaming. */
  coach: { tone: CoachTone }
  /** The weekly report: whether Silas sends it, and on which day and at what time (#147). */
  brief: { on: boolean; day: BriefDay; at: string }
  rules: Rule[]
  /** Action names switched off for the assistant; only `false` is ever stored. */
  tools: Record<string, false>
  /**
   * `turnSeconds`: how long one Telegram turn may run before it is stopped and the owner is told
   * what already ran (#194). `memoryTokens`: the most the facts recalled from memory may add to a
   * message, in tokens estimated as characters ÷ 4 (#153); 0 turns recall off.
   */
  limits: { asksPerDay: number; memoryTurns: number; turnSeconds: number; memoryTokens: number }
  /**
   * The chat model for a plain message, the one a message escalates to (#139), and the effort
   * and length both run with. Effort is always sent: Haiku 5.5's API default is `medium`.
   */
  model: { chat: AiModel; escalation: AiModel; effort: AiEffort; maxTokens: number }
  /** When a message runs on the escalation model instead of the chat model (route.ts). */
  escalation: {
    on: boolean
    /** Words or phrases that ask for analysis, matched as whole words in any case. */
    words: string[]
    /** A message longer than this many characters escalates. */
    longChars: number
    /** A follow-up within minutes of an escalated turn stays on its model. */
    sticky: boolean
  }
  /** Send the profile's "about me" text with every message. */
  aboutMe: boolean
  /**
   * The owner has turned "about me" into pinned facts (#152, ADR-0076): the system prompt no
   * longer carries the text (recall sends the pinned facts), and `ctx.ai({ aboutOwner })` sends
   * the owner's name and the pinned general facts instead. False: "about me" works as before.
   */
  aboutMeConverted: boolean
}

export const LIMITS = {
  asksPerDay: { min: 1, max: 500, default: 50 },
  memoryTurns: { min: 0, max: 20, default: 6 },
  memoryTokens: { min: 0, max: 2000, default: 600 },
  turnSeconds: { min: 15, max: 600, default: 120 },
  maxTokens: { min: 1024, max: 16_000, default: 4096 },
  longChars: { min: 50, max: 4000, default: 600 },
} as const

export const MAX_WORDS = 30
export const MAX_WORD_LEN = 40

/** Haiku 5.5 for a plain message, Sonnet 5.5 when one needs more, both at low effort (#139). */
export const DEFAULT_MODEL: AssistantSettings['model'] = {
  chat: 'claude-haiku-5-5',
  escalation: 'claude-sonnet-5-5',
  effort: 'low',
  maxTokens: LIMITS.maxTokens.default,
}

export const DEFAULT_ESCALATION: AssistantSettings['escalation'] = {
  on: true,
  words: [
    'why',
    'compare',
    'trend',
    'pattern',
    'analyse',
    'analyze',
    'insight',
    'advice',
    'should I',
  ],
  longChars: LIMITS.longChars.default,
  sticky: true,
}

/** Analysis words, one line each, deduplicated in any case and capped. */
function cleanWords(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [...DEFAULT_ESCALATION.words]
  const seen = new Set<string>()
  const words: string[] = []
  for (const w of raw) {
    const word = lineOf(w).slice(0, MAX_WORD_LEN)
    if (word === '' || seen.has(word.toLowerCase())) continue
    seen.add(word.toLowerCase())
    words.push(word)
  }
  return words.slice(0, MAX_WORDS)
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
    text: 'Write for a chat: plain and brief, one to three short sentences or a short bullet list, no headers or tables. **Bold** is fine sparingly.',
  },
]

/**
 * Built-in rules whose text changed since a home saved them (#144: door-neutral), by id: a saved
 * one still word for word as shipped reads as the new text; one the owner edited stays theirs.
 */
const OLD_DEFAULT_TEXT: Readonly<Record<string, string>> = {
  'default-2':
    'Write for a Telegram chat: plain and brief, one to three short sentences or a short bullet list, no headers or tables. **Bold** is fine sparingly.',
}

/** A rule's text, the built-in one's new wording when it is still as shipped. */
function ruleText(id: string, from: RuleSource, text: string): string {
  if (from !== 'default' || OLD_DEFAULT_TEXT[id] !== text) return text
  return DEFAULT_RULES.find((r) => r.id === id)?.text ?? text
}

const RULE_ID = /^[\w-]{1,40}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/

/** A stored value on one line: a string or a number squashed, anything else "". */
const lineOf = (s: unknown): string =>
  squash(typeof s === 'string' ? s : typeof s === 'number' ? String(s) : '')

export const newRuleId = (): string =>
  'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)

/** v0.1's clamp: a number in range, or the default when it isn't a number at all. */
function clampOr(v: unknown, lo: number, hi: number, d: number): number {
  const n = Number(v)
  return Number.isFinite(n) ? clamp(n, lo, hi) : d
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
      const from = oneOf(RULE_SOURCES, r.from, 'hub')
      return {
        id,
        text: ruleText(id, from, lineOf(r.text).slice(0, MAX_RULE_LEN)),
        on: r.on !== false,
        from,
        added: DAY.test(str(r.added)) ? str(r.added) : today,
      }
    })
    .filter((r) => r.text !== '')
    .slice(0, MAX_RULES)
  const limits = obj(s.limits)
  const model = obj(s.model)
  const escalation = obj(s.escalation)
  const brief = obj(s.brief)
  const { asksPerDay, memoryTurns, turnSeconds, memoryTokens, maxTokens, longChars } = LIMITS
  return {
    name: lineOf(s.name).slice(0, MAX_NAME_LEN) || DEFAULT_NAME,
    voice: lineOf(s.voice).slice(0, MAX_VOICE_LEN),
    coach: { tone: oneOf(COACH_TONES, obj(s.coach).tone, DEFAULT_TONE) },
    brief: {
      on: brief.on === true,
      day: oneOf(BRIEF_DAYS, brief.day, DEFAULT_BRIEF.day),
      at: CLOCK.test(str(brief.at)) ? str(brief.at) : DEFAULT_BRIEF.at,
    },
    rules,
    tools: Object.fromEntries(
      Object.entries(obj(s.tools))
        .filter(([k, v]) => QUALIFIED_NAME.test(k) && v === false)
        .map(([k]) => [k, false as const]),
    ),
    limits: {
      asksPerDay: Math.round(
        clampOr(limits.asksPerDay, asksPerDay.min, asksPerDay.max, asksPerDay.default),
      ),
      memoryTurns: Math.round(
        clampOr(limits.memoryTurns, memoryTurns.min, memoryTurns.max, memoryTurns.default),
      ),
      turnSeconds: Math.round(
        clampOr(limits.turnSeconds, turnSeconds.min, turnSeconds.max, turnSeconds.default),
      ),
      // A row from before recall (#153) has none: the default.
      memoryTokens: Math.round(
        clampOr(limits.memoryTokens, memoryTokens.min, memoryTokens.max, memoryTokens.default),
      ),
    },
    model: {
      chat: oneOf(AI_MODELS, model.chat, DEFAULT_MODEL.chat),
      // A row from before #139 named one model for every turn: it becomes the escalation model.
      escalation: oneOf(AI_MODELS, model.escalation ?? model.model, DEFAULT_MODEL.escalation),
      effort: oneOf(AI_EFFORTS, model.effort, DEFAULT_MODEL.effort),
      maxTokens: Math.round(
        clampOr(model.maxTokens, maxTokens.min, maxTokens.max, maxTokens.default),
      ),
    },
    escalation: {
      on: escalation.on !== false,
      words: cleanWords(escalation.words),
      longChars: Math.round(
        clampOr(escalation.longChars, longChars.min, longChars.max, longChars.default),
      ),
      sticky: escalation.sticky !== false,
    },
    aboutMe: s.aboutMe === true,
    aboutMeConverted: s.aboutMeConverted === true,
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
    coach: z.strictObject({ tone: z.enum(COACH_TONES) }).partial(),
    brief: z
      .strictObject({
        on: z.boolean(),
        day: z.enum(BRIEF_DAYS),
        at: z.string().regex(CLOCK, 'a time is HH:MM'),
      })
      .partial(),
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
        turnSeconds: z.int().min(LIMITS.turnSeconds.min).max(LIMITS.turnSeconds.max),
        memoryTokens: z.int().min(LIMITS.memoryTokens.min).max(LIMITS.memoryTokens.max),
      })
      .partial(),
    model: z
      .strictObject({
        chat: z.enum(AI_MODELS),
        escalation: z.enum(AI_MODELS),
        effort: z.enum(AI_EFFORTS),
        maxTokens: z.int().min(LIMITS.maxTokens.min).max(LIMITS.maxTokens.max),
      })
      .partial(),
    escalation: z
      .strictObject({
        on: z.boolean(),
        words: z.array(oneLineText(1, MAX_WORD_LEN, 'a word')).max(MAX_WORDS),
        longChars: z.int().min(LIMITS.longChars.min).max(LIMITS.longChars.max),
        sticky: z.boolean(),
      })
      .partial(),
    aboutMe: z.boolean(),
    aboutMeConverted: z.boolean(),
  })
  .partial()
export type SettingsPatch = z.output<typeof SettingsPatch>

/**
 * Applies a checked patch: coach, brief, limits, model and escalation field by field, everything
 * else replaced whole.
 */
export function applyPatch(
  s: AssistantSettings,
  patch: SettingsPatch,
  today: string,
): AssistantSettings {
  return cleanSettings(
    {
      ...s,
      ...patch,
      coach: { ...s.coach, ...patch.coach },
      brief: { ...s.brief, ...patch.brief },
      limits: { ...s.limits, ...patch.limits },
      model: { ...s.model, ...patch.model },
      escalation: { ...s.escalation, ...patch.escalation },
    },
    today,
  )
}
