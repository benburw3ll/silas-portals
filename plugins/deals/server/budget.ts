// The AI budget for hunts (finance lane): what each plan costs at most, and whether it fits in
// what the home's caps leave today. Read only: the caps are the owner's (AGENTS.md rule 3), and
// the prices are core's (ADR-0008), asked for with ctx.ai.estimateUsd (#1153).
import type { AiEstimate, AiUsageStatus, PluginAi } from '@silas/sdk'
import type { Budget, Depth } from '../contract.ts'
import { STRUCTURE_SCHEMA_CHARS } from './hunt.ts'
import { formatMoney } from './money.ts'
import { anglesFor, PLANS } from './plan.ts'
import { CORE_MARGIN, countedTokens, PROMPT_TOKENS, SOURCES_CHARS } from './prompts.ts'

/** What prices a hunt: core's estimate (ctx.ai). */
export type Estimator = Pick<PluginAi, 'estimateUsd'>

/** What one search's results (or one opened page) add to the context at most, as core takes it. */
const STEP_TOKENS = 8_000

/**
 * A call with web tools at most: every search or opened page is a step, and each step reads all
 * that came before, so its prompt grows by STEP_TOKENS a step, and what Claude wrote so far is
 * read again (core's worst case, pricing.ts `worstCaseWebUsage`). `prompt` is the call's own,
 * by core's count: prompts.ts keeps every hunt call's at most PROMPT_TOKENS (#1167).
 */
export const webPrompt = (steps: number, maxTokens: number, prompt = PROMPT_TOKENS): number => {
  let total = steps * maxTokens
  for (let k = 0; k <= steps; k++) total += prompt + k * STEP_TOKENS
  return total
}

/**
 * Every call of a hunt of this depth at most, as core's estimate takes it: one per angle, the one
 * that turns the findings into offers, and the page check's one-page calls (#1167).
 */
export const huntCalls = (
  depth: Depth,
  generics: boolean,
): readonly { times: number; estimate: AiEstimate }[] => {
  const plan = PLANS[depth]
  const angles = anglesFor(depth, generics).length
  return [
    {
      times: angles,
      estimate: {
        model: plan.model,
        promptTokens: webPrompt(plan.searches + plan.fetches, plan.maxTokens),
        outputTokens: plan.maxTokens,
        searches: plan.searches,
      },
    },
    {
      times: 1,
      // Its instructions and facts, every angle's notes, the sources and its output format.
      estimate: {
        model: plan.structureModel,
        promptTokens:
          PROMPT_TOKENS +
          angles * Math.ceil(plan.maxTokens * CORE_MARGIN) +
          countedTokens(SOURCES_CHARS, false) +
          countedTokens(STRUCTURE_SCHEMA_CHARS, false),
        outputTokens: plan.structureMaxTokens,
      },
    },
    {
      times: plan.check.pages,
      estimate: {
        model: plan.check.model,
        promptTokens: webPrompt(1, plan.check.maxTokens),
        outputTokens: plan.check.maxTokens,
      },
    },
  ]
}

/** The most a hunt of this depth can cost, in US dollars, search fees included, at core's prices. */
export const huntCeilingUsd = async (
  ai: Estimator,
  depth: Depth,
  generics: boolean,
): Promise<number> => {
  const costs = await Promise.all(
    huntCalls(depth, generics).map(async (c) => c.times * (await ai.estimateUsd(c.estimate))),
  )
  return costs.reduce((a, b) => a + b, 0)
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

/** What Deals spent today and has left, from ctx.ai.usage(), and how many quick hunts fit. */
export const budgetOf = async (usage: AiUsageStatus, ai: Estimator): Promise<Budget> => {
  const r = room(usage)
  const leftUsd = round6(r[tightest(r)])
  const [quickUsd, deepUsd] = await Promise.all([
    huntCeilingUsd(ai, 'quick', true),
    huntCeilingUsd(ai, 'deep', true),
  ])
  return {
    todayUsd: round6(Math.max(0, usage.todayBySource[SOURCE] ?? 0)),
    leftUsd,
    quickHuntsLeft: Math.floor(leftUsd / quickUsd),
    quickUsd: round6(quickUsd),
    deepUsd: round6(deepUsd),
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
 * reads, such as "Today's AI budget for Deals is spent, so this waits for tomorrow." `never`: it
 * costs more than a whole day may, so no wait makes room for it.
 */
export const fits = (
  usage: AiUsageStatus,
  cost: number,
  opts: { sweep: boolean },
): { ok: true } | { ok: false; reason: string; never?: true } => {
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
      never: true,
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
