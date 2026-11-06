// /usage in Telegram: Claude API spend against the caps, without asking the assistant (and so
// without spending any). It replaces v0.1's /usage, which its hub answered until M8.
import { defineCommand, type AiUsageStatus } from '@silas/sdk'

/** "$0.0123" under a dollar, "$1.84" above, as v0.1 shows spend; caps as they are set ("$5"). */
const spent = (v: number) => `$${v.toFixed(v < 1 ? 4 : 2)}`
const cap = (v: number) => `$${String(v)}`

export function usageText(u: AiUsageStatus): string {
  const { dailyUsd, monthlyUsd, totalUsd, warnPct } = u.caps
  const lines = [
    '**Claude API**',
    `- today ${spent(u.today)} of ${cap(dailyUsd)}, ${String(u.todayCalls)} calls`,
    `- this month ${spent(u.month)} of ${cap(monthlyUsd)}`,
    totalUsd === null
      ? `- in total ${spent(u.total)}`
      : `- in total ${spent(u.total)} of ${cap(totalUsd)}`,
  ]
  const past = (s: number, c: number) => c > 0 && s >= (c * warnPct) / 100
  const near = [
    ...(past(u.today, dailyUsd) ? ['daily'] : []),
    ...(past(u.month, monthlyUsd) ? ['monthly'] : []),
  ]
  if (near.length > 0) {
    lines.push(`⚠️ Past ${String(warnPct)}% of the ${near.join(' and the ')} cap.`)
  }
  const callers = Object.entries(u.todayBySource).sort(([, a], [, b]) => b - a)
  if (callers.length > 0) {
    lines.push(`Today by caller: ${callers.map(([n, v]) => `${n} ${spent(v)}`).join(', ')}`)
  }
  return lines.join('\n')
}

export const usageCommand = defineCommand({
  command: 'usage',
  description: 'AI spend today, this month and in total, against the caps',
  run: async (_arg, ctx) => ({ text: usageText(await ctx.ai.usage()) }),
})
