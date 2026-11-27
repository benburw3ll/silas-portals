// Weight's glance view (#388): the 30-day trend, built by the same function the server's `glance`
// hook and the widget's sparkline use, so the scene and the widget can't drift. Widget-safe: no
// Node, no React.
import type { GraphGlance } from '@silas/sdk'
import type { z } from 'zod'
import type { Dashboard } from './contract.ts'

type Data = z.output<typeof Dashboard>

/** Weight's graph view. */
export const WEIGHT_TREND_VIEW = 'trend'
/** Its card (ADR-0032): the Weigh-in and goal tile, which the widget's module draws. */
export const WEIGHT_GOAL_VIEW = 'goal'
/** The days the sparkline and the view cover, today included. */
export const TREND_DAYS = 30

const f1 = (v: number) => v.toFixed(1)
/** `day` less `n` days (YYYY-MM-DD). */
const daysBefore = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10)

/**
 * The last TREND_DAYS days' weigh-ins as points, the latest weight as the value and the 30-day
 * change as text ("−1.2 lb in 30 days"), or "--" and "" without them.
 */
export function weightTrend(data: Data): GraphGlance {
  const from = daysBefore(data.today, TREND_DAYS - 1)
  const points = data.series
    .filter((p) => p.date >= from && p.date <= data.today)
    .map((p) => ({ at: p.date, value: p.weight }))
  const value = data.current === null ? '--' : `${f1(data.current.weight)} ${data.unit}`
  const d = data.change30?.delta
  const sign = d === undefined ? '' : d > 0.05 ? '+' : d < -0.05 ? '−' : ''
  const change = d === undefined ? '' : `${sign}${f1(Math.abs(d))} ${data.unit} in 30 days`
  return { points, value, change }
}
