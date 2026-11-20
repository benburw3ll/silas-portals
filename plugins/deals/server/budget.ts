// The AI budget for hunts (finance lane): what each plan costs at most, and whether it fits in
// what the home's caps leave today. Read only: the caps are the owner's (AGENTS.md rule 3).
import type { AiModel, AiUsageStatus } from '@silas/sdk'
import type { Budget, Depth } from '../contract.ts'
import { formatMoney } from './money.ts'
import { anglesFor, PLANS } from './plan.ts'

interface Rate {
  /** US dollars per million input tokens. */
  input: number
  /** US dollars per million output tokens. */
  output: number
}

/**
 * Per million tokens, for estimates only. Core's apps/core/src/ai/pricing.ts is the source of
 * truth and prices every call (plugins can't import core): keep these in step with it.
 */
const RATES: Readonly<Record<AiModel, Rate & { long?: Rate & { above: number } }>> = {
  'claude-haiku-5-5': {
    input: 0.1,
    output: 0.5,
    long: { above: 100_000, input: 0.5, output: 2.5 },
  },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-opus-5-5': { input: 4, output: 20 },
}

/** Web search's fee, an estimate: core reserves and records the real cost of every call. */
const SEARCH_USD = 0.01
/** About what one search's results (or one opened page) add to the context. */
const STEP_TOKENS = 8_000
/** The instructions and the ask, read again on each step. */
const PROMPT_TOKENS = 1_000

/** One call's cost at most. The long-context rate applies when the call's prompt runs past it. */
const callUsd = (model: AiModel, prompt: number, output: number): number => {
  const price = RATES[model]
  const r = price.long !== undefined && prompt > price.long.above ? price.long : price
  return (prompt * r.input + output * r.output) / 1e6
}

/**
 * The most a hunt of this depth can cost, in US dollars, search fees included. Each angle is one
 * call with web tools: every search or opened page is a step, and each step reads all that came
 * before, so its prompt grows by STEP_TOKENS a step. Then one call turns the findings into offers.
 */
export const huntCeilingUsd = (depth: Depth, generics: boolean): number => {
  const plan = PLANS[depth]
  const angles = anglesFor(depth, generics).length
  const steps = plan.searches + plan.fetches
  let prompt = 0
  for (let k = 0; k <= steps; k++) prompt += PROMPT_TOKENS + k * STEP_TOKENS
  const angle = plan.searches * SEARCH_USD + callUsd(plan.model, prompt, plan.maxTokens)
  const structure = callUsd(
    plan.structureModel,
    PROMPT_TOKENS + angles * plan.maxTokens,
    plan.structureMaxTokens,
  )
  return angles * angle + structure
}

/** The most reading one receipt or one product photo can cost. */
export const RECEIPT_CEILING_USD = 0.02
export const IDENTIFY_CEILING_USD = 0.01

const SOURCE = 'core:deals'

type Cap = 'day' | 'portal' | 'month' | 'total'

/** What each cap leaves, in US dollars, never below 0. */
const room = (usage: AiUsageStatus): Record<Cap, number> => {
  const { caps } = usage
  const mine = Math.max(0, usage.todayBySource[SOURCE] ?? 0)
  const left = (cap: number, spent: number): number => Math.max(0, cap - spent)
  return {
    day: left(caps.dailyUsd, usage.today),
    portal: left(caps.callerDailyUsd, mine),
    month: left(caps.monthlyUsd, usage.month),
    total: caps.totalUsd === null ? Infinity : left(caps.totalUsd, usage.total),
  }
}

/** The cap that leaves the least. */
const tightest = (r: Record<Cap, number>): Cap =>
  (Object.keys(r) as Cap[]).reduce((a, b) => (r[b] < r[a] ? b : a))

const round6 = (usd: number): number => Math.round(usd * 1e6) / 1e6

/** What Deals spent today and has left, from ctx.ai.usage(). */
export const budgetOf = (usage: AiUsageStatus): Budget => {
  const r = room(usage)
  const leftUsd = round6(r[tightest(r)])
  return {
    todayUsd: round6(Math.max(0, usage.todayBySource[SOURCE] ?? 0)),
    leftUsd,
    quickHuntsLeft: Math.floor(leftUsd / huntCeilingUsd('quick', true)),
  }
}

/** Dollars for a sentence; `up` for a cost, so it never reads less than it may be. */
const dollars = (amount: number, up: boolean): string =>
  formatMoney({
    minor: Math.max(0, up ? Math.ceil(amount * 100) : Math.floor(amount * 100)),
    currency: 'USD',
  })

/** Each cap's budget in words, and when it has room again (null: only the owner can change). */
const CAPS: Readonly<Record<Cap, { budget: string; until: string | null }>> = {
  portal: { budget: "today's AI budget for Deals", until: 'tomorrow' },
  day: { budget: "today's AI budget", until: 'tomorrow' },
  month: { budget: "this month's AI budget", until: 'next month' },
  total: { budget: "the AI budget's total", until: null },
}

const sentence = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

/**
 * Whether a call of `cost` US dollars fits now. A hunt the portal starts by itself (the sweep)
 * keeps half of the portal's day for the owner's own asks. The reason is a sentence the owner
 * reads, such as "Today's AI budget for Deals is spent, so this waits for tomorrow."
 */
export const fits = (
  usage: AiUsageStatus,
  cost: number,
  opts: { sweep: boolean },
): { ok: true } | { ok: false; reason: string } => {
  const keep = opts.sweep ? usage.caps.callerDailyUsd / 2 : 0
  const r = room(usage)
  const cap = tightest(r)
  const left = r[cap] - keep
  if (cost <= left) return { ok: true }

  const most = Math.min(usage.caps.callerDailyUsd, usage.caps.dailyUsd) - keep
  if (cost > most) {
    return {
      ok: false,
      reason: `This could cost up to ${dollars(cost, true)}, more than Deals may spend on it in a day (${dollars(most, false)}), so it can't run.`,
    }
  }
  const { budget, until } = CAPS[cap]
  const then = until === null ? "so this can't run" : `so this waits for ${until}`
  if (opts.sweep && r[cap] > 0) {
    return {
      ok: false,
      reason: `Deals keeps half of its day for your own asks and has ${dollars(left, false)} left for hunts it starts itself, ${then}.`,
    }
  }
  if (r[cap] > 0) {
    return {
      ok: false,
      reason: `${sentence(budget)} has ${dollars(left, false)} left, not enough for this, ${then}.`,
    }
  }
  return { ok: false, reason: `${sentence(budget)} is spent, ${then}.` }
}
