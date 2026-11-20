// Weight on the server. weight.log saves weigh-ins into the database, which is the only copy
// (ADR-0013). Only if the owner set export folders is the log also written there, in v0.1's
// CSV format, after each log and nightly. Logs carry counts and states only, never weights.
import {
  ActionError,
  defineJob,
  definePlugin,
  implement,
  READY,
  type PluginContext,
} from '@silas/sdk'
import { asc } from 'drizzle-orm'
import { dashboard, history, log, logged, updated } from '../contract.ts'
import { WEIGHT_TREND_VIEW, weightTrend } from '../glance.ts'
import { manifest } from '../manifest.ts'
import { active, dailyLine, met } from './daily.ts'
import { LOG_FILE, renderLog, type WeightRow } from './csv.ts'
import { entries } from './schema.ts'
import * as stats from './stats.ts'

const MIN_LBS = 50
const MAX_LBS = 700

/** "2026-11-03T07:12:34.567+01:00": local time in the zone, as v0.1's hub writes logged_at. */
export function localIso(at: Date, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  )
  const local = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`
  const offset = Math.round(
    (Date.parse(`${local}Z`) - Math.floor(at.getTime() / 1000) * 1000) / 60_000,
  )
  const pad = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, '0')
  const ms = String(at.getUTCMilliseconds()).padStart(3, '0')
  return `${local}.${ms}${offset < 0 ? '-' : '+'}${pad(offset / 60)}:${pad(offset % 60)}`
}

export function weightPlugin() {
  const unitOf = (ctx: PluginContext) => ctx.owner().units.weight

  async function readRows(ctx: PluginContext): Promise<WeightRow[]> {
    const rows = await ctx.db.select().from(entries).orderBy(asc(entries.day))
    return rows.map((r) => ({ day: r.day, lbs: r.lbs, loggedAt: r.loggedAtText }))
  }

  const loggedAtUtc = async (ctx: PluginContext) => {
    const rows = await ctx.db.select({ day: entries.day, at: entries.loggedAt }).from(entries)
    const utc = new Map(rows.map((r) => [r.day, r.at]))
    return (row: WeightRow) => utc.get(row.day) ?? null
  }

  /** The file in every export folder, in v0.1's format. */
  async function exportLog(ctx: PluginContext): Promise<void> {
    const results = await ctx.exports.write(LOG_FILE, renderLog(await readRows(ctx)))
    const failed = results.filter((r) => r.status === 'failed')
    const log = failed.length > 0 ? ctx.log.warn.bind(ctx.log) : ctx.log.info.bind(ctx.log)
    log({ results: results.map((r) => `${String(r.folder)}:${r.status}`) }, 'exported weight log')
  }

  async function dashboardOf(ctx: PluginContext) {
    return {
      ...stats.dashboard(await readRows(ctx), {
        today: ctx.dayOf(),
        unit: unitOf(ctx),
        loggedAtUtc: await loggedAtUtc(ctx),
      }),
      updatedAt: ctx.now().toISOString(),
    }
  }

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
        stats.history(await readRows(ctx), { from, to, today: ctx.dayOf(), unit: unitOf(ctx) }),
      ),

      implement(log, async ({ weight, date }, ctx) => {
        const unit = unitOf(ctx)
        const lbs = stats.toLbs(weight, unit)
        if (!(lbs >= MIN_LBS && lbs <= MAX_LBS)) {
          const range =
            unit === 'lb'
              ? '50 and 700 lbs'
              : `${stats.toUnit(MIN_LBS, 'kg').toFixed(1)} and ${stats.toUnit(MAX_LBS, 'kg').toFixed(1)} kg`
          throw new ActionError('out_of_range', `Weight must be between ${range}`)
        }
        const today = ctx.dayOf()
        const day = date ?? today
        if (day > today) {
          throw new ActionError('future_date', 'Date must be YYYY-MM-DD and not in the future')
        }
        const rows = await readRows(ctx)
        const prev = rows.find((r) => r.day === day)
        const now = ctx.now()
        const loggedAt = localIso(now, ctx.owner().timeZone)
        await ctx.db
          .insert(entries)
          .values({ day, lbs, loggedAt: now.toISOString(), loggedAtText: loggedAt })
          .onConflictDoUpdate({
            target: entries.day,
            set: { lbs, loggedAt: now.toISOString(), loggedAtText: loggedAt },
          })
        ctx.log.info({ replaced: prev !== undefined }, 'weigh-in saved')
        await exportLog(ctx)
        ctx.emit(updated, {
          at: now.toISOString(),
          count: rows.length + (prev === undefined ? 1 : 0),
        })
        ctx.emit(logged, { day, replaced: prev !== undefined, at: now.toISOString() })
        return {
          unit,
          saved: { date: day, weight: stats.toUnit(lbs, unit) },
          ...(prev === undefined ? {} : { replaced: stats.toUnit(prev.lbs, unit) }),
        }
      }),

      implement(dashboard, async (_input, ctx) => await dashboardOf(ctx)),
    ],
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
