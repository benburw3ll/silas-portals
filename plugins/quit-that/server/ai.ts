// What Quit That asks Claude, always through ctx.ai (capped and counted as core:quit-that):
// - a habit's benefits of waiting, drafted once when it's added (Sonnet, under 1¢);
// - a fresh take on a check-in, on request or on every check-in when the habit's switch is on
//   (Haiku, a small fraction of a cent).
// The prompts are generic: Claude gets the habit's name and the numbers, never the owner's
// profile. A fresh take that fails or is slow falls back to the saved benefits.
import { ActionError, type AiRequest, type PluginContext } from '@silas/sdk'
import { z } from 'zod'
import { MAX_BENEFITS, type Status } from '../contract.ts'
import { perDay, unitOf, VERDICT_LABEL } from '../shared.ts'
import { factLines, type Facts } from './inspiration.ts'
import type { BenefitRow } from './schema.ts'

/** How long a fresh take may take before the check-in shows the saved benefits instead. */
export const FRESH_TIMEOUT_MS = 10_000

export const DraftReply = z.object({
  benefits: z.array(
    z.object({
      afterMinutes: z.number().int(),
      kind: z.enum(['mental', 'physical']),
      text: z.string(),
    }),
  ),
})

export const DRAFT_SYSTEM = `You help someone quit or cut down on a habit they chose. They name the habit. Write the benefits of waiting longer before the next one, as milestones measured from the moment of their last one. Reply with JSON only: {"benefits":[{"afterMinutes":30,"kind":"mental","text":"..."}]}.
- 8 to 12 milestones, from about 15 minutes up to about 30 days (43200 minutes), mixing "mental" and "physical".
- Each text is one plain sentence under 110 characters, specific to this kind of habit, and honest: only well-established effects. Say "for many people" where it varies. Never invent figures.
- Encouraging, never guilt or scare tactics. No medical advice, no emojis.
- If the habit has no well-known effects, use the general benefits of breaking a habit loop: cravings fading, more control, time and money saved, better focus.`

export function draftRequest(name: string): AiRequest {
  return {
    model: 'claude-sonnet-5-5',
    effort: 'low',
    maxTokens: 1_500,
    system: DRAFT_SYSTEM,
    messages: [{ role: 'user', content: `The habit: ${name}` }],
  }
}

/** Claude's milestones, kept within the contract's limits: sorted, deduplicated, trimmed. */
export function cleanBenefits(list: z.output<typeof DraftReply>['benefits']): BenefitRow[] {
  const seen = new Set<string>()
  return list
    .map((b) => ({
      afterMinutes: Math.min(525_600, Math.max(1, Math.round(b.afterMinutes))),
      kind: b.kind,
      text: b.text.trim().replace(/\s+/g, ' ').slice(0, 200),
    }))
    .filter((b) => {
      const key = b.text.toLowerCase()
      if (b.text === '' || seen.has(key)) return false
      seen.add(key)
      return true
    })
    .sort((a, b) => a.afterMinutes - b.afterMinutes)
    .slice(0, MAX_BENEFITS)
}

export const FRESH_SYSTEM = `You are a short, honest check-in coach for someone cutting down on a habit they named. They are deciding, right now, whether to have one. You get their numbers for today. Reply in plain text, at most 4 short lines:
- first, a one-line honest read of where they stand today, using the numbers;
- then two or three concrete mental or physical benefits of waiting longer right now, tied to how long it has been since their last one.
Speak to them as "you". Warm and direct: no guilt, no lecturing, no medical advice, no emojis, no headings.
Build the take from these numbers, never a general quote, and use no figure that is not given.`

export function freshRequest(s: z.output<typeof Status>, facts: Facts): AiRequest {
  const { plan } = s
  // In amount mode the numbers are the day's total, in the habit's unit.
  const unit = unitOf(s)
  const limit =
    plan.phase === 'tracking'
      ? 'none (they track it only, with no limit)'
      : plan.phase === 'measuring'
        ? 'none yet (measuring their usual amount this week)'
        : `${String(plan.limit ?? 0)}${unit}`
  const lines = [
    `Habit: ${s.name}`,
    `Today so far: ${perDay(s.total)}${unit}; today's limit: ${limit}`,
    // A habit tracked only has no verdict (#1357): its reason instead.
    s.verdict === null
      ? `Where they stand: ${s.reason}`
      : `Verdict: ${VERDICT_LABEL[s.verdict]} (${s.reason})`,
    ...(s.minutesSinceLast === null ? ['Since the last one: nothing logged yet'] : []),
    `Urges waited out today: ${String(s.waited)}`,
    // The same facts the check-in's inspiring line is built from (#446).
    ...factLines(facts, unit),
  ]
  return {
    model: 'claude-haiku-5-5',
    effort: 'low',
    maxTokens: 500,
    system: FRESH_SYSTEM,
    messages: [{ role: 'user', content: lines.join('\n') }],
  }
}

class TooSlow extends Error {}

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new TooSlow())
    }, ms)
  })
  return Promise.race([promise, late]).finally(() => {
    clearTimeout(timer)
  })
}

/** A fresh take on the check-in, or a note saying why there is none. Never throws. */
export async function freshTakeFor(
  ctx: PluginContext,
  s: z.output<typeof Status> & { facts: Facts },
  timeoutMs = FRESH_TIMEOUT_MS,
): Promise<{ text: string | null; note: string | null }> {
  const saved = 'here are your saved benefits instead.'
  try {
    const reply = await within(ctx.ai.ask(freshRequest(s, s.facts)), timeoutMs)
    const text = reply.text.trim()
    ctx.log.info({ habit: s.habitId, usd: reply.usd, chars: text.length }, 'fresh take')
    if (text === '') return { text: null, note: `The AI had nothing to add, so ${saved}` }
    return { text, note: null }
  } catch (err) {
    if (err instanceof ActionError) {
      ctx.log.info({ habit: s.habitId, code: err.code }, 'fresh take refused')
      return { text: null, note: err.message }
    }
    if (err instanceof TooSlow) {
      ctx.log.warn({ habit: s.habitId, ms: timeoutMs }, 'fresh take too slow')
      return { text: null, note: `The AI took too long, so ${saved}` }
    }
    ctx.log.warn({ err, habit: s.habitId }, 'fresh take failed')
    return { text: null, note: `The AI isn't answering right now, so ${saved}` }
  }
}
