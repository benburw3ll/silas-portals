// Weight on the server. weight.log saves weigh-ins into the database, which is the only copy
// (ADR-0013). Only if the owner set export folders is the log also written there, in v0.1's
// CSV format, after each log and nightly. /weight (#680) saves today's from Telegram through the
// same saveWeighIn, which also rewrites the day on the shared timeline (#105, server/timeline.ts).
// weight.setGoal keeps the goal weight, which the widget and the `goal` card measure the 7-day
// average against. Logs carry counts and states only, never weights.
import { defineJob, definePlugin, implement, READY } from '@silas/sdk'
import { dashboard, history, log, logged, setGoal, todayCheck, updated } from '../contract.ts'
import { WEIGHT_TREND_VIEW, weightTrend } from '../glance.ts'
import { manifest } from '../manifest.ts'
import { active, dailyLine, met } from './daily.ts'
import {
  dashboardOf,
  exportLog,
  goalLine,
  readGoal,
  readRows,
  saveGoal,
  saveWeighIn,
  unitOf,
  weighInLine,
} from './save.ts'
import * as stats from './stats.ts'
import { weightCommand } from './telegram.ts'
import { backfill } from './timeline.ts'

export { localIso } from './save.ts'

export function weightPlugin() {
  return definePlugin({
    manifest,
    knows: { dailyLine, met, active },
    // The 30-day trend (#388), as the widget's sparkline draws it.
    glance: async (viewId, ctx) =>
      viewId === WEIGHT_TREND_VIEW ? weightTrend(await dashboardOf(ctx)) : null,
    // Nothing to connect: it works on an empty home (#206).
    status: () => READY,
    actions: [
      implement(history, async ({ from, to }, ctx) =>
        stats.history(await readRows(ctx), {
          from,
          to,
          today: ctx.dayOf(),
          unit: unitOf(ctx),
          goal: await readGoal(ctx),
        }),
      ),

      // A past day's weigh-in is replaced only with `replace` (#1398); today's without it.
      implement(log, async (input, ctx) => await saveWeighIn(ctx, input), {
        // A held weigh-in in words (#1117): "Log 180.4 lb for today", in the owner's unit.
        describe: async (input, ctx) => await weighInLine(ctx, input),
      }),

      implement(setGoal, async ({ weight }, ctx) => await saveGoal(ctx, { weight }), {
        // A held goal in words: "Set the goal weight to 190 lb", in the owner's unit.
        describe: async (input, ctx) => await goalLine(ctx, input),
      }),

      implement(dashboard, async (_input, ctx) => await dashboardOf(ctx)),

      // A rule's check (#1419): the owner's today has a weigh-in, as the daily summary counts it.
      implement(todayCheck, async (_input, ctx) => ({ logged: await active(ctx.dayOf(), ctx) })),
    ],
    commands: [weightCommand()],
    // Every weigh-in's day on the shared timeline (#105): its weight in kg and its `logged` moment.
    timeline: { backfill },
    events: [updated, logged],
    jobs: [
      defineJob({
        name: 'weight.export',
        description:
          "Writes the weight log in v0.1's format to the owner's export folders, if any.",
        schedule: '45 3 * * *',
        run: exportLog,
      }),
    ],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default weightPlugin()
