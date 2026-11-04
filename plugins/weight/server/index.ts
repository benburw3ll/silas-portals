// Weight on the server (a port of v0.1's weight widget, ADR-0012).
// - Shadow mode: v0.1 still owns `Documents\Weight\weight-log.csv`. weight.import re-reads it
//   every 5 minutes (and before each read) from ctx.legacyDocuments, mirrors it into
//   weight_entries, and checks parity: the file rendered from the table against v0.1's bytes.
// - Write mode (after the cutover): weight.log saves weigh-ins into the database, which is the
//   only copy (ADR-0013). Only if the owner set export folders is the log also written there in
//   v0.1's format, after each log and nightly; `cli plugins export weight <folder>` writes it
//   once, for a rollback.
// Logs carry counts and states only, never weights.
import {
  ActionError,
  defineJob,
  definePlugin,
  implement,
  type PluginContext,
} from '@widgetbutler/sdk'
import { asc } from 'drizzle-orm'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { z } from 'zod'
import { dashboard, history, log, updated, type Parity } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { compareLog, LOG_FILE, parseLog, renderLog, type WeightRow } from './csv.ts'
import { entries } from './schema.ts'
import * as stats from './stats.ts'

const MIN_LBS = 50
const MAX_LBS = 700
const CHUNK = 500

/** "2026-11-03T07:12:34.567-06:00": local time in the zone, as v0.1's hub writes logged_at. */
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

/** One of v0.1's files in its Documents folder, or null when it isn't there (shadow imports). */
async function readLegacy(ctx: PluginContext, ...parts: string[]): Promise<Uint8Array | null> {
  if (ctx.legacyDocuments === null) return null
  try {
    return new Uint8Array(await readFile(join(ctx.legacyDocuments, ...parts)))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

const utcOf = (text: string): string | null => {
  const t = Date.parse(text)
  return Number.isNaN(t) ? null : new Date(t).toISOString()
}

export function weightPlugin() {
  // Per core process: the last v0.1 file imported, and how it compared.
  let lastHash: string | null = null
  let parity: z.input<typeof Parity> | null = null

  const unitOf = (ctx: PluginContext) => ctx.owner().units.weight

  function readRows(ctx: PluginContext): WeightRow[] {
    return ctx.db
      .select()
      .from(entries)
      .orderBy(asc(entries.day))
      .all()
      .map((r) => ({ day: r.day, lbs: r.lbs, loggedAt: r.loggedAtText }))
  }

  const loggedAtUtc = (ctx: PluginContext) => {
    const utc = new Map(
      ctx.db
        .select({ day: entries.day, at: entries.loggedAt })
        .from(entries)
        .all()
        .map((r) => [r.day, r.at]),
    )
    return (row: WeightRow) => utc.get(row.day) ?? null
  }

  function replaceAll(ctx: PluginContext, rows: readonly WeightRow[]) {
    ctx.db.transaction((tx) => {
      tx.delete(entries).run()
      for (let i = 0; i < rows.length; i += CHUNK) {
        const chunk = rows.slice(i, i + CHUNK).map((r) => ({
          day: r.day,
          lbs: r.lbs,
          loggedAt: utcOf(r.loggedAt),
          loggedAtText: r.loggedAt,
        }))
        if (chunk.length > 0) tx.insert(entries).values(chunk).run()
      }
    })
  }

  const same = (a: readonly WeightRow[], b: readonly WeightRow[]) =>
    a.length === b.length &&
    a.every((r, i) => r.day === b[i]?.day && r.lbs === b[i].lbs && r.loggedAt === b[i].loggedAt)

  /** Shadow mode: mirror v0.1's file into the table, if it changed, and check parity. */
  async function importShadow(ctx: PluginContext): Promise<void> {
    const bytes = await readLegacy(ctx, 'Weight', LOG_FILE)
    const hash = bytes === null ? 'missing' : createHash('sha256').update(bytes).digest('hex')
    if (hash === lastHash) return
    // Keep a BOM in the text, so parity sees it as v0.1's file has it.
    const text = bytes === null ? '' : new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
    const rows = parseLog(text)
    const changed = !same(readRows(ctx), rows)
    if (changed) replaceAll(ctx, rows)
    lastHash = hash
    const cmp = compareLog(text, rows)
    parity = {
      state: bytes === null ? 'missing' : cmp.same ? 'match' : 'differs',
      days: bytes === null ? [] : cmp.days,
      checkedAt: ctx.now().toISOString(),
    }
    ctx.log.info(
      { rows: rows.length, changed, parity: parity.state, differing: parity.days.length },
      'imported v0.1 weight log',
    )
    if (changed) ctx.emit(updated, { at: ctx.now().toISOString(), count: rows.length })
  }

  /** Write mode: the file in every export folder, in v0.1's format. */
  async function exportLog(ctx: PluginContext): Promise<void> {
    const results = await ctx.exports.write(LOG_FILE, renderLog(readRows(ctx)))
    const failed = results.filter((r) => r.status === 'failed')
    const log = failed.length > 0 ? ctx.log.warn.bind(ctx.log) : ctx.log.info.bind(ctx.log)
    log({ results: results.map((r) => `${String(r.folder)}:${r.status}`) }, 'exported weight log')
  }

  const fresh = async (ctx: PluginContext) => {
    if (ctx.mode() === 'shadow') await importShadow(ctx)
  }

  return definePlugin({
    manifest,
    actions: [
      implement(history, async ({ from, to }, ctx) => {
        await fresh(ctx)
        return stats.history(readRows(ctx), { from, to, today: ctx.dayOf(), unit: unitOf(ctx) })
      }),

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
        const rows = readRows(ctx)
        const prev = rows.find((r) => r.day === day)
        const now = ctx.now()
        const loggedAt = localIso(now, ctx.owner().timeZone)
        ctx.db
          .insert(entries)
          .values({ day, lbs, loggedAt: now.toISOString(), loggedAtText: loggedAt })
          .onConflictDoUpdate({
            target: entries.day,
            set: { lbs, loggedAt: now.toISOString(), loggedAtText: loggedAt },
          })
          .run()
        ctx.log.info({ replaced: prev !== undefined }, 'weigh-in saved')
        await exportLog(ctx)
        ctx.emit(updated, {
          at: now.toISOString(),
          count: rows.length + (prev === undefined ? 1 : 0),
        })
        return {
          unit,
          saved: { date: day, weight: stats.toUnit(lbs, unit) },
          ...(prev === undefined ? {} : { replaced: stats.toUnit(prev.lbs, unit) }),
        }
      }),

      implement(dashboard, async (_input, ctx) => {
        await fresh(ctx)
        const mode = ctx.mode()
        return {
          ...stats.dashboard(readRows(ctx), {
            today: ctx.dayOf(),
            unit: unitOf(ctx),
            loggedAtUtc: loggedAtUtc(ctx),
          }),
          mode,
          parity: mode === 'shadow' ? parity : null,
          updatedAt: ctx.now().toISOString(),
        }
      }),
    ],
    events: [updated],
    jobs: [
      defineJob({
        name: 'weight.import',
        description: "Re-imports v0.1's weight log and checks parity (shadow mode only).",
        schedule: '*/5 * * * *',
        catchUp: false,
        mode: 'shadow',
        run: importShadow,
      }),
      defineJob({
        name: 'weight.export',
        description:
          "Writes the weight log in v0.1's format to the owner's export folders, if any (after cutover).",
        schedule: '45 3 * * *',
        mode: 'write',
        run: exportLog,
      }),
    ],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default weightPlugin()
