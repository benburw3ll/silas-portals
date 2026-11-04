// Gratitude on the server (a port of v0.1's gratitude widget, ADR-0012).
// - Shadow mode: v0.1 still owns `Documents\Gratitude` and its prompts and reflection cache.
//   gratitude.import re-reads them every 5 minutes (and before each read) from
//   ctx.legacyDocuments and ctx.legacyRoot, mirrors them into the tables, and checks parity: the
//   CSV and markdown rendered from the tables against v0.1's bytes. No AI calls and no writes.
// - Write mode (after the cutover): entries, prompts and reflections live in the database, the
//   only copy (ADR-0013); the prompts and the reflection are Claude calls made here. Only if the
//   owner set export folders are v0.1's files also written there; `cli plugins export gratitude
//   <folder>` writes them once, for a rollback.
// Logs carry counts, states and costs, never journal text.
import {
  ActionError,
  defineJob,
  definePlugin,
  implement,
  type PluginContext,
} from '@widgetbutler/sdk'
import { asc, desc, eq, gte } from 'drizzle-orm'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  add,
  entries as entriesAction,
  pastDay,
  reflect,
  Reflection,
  today,
  updated,
  type Parity,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { promptsRequest, PromptsReply, reflectionRequest, ReflectionReply } from './ai.ts'
import {
  appendReflection,
  compareFiles,
  CSV_FILE,
  mdFile,
  parseCsv,
  reflectionFile,
  renderCsv,
  renderMd,
  renderReflection,
  yearsOf,
  type Row,
} from './files.ts'
import {
  addDays,
  DEFAULT_PROMPTS,
  latest,
  reflectionInput,
  slotsOf,
  tidyPrompts,
  tracker,
} from './journal.ts'
import { entries, prompts, reflections } from './schema.ts'
import { localIso, nextDayStart, savedLabel } from './time.ts'

const CHUNK = 300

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
const decode = (b: Uint8Array) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(b)
const utcOf = (text: string): string | null => {
  const t = Date.parse(text)
  return Number.isNaN(t) ? null : new Date(t).toISOString()
}

/** v0.1's data\gratitude-prompts.json and data\reflection-cache.json, as PowerShell writes them. */
const LegacyPrompts = z.object({ days: z.record(z.string(), z.array(z.string())) })
const LegacyReflection = z.object({
  date: z.iso.date(),
  saved_at: z.string(),
  count: z.number().int(),
  reflection: z.object({
    headline: z.string(),
    going_for_you: z.array(z.string()).default([]),
    patterns_to_be_proud_of: z.array(z.string()).default([]),
    suggestions: z.array(z.string()).default([]),
    note: z.string().nullish(),
  }),
})

export function gratitudePlugin(opts: { random?: () => number } = {}) {
  const random = opts.random ?? Math.random
  // Per core process: the v0.1 files last imported, and how they compared.
  let lastHash: string | null = null
  let parity: z.input<typeof Parity> | null = null

  function readRows(ctx: PluginContext): Row[] {
    return ctx.db
      .select()
      .from(entries)
      .orderBy(asc(entries.id))
      .all()
      .map((r) => ({
        day: r.day,
        slot: r.slot,
        text: r.text,
        correction: r.correction,
        savedAt: r.savedAtText,
      }))
  }

  const sameRows = (a: readonly Row[], b: readonly Row[]) =>
    a.length === b.length &&
    a.every((r, i) => {
      const o = b[i]
      return (
        r.day === o?.day &&
        r.slot === o.slot &&
        r.text === o.text &&
        r.correction === o.correction &&
        r.savedAt === o.savedAt
      )
    })

  function replaceRows(ctx: PluginContext, rows: readonly Row[]) {
    ctx.db.transaction((tx) => {
      tx.delete(entries).run()
      for (let i = 0; i < rows.length; i += CHUNK) {
        const chunk = rows.slice(i, i + CHUNK).map((r) => ({
          day: r.day,
          slot: r.slot,
          text: r.text,
          correction: r.correction,
          savedAt: utcOf(r.savedAt),
          savedAtText: r.savedAt,
        }))
        if (chunk.length > 0) tx.insert(entries).values(chunk).run()
      }
    })
  }

  async function legacyJson(
    ctx: PluginContext,
    file: string,
  ): Promise<{ text: string; value: unknown } | null> {
    if (ctx.legacyRoot === null) return null
    try {
      const text = (await readFile(join(ctx.legacyRoot, 'data', file), 'utf8')).replace(
        /^\uFEFF/,
        '',
      )
      return { text, value: JSON.parse(text) as unknown }
    } catch {
      return null
    }
  }

  const promptsFor = (ctx: PluginContext, day: string): string[] | null =>
    ctx.db.select().from(prompts).where(eq(prompts.day, day)).get()?.prompts ?? null

  const latestReflection = (ctx: PluginContext) => {
    const r = ctx.db.select().from(reflections).orderBy(desc(reflections.savedAt)).limit(1).get()
    return r === undefined
      ? null
      : {
          date: r.day,
          savedAt: r.savedAt,
          count: r.count,
          reflection: Reflection.parse(r.reflection),
        }
  }

  /** Shadow mode: mirror v0.1's files into the tables, if any changed, and check parity. */
  async function importShadow(ctx: PluginContext): Promise<void> {
    const csvBytes = await readLegacy(ctx, 'Gratitude', CSV_FILE)
    const csv = csvBytes === null ? '' : decode(csvBytes)
    const rows = parseCsv(csv)
    const md = new Map<string, string | null>()
    for (const y of yearsOf(rows)) {
      const b = await readLegacy(ctx, 'Gratitude', mdFile(y))
      md.set(y, b === null ? null : decode(b))
    }
    const legacyPrompts = await legacyJson(ctx, 'gratitude-prompts.json')
    const legacyCache = await legacyJson(ctx, 'reflection-cache.json')
    const hash = createHash('sha256')
      .update(
        JSON.stringify([csvBytes === null, csv, [...md], legacyPrompts?.text, legacyCache?.text]),
      )
      .digest('hex')
    if (hash === lastHash) return

    let changed = false
    if (!sameRows(readRows(ctx), rows)) {
      replaceRows(ctx, rows)
      changed = true
    }
    const p = LegacyPrompts.safeParse(legacyPrompts?.value)
    if (p.success) {
      for (const [day, list] of Object.entries(p.data.days)) {
        if (list.length !== 3 || JSON.stringify(promptsFor(ctx, day)) === JSON.stringify(list))
          continue
        ctx.db
          .insert(prompts)
          .values({ day, prompts: list })
          .onConflictDoUpdate({ target: prompts.day, set: { prompts: list } })
          .run()
        changed = true
      }
    }
    const c = LegacyReflection.safeParse(legacyCache?.value)
    const cachedAt = c.success ? utcOf(c.data.saved_at) : null
    if (c.success && cachedAt !== null) {
      const { note, ...rest } = c.data.reflection
      const inserted = ctx.db
        .insert(reflections)
        .values({
          day: c.data.date,
          savedAt: cachedAt,
          count: c.data.count,
          model: null,
          reflection: { ...rest, ...(note == null || note === '' ? {} : { note }) },
          source: 'v0.1',
        })
        .onConflictDoNothing()
        .run()
      if (inserted.changes > 0) changed = true
    }

    lastHash = hash
    const cmp = compareFiles({ csv, md }, rows)
    parity = {
      state: csvBytes === null ? 'missing' : cmp.same ? 'match' : 'differs',
      days: csvBytes === null ? [] : cmp.days,
      checkedAt: ctx.now().toISOString(),
    }
    ctx.log.info(
      { rows: rows.length, changed, parity: parity.state, differing: parity.days.length },
      'imported v0.1 gratitude journal',
    )
    if (changed) ctx.emit(updated, { at: ctx.now().toISOString() })
  }

  const fresh = async (ctx: PluginContext) => {
    if (ctx.mode() === 'shadow') await importShadow(ctx)
  }

  const logResults = (
    ctx: PluginContext,
    what: string,
    results: { folder: number; status: string }[],
  ) => {
    const failed = results.some((r) => r.status === 'failed')
    ;(failed ? ctx.log.warn.bind(ctx.log) : ctx.log.info.bind(ctx.log))(
      { file: what, results: results.map((r) => `${String(r.folder)}:${r.status}`) },
      'exported',
    )
  }

  /** Write mode: the CSV and the given years' markdown files, in v0.1's formats. */
  async function exportJournal(ctx: PluginContext, years?: readonly string[]): Promise<void> {
    const rows = readRows(ctx)
    logResults(ctx, 'csv', await ctx.exports.write(CSV_FILE, renderCsv(rows)))
    for (const y of years ?? yearsOf(rows)) {
      logResults(ctx, `md ${y}`, await ctx.exports.write(mdFile(y), renderMd(rows, y)))
    }
  }

  /** Write mode: today's prompts, when they haven't been written yet. */
  async function writePrompts(ctx: PluginContext): Promise<void> {
    const day = ctx.dayOf()
    if (promptsFor(ctx, day) !== null) return
    const recent = ctx.db
      .select()
      .from(prompts)
      .where(gte(prompts.day, addDays(day, -30)))
      .orderBy(desc(prompts.day))
      .limit(30)
      .all()
      .flatMap((r) => r.prompts)
    const reply = await ctx.ai.askJson(PromptsReply, promptsRequest(day, recent))
    const list = tidyPrompts(reply.output.prompts)
    if (list === null) throw new Error('Claude gave the wrong number of prompts')
    ctx.db
      .insert(prompts)
      .values({ day, prompts: list })
      .onConflictDoUpdate({ target: prompts.day, set: { prompts: list } })
      .run()
    ctx.log.info({ usd: reply.usd }, 'prompts written')
    ctx.emit(updated, { at: ctx.now().toISOString() })
  }

  return definePlugin({
    manifest,
    actions: [
      implement(entriesAction, async ({ from, to }, ctx) => {
        await fresh(ctx)
        const t = to ?? ctx.dayOf()
        const f = from ?? addDays(t, -14)
        return {
          range: { from: f, to: t },
          entries: latest(readRows(ctx)).filter((e) => e.date >= f && e.date <= t),
          latestReflection: latestReflection(ctx),
        }
      }),

      implement(add, async ({ text, number }, ctx) => {
        const clean = text.replace(/[\r\n]+/g, ' ').trim()
        if (clean === '') throw new ActionError('empty_entry', 'Empty entry')
        const day = ctx.dayOf()
        const rows = readRows(ctx)
        const have = slotsOf(rows, day)
        const n = number ?? [1, 2, 3].find((i) => have[i - 1] === null)
        if (n === undefined) {
          throw new ActionError(
            'day_full',
            'Today already has all 3 gratitude entries. Pass number 1-3 to replace one.',
          )
        }
        const before = have[n - 1] ?? null
        const now = ctx.now()
        ctx.db
          .insert(entries)
          .values({
            day,
            slot: n,
            text: clean,
            correction: before !== null,
            savedAt: now.toISOString(),
            savedAtText: localIso(now, ctx.owner().timeZone),
          })
          .run()
        ctx.log.info({ slot: n, correction: before !== null }, 'entry saved')
        await exportJournal(ctx, [day.slice(0, 4)])
        ctx.emit(updated, { at: now.toISOString() })
        return {
          saved: { date: day, number: n, text: clean },
          ...(before === null ? {} : { replaced: before }),
        }
      }),

      implement(today, async (_input, ctx) => {
        await fresh(ctx)
        const day = ctx.dayOf()
        const rows = readRows(ctx)
        const written = promptsFor(ctx, day)
        const list = written?.length === 3 ? written : null
        const mode = ctx.mode()
        const shown: [string, string, string] =
          list === null ? DEFAULT_PROMPTS : [list[0] ?? '', list[1] ?? '', list[2] ?? '']
        return {
          mode,
          parity: mode === 'shadow' ? parity : null,
          today: day,
          nextDayAt: nextDayStart(ctx.now(), ctx.owner().timeZone).toISOString(),
          slots: slotsOf(rows, day),
          prompts: shown,
          promptsForToday: list !== null,
          tracker: tracker(rows, day),
          reflection: latestReflection(ctx),
          updatedAt: ctx.now().toISOString(),
        }
      }),

      implement(pastDay, async (_input, ctx) => {
        await fresh(ctx)
        const day = ctx.dayOf()
        const byDay = new Map<string, { date: string; number: number; text: string }[]>()
        for (const e of latest(readRows(ctx))) {
          if (e.date !== day) byDay.set(e.date, [...(byDay.get(e.date) ?? []), e])
        }
        const days = [...byDay.keys()]
        const pick = days[Math.floor(random() * days.length)]
        return { day: pick === undefined ? null : { date: pick, items: byDay.get(pick) ?? [] } }
      }),

      implement(reflect, async (_input, ctx) => {
        const day = ctx.dayOf()
        const input = reflectionInput(readRows(ctx), day)
        if (input.total === 0) {
          throw new ActionError('no_entries', 'Write a first entry, then reflect on it.')
        }
        const previous = latestReflection(ctx)
        const reply = await ctx.ai.askJson(ReflectionReply, reflectionRequest(input, previous))
        const { note, ...lists } = reply.output
        const reflection = { ...lists, ...(note.trim() === '' ? {} : { note }) }
        const now = ctx.now()
        ctx.db
          .insert(reflections)
          .values({
            day,
            savedAt: now.toISOString(),
            count: input.total,
            model: reply.model,
            reflection,
            source: 'core',
          })
          .run()
        const file = reflectionFile(day)
        const md = renderReflection({
          day,
          savedLabel: savedLabel(now, ctx.owner().timeZone),
          count: input.total,
          model: reply.model,
          reflection,
        })
        const existing = await ctx.exports.read(file)
        logResults(
          ctx,
          'reflection',
          await ctx.exports.write(
            file,
            appendReflection(existing === null ? null : decode(existing), md),
          ),
        )
        ctx.log.info(
          { entries: input.entries.length, of: input.total, usd: reply.usd },
          'reflected',
        )
        ctx.emit(updated, { at: now.toISOString() })
        return { date: day, savedAt: now.toISOString(), count: input.total, reflection }
      }),
    ],
    events: [updated],
    jobs: [
      defineJob({
        name: 'gratitude.import',
        description: "Re-imports v0.1's gratitude journal and checks parity (shadow mode only).",
        schedule: '*/5 * * * *',
        catchUp: false,
        mode: 'shadow',
        run: importShadow,
      }),
      defineJob({
        name: 'gratitude.export',
        description:
          "Writes the journal in v0.1's formats to the owner's export folders, if any (after cutover).",
        schedule: '50 3 * * *',
        mode: 'write',
        run: (ctx) => exportJournal(ctx),
      }),
      defineJob({
        name: 'gratitude.prompts',
        description:
          "Has Claude write today's three prompts, if they aren't written yet (after cutover).",
        schedule: '5 0 * * *',
        mode: 'write',
        timeoutMs: 120_000,
        run: writePrompts,
      }),
    ],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default gratitudePlugin()
