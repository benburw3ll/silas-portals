// Which model answers a message (#139, ADR-0023): the chat model (Haiku 5.5) for a plain one, the
// escalation model (Sonnet 5.5) when a signal says it needs more. Deterministic: no AI call
// decides. It is picked once per message, before the first round, and kept for every round, since
// thinking blocks and prompt caches belong to one model. A retry (shouldRetry) is the one way a
// message runs again on the escalation model. Escalation never bypasses the caps: every call,
// the retry included, is reserved against them by the AI service like any other.
import type { AiModel } from '@silas/sdk'
import { TOOL_ROUNDS, type TurnResult } from './loop.ts'
import type { AssistantSettings } from './settings.ts'

/** Why a message runs on the model it does. `plain` is the chat model. */
export const ROUTE_REASONS = [
  'plain',
  'explicit',
  'analysis',
  'long',
  'portals',
  'sticky',
  'retry',
] as const
export type RouteReason = (typeof ROUTE_REASONS)[number]

export interface Route {
  model: AiModel
  reason: RouteReason
}

/** A follow-up this soon after an escalated turn stays on its model and its cache. */
export const STICKY_MS = 10 * 60_000
/** This many portals picked for a message (#140) escalate it. */
export const MANY_PORTALS = 3

/** The model a chat's last counted turn ran on, and when it ended. */
export interface LastRoute {
  model: AiModel
  at: Date
}

export interface RouteInput {
  /** What the owner typed (not the quoted message, not the time line). */
  text: string
  settings: Pick<AssistantSettings, 'model' | 'escalation'>
  /** A model the owner picked for this message: /think, or the hub's "Try it". */
  explicit?: AiModel | null
  /** How many portals #140 picked for the message; null until #140 says. */
  portals?: number | null
  /** Low-budget mode (#141) switches every signal but the explicit one off. */
  lowBudget?: boolean
  /** This chat's last turn, for stickiness. */
  last?: LastRoute | null
  now: Date
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** One owner word or phrase, as a whole word in any case; a plural `s` is allowed. */
const wordPattern = (word: string): RegExp =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])${word.trim().split(/\s+/).map(escape).join('\\s+')}s?(?![\\p{L}\\p{N}])`,
    'iu',
  )

export const hasAnalysisWord = (text: string, words: readonly string[]): boolean =>
  words.some((w) => w.trim() !== '' && wordPattern(w).test(text))

/** The model for one message, and why. */
export function routeTurn(input: RouteInput): Route {
  const { settings, now } = input
  const { chat, escalation: up } = settings.model
  if (input.explicit != null) return { model: input.explicit, reason: 'explicit' }
  const esc = settings.escalation
  if (!esc.on || input.lowBudget === true) return { model: chat, reason: 'plain' }
  if (hasAnalysisWord(input.text, esc.words)) return { model: up, reason: 'analysis' }
  if (input.text.length > esc.longChars) return { model: up, reason: 'long' }
  if (input.portals != null && input.portals >= MANY_PORTALS)
    return { model: up, reason: 'portals' }
  const last = input.last ?? null
  if (esc.sticky && last !== null && last.model !== chat) {
    const ago = now.getTime() - last.at.getTime()
    if (ago >= 0 && ago < STICKY_MS) return { model: last.model, reason: 'sticky' }
  }
  return { model: chat, reason: 'plain' }
}

/**
 * Whether a turn's model is kept for stickiness: only after a real signal (analysis words, a long
 * message, many portals, a retry, or /think). A sticky turn never renews its own window, and a
 * model picked by hand for one message ("Try it") doesn't carry over, so a follow-up chain lasts
 * at most `STICKY_MS` from the last real signal.
 */
export const startsSticky = (route: Route, picked: boolean): boolean =>
  route.reason !== 'plain' && route.reason !== 'sticky' && !(route.reason === 'explicit' && picked)

/**
 * Whether a chat-model turn runs once more on the escalation model: it was refused, cut short,
 * or used every tool round before answering, and no write went through. A write that is done,
 * or may be (`unsure`), keeps the answer as it is, so no write ever runs twice.
 */
export function shouldRetry(
  route: Route,
  result: TurnResult,
  settings: Pick<AssistantSettings, 'model' | 'escalation'>,
  lowBudget = false,
): boolean {
  const { chat, escalation } = settings.model
  if (route.reason !== 'plain' || route.model !== chat || escalation === chat) return false
  if (!settings.escalation.on || lowBudget) return false
  const weak =
    result.stop === 'refused' ||
    result.stop === 'cut-short' ||
    (result.stop === 'answered' && result.rounds > TOOL_ROUNDS)
  return weak && !result.ran.some((r) => r.writes && r.outcome !== 'failed')
}
