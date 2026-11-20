// Gratitude on the server. Entries, prompts and reflections live in the database, the only copy
// (ADR-0013); the prompts and the reflection are Claude calls made here. Only if the owner set
// export folders are the journal files also written there, in v0.1's formats.
// Logs carry counts, states and costs, never journal text.
import {
  ActionError,
  defineJob,
  definePlugin,
  implement,
  READY,
  type PluginContext,
} from '@silas/sdk'
import { asc, desc, eq, gte } from 'drizzle-orm'
import {
  add,
  added,
  entries as entriesAction,
  pastDay,
  reflect,
  Reflection,
  today,
  updated,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { active, dailyLine, met } from './daily.ts'
import { promptsRequest, PromptsReply, reflectionRequest, ReflectionReply } from './ai.ts'
import {
  appendReflection,
  CSV_FILE,
  mdFile,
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

const decode = (b: Uint8Array) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(b)

export function gratitudePlugin(opts: { random?: () => number } = {}) {
  const random = opts.random ?? Math.random

  // Saves run one at a time: two at once (the widget and Telegram) would both read the same free
  // slot, and the second would hide the first from the day's slots.
  let saving: Promise<unknown> = Promise.resolve()
  const oneAtATime = <T>(run: () => Promise<T>): Promise<T> => {
    const next = saving.then(run)
    saving = next.catch(() => undefined)
    return next
  }

  async function readRows(ctx: PluginContext): Promise<Row[]> {
    const rows = await ctx.db.select().from(entries).orderBy(asc(entries.id))
    return rows.map((r) => ({
      day: r.day,
      slot: r.slot,
      text: r.text,
      correction: r.correction,
      savedAt: r.savedAtText,
    }))
  }

  const promptsFor = async (ctx: PluginContext, day: string): Promise<string[] | null> =>
    (await ctx.db.select().from(prompts).where(eq(prompts.day, day)))[0]?.prompts ?? null

  const latestReflection = async (ctx: PluginContext) => {
    const [r] = await ctx.db.select().from(reflections).orderBy(desc(reflections.savedAt)).limit(1)
    return r === undefined
      ? null
      : {
          date: r.day,
          savedAt: r.savedAt,
          count: r.count,
          reflection: Reflection.parse(r.reflection),
        }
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

  /** The CSV and the given years' markdown files, in v0.1's formats. */
  async function exportJournal(ctx: PluginContext, years?: readonly string[]): Promise<void> {
    const rows = await readRows(ctx)
    logResults(ctx, 'csv', await ctx.exports.write(CSV_FILE, renderCsv(rows)))
    for (const y of years ?? yearsOf(rows)) {
      logResults(ctx, `md ${y}`, await ctx.exports.write(mdFile(y), renderMd(rows, y)))
    }
  }

  /** Today's prompts, when they haven't been written yet. */
  async function writePrompts(ctx: PluginContext): Promise<void> {
    const day = ctx.dayOf()
    if ((await promptsFor(ctx, day)) !== null) return
    const recent = (
      await ctx.db
        .select()
        .from(prompts)
        .where(gte(prompts.day, addDays(day, -30)))
        .orderBy(desc(prompts.day))
        .limit(30)
    ).flatMap((r) => r.prompts)
    const reply = await ctx.ai.askJson(PromptsReply, promptsRequest(day, recent))
    const list = tidyPrompts(reply.output.prompts)
    if (list === null) throw new Error('Claude gave the wrong number of prompts')
    await ctx.db
      .insert(prompts)
      .values({ day, prompts: list })
      .onConflictDoUpdate({ target: prompts.day, set: { prompts: list } })
    ctx.log.info({ usd: reply.usd }, 'prompts written')
    ctx.emit(updated, { at: ctx.now().toISOString() })
  }

  return definePlugin({
    manifest,
    knows: { dailyLine, met, active },
    // Nothing to connect: it works on an empty home (#206).
    status: () => READY,
    actions: [
      implement(entriesAction, async ({ from, to }, ctx) => {
        const t = to ?? ctx.dayOf()
        const f = from ?? addDays(t, -14)
        return {
          range: { from: f, to: t },
          entries: latest(await readRows(ctx)).filter((e) => e.date >= f && e.date <= t),
          latestReflection: await latestReflection(ctx),
        }
      }),

      implement(add, ({ text, number }, ctx) =>
        oneAtATime(async () => {
          const clean = text.replace(/[\r\n]+/g, ' ').trim()
          if (clean === '') throw new ActionError('empty_entry', 'Empty entry')
          const day = ctx.dayOf()
          const rows = await readRows(ctx)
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
          await ctx.db.insert(entries).values({
            day,
            slot: n,
            text: clean,
            correction: before !== null,
            savedAt: now.toISOString(),
            savedAtText: localIso(now, ctx.owner().timeZone),
          })
          ctx.log.info({ slot: n, correction: before !== null }, 'entry saved')
          await exportJournal(ctx, [day.slice(0, 4)])
          ctx.emit(updated, { at: now.toISOString() })
          ctx.emit(added, {
            day,
            slot: n,
            replaced: before !== null,
            filled: have.filter((t, i) => t !== null || i === n - 1).length,
            at: now.toISOString(),
          })
          return {
            saved: { date: day, number: n, text: clean },
            ...(before === null ? {} : { replaced: before }),
          }
        }),
      ),

      implement(today, async (_input, ctx) => {
        const day = ctx.dayOf()
        const rows = await readRows(ctx)
        const written = await promptsFor(ctx, day)
        const list = written?.length === 3 ? written : null
        const shown: [string, string, string] =
          list === null ? DEFAULT_PROMPTS : [list[0] ?? '', list[1] ?? '', list[2] ?? '']
        return {
          today: day,
          nextDayAt: nextDayStart(ctx.now(), ctx.owner().timeZone).toISOString(),
          slots: slotsOf(rows, day),
          prompts: shown,
          promptsForToday: list !== null,
          tracker: tracker(rows, day),
          reflection: await latestReflection(ctx),
          updatedAt: ctx.now().toISOString(),
        }
      }),

      implement(pastDay, async (_input, ctx) => {
        const day = ctx.dayOf()
        const byDay = new Map<string, { date: string; number: number; text: string }[]>()
        for (const e of latest(await readRows(ctx))) {
          if (e.date !== day) byDay.set(e.date, [...(byDay.get(e.date) ?? []), e])
        }
        const days = [...byDay.keys()]
        const pick = days[Math.floor(random() * days.length)]
        return { day: pick === undefined ? null : { date: pick, items: byDay.get(pick) ?? [] } }
      }),

      implement(reflect, async (_input, ctx) => {
        const day = ctx.dayOf()
        const input = reflectionInput(await readRows(ctx), day)
        if (input.total === 0) {
          throw new ActionError('no_entries', 'Write a first entry, then reflect on it.')
        }
        const previous = await latestReflection(ctx)
        const reply = await ctx.ai.askJson(ReflectionReply, reflectionRequest(input, previous))
        const { note, ...lists } = reply.output
        const reflection = { ...lists, ...(note.trim() === '' ? {} : { note }) }
        const now = ctx.now()
        await ctx.db.insert(reflections).values({
          day,
          savedAt: now.toISOString(),
          count: input.total,
          model: reply.model,
          reflection,
          source: 'core',
        })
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
    events: [updated, added],
    jobs: [
      defineJob({
        name: 'gratitude.export',
        description: "Writes the journal in v0.1's formats to the owner's export folders, if any.",
        schedule: '50 3 * * *',
        run: (ctx) => exportJournal(ctx),
      }),
      defineJob({
        name: 'gratitude.prompts',
        description: "Has Claude write today's three prompts, if they aren't written yet.",
        schedule: '5 0 * * *',
        timeoutMs: 120_000,
        run: writePrompts,
      }),
    ],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default gratitudePlugin()
