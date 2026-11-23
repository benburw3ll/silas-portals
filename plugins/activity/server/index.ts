// PC activity on the server (ADR-0036): the owner's app list and groups, samples from the shell
// turned into spans and events, and the hourly prune. Core alone hands a sample over, through the
// internal `activity.sample` (decision 6). Raw readings (executable names, window titles) never
// leave the portal's own tables: events, logs and errors carry ids, counts and times only.
import {
  ActionError,
  defineJob,
  definePlugin,
  failing,
  implement,
  needsSetup,
  READY,
  type PluginContext,
  type PluginDef,
  type PortalStatus,
} from '@silas/sdk'
import { asc, count, desc, eq, gte, lt, max, min } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { randomBytes } from 'node:crypto'
import type { z } from 'zod'
import {
  active,
  appChanged,
  deleteApp,
  deleteGroup,
  forget,
  idle,
  listApps,
  locked,
  MAX_APPS,
  MAX_GROUPS,
  OTHER,
  sample,
  saveApp,
  saveGroup,
  setPaused,
  setSettings,
  summary,
  today,
  unlocked,
  updated,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { apps, groups, spans, state, titles } from './schema.ts'

const ROW = 'state'
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
/** Raw readings are kept a day at most (decision 3); derived spans 400 days. */
export const RAW_MS = DAY
export const SPAN_MS = 400 * DAY
/** The shell sends a sample a minute at least: a longer silence ends the span where it was. */
export const GAP_MS = 3 * MINUTE
/** How far a sample's time may stray from core's clock: the shell runs on the same PC. */
const FUTURE_MS = 30_000
const PAST_MS = 10 * MINUTE
/** The shell reads every 15 seconds: samples closer than this are taken as one. */
export const MIN_STEP_MS = 5_000
/** A cap on the titles kept, whatever the shell sends. */
export const MAX_TITLES = 6000

export const NAME_STEP =
  'Name the apps you count, and their groups, in the PC activity portal: until then every app is other.'
export const PRUNE_CAUSE = "The hourly prune failed; core's log has the error's name."

type Batch = [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]]
type State = typeof state.$inferSelect

/** A UUIDv7 (ADR-0020 rule 4): the time first, so ids sort by when they were made. */
function uuidv7(at: Date): string {
  const b = randomBytes(16)
  let ms = at.getTime()
  for (let i = 5; i >= 0; i--) {
    b[i] = ms % 256
    ms = Math.floor(ms / 256)
  }
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x70
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80
  const h = b.toString('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

const shortId = (prefix: string) => `${prefix}-${randomBytes(4).toString('hex')}`

/** How many rows a batch statement returned: its `returning` rows, none for a plain write. */
const rowsOf = (result: unknown): number => (Array.isArray(result) ? result.length : 0)

const DEFAULTS = {
  paused: false,
  titles: false,
  idleAfterMinutes: 5,
  lastAt: null,
  locked: false,
  idle: false,
  appId: null,
  spanId: null,
} as const

async function readState(
  ctx: PluginContext,
): Promise<Omit<State, 'id' | 'createdAt' | 'updatedAt'>> {
  const [row] = await ctx.db.select().from(state).where(eq(state.id, ROW))
  return row ?? DEFAULTS
}

/** The state row with `patch` applied, made on the first write. */
function putState(ctx: PluginContext, patch: Partial<typeof state.$inferInsert>) {
  const at = ctx.now().toISOString()
  return ctx.db
    .insert(state)
    .values({ id: ROW, ...patch, createdAt: at, updatedAt: at })
    .onConflictDoUpdate({ target: state.id, set: { ...patch, updatedAt: at } })
}

/** What a pause leaves: no sample seen, so the first after a resume starts afresh. */
const FRESH = { lastAt: null, locked: false, idle: false, appId: null, spanId: null } as const

const settingsOf = (s: { paused: boolean; titles: boolean; idleAfterMinutes: number }) => ({
  paused: s.paused,
  titles: s.titles,
  idleAfterMinutes: s.idleAfterMinutes,
})

const exesOf = (json: string): string[] => {
  const parsed: unknown = JSON.parse(json)
  return Array.isArray(parsed) ? parsed.filter((e): e is string => typeof e === 'string') : []
}

/** What is kept, by count and time only (decision 4). */
async function keptOf(ctx: PluginContext) {
  const of = (row: { n: number; oldest: string | null; newest: string | null } | undefined) => ({
    count: row?.n ?? 0,
    oldest: row?.oldest ?? null,
    newest: row?.newest ?? null,
  })
  const [sp] = await ctx.db
    .select({ n: count(), oldest: min(spans.fromAt), newest: max(spans.toAt) })
    .from(spans)
  const [ti] = await ctx.db
    .select({ n: count(), oldest: min(titles.at), newest: max(titles.at) })
    .from(titles)
  return { spans: of(sp), titles: of(ti) }
}

/** The PC activity portal; one per core, as its prune's outcome lives in it. */
export function activityPlugin(): PluginDef {
  let pruneFailed = false
  /** Samples and the owner's switches run one at a time, so no two read the same state. */
  let turn: Promise<unknown> = Promise.resolve()
  const inTurn = <T>(run: () => Promise<T>): Promise<T> => {
    const mine = turn.catch(() => undefined).then(run)
    turn = mine
    return mine
  }

  /** Tells the widget; a paused sense publishes nothing (decision 4), and its widget refetches. */
  const emitUpdated = async (ctx: PluginContext) => {
    if ((await readState(ctx)).paused) return
    ctx.emit(updated, { at: ctx.now().toISOString() })
  }

  /**
   * Turns one sample into spans, titles and events (decisions 1 to 3). While collecting, the
   * shell sends every change and a full sample a minute; a sample with no lock state comes only
   * while it collects nothing (it read nothing), and answers whether to start.
   */
  async function take(input: z.output<typeof sample.input>, ctx: PluginContext) {
    const st = await readState(ctx)
    // Paused: dropped unread, and the shell reads nothing until a resume (decision 1).
    if (st.paused) return { collect: false, titles: false }
    const now = ctx.now().getTime()
    const t = new Date(input.at).getTime()
    if (t > now + FUTURE_MS || t < now - PAST_MS) {
      throw new ActionError('bad_time', "The sample's time is too far from core's clock.", 400)
    }
    const answer = { collect: true, titles: st.titles }
    const last = st.lastAt === null ? null : new Date(st.lastAt).getTime()
    // A heartbeat (the shell read nothing), or a sample at or within a step of the last (out of
    // order, or sent twice): nothing to derive.
    if (input.locked === undefined || input.idleSeconds === undefined) return answer
    if (last !== null && t < last + MIN_STEP_MS) return answer

    const iso = new Date(t).toISOString()
    const isLocked = input.locked
    const threshold = st.idleAfterMinutes * 60
    // Idle counts only while unlocked: a locked sample keeps what the last unlocked one saw.
    const isIdle = isLocked ? st.idle : input.idleSeconds >= threshold
    const nowActive = !isLocked && !isIdle
    const exe = input.exe?.toLowerCase()
    const named = await ctx.db
      .select({ id: apps.id, groupId: apps.groupId, exes: apps.exes })
      .from(apps)
    const app = exe === undefined ? undefined : named.find((a) => exesOf(a.exes).includes(exe))
    const appId = nowActive ? (app?.id ?? OTHER) : st.appId
    const groupId = app?.groupId ?? null

    const events: (() => void)[] = []
    if (last !== null && isLocked !== st.locked) {
      events.push(() => {
        ctx.emit(isLocked ? locked : unlocked, { at: iso })
      })
    }
    if (last !== null && !isLocked && isIdle !== st.idle) {
      // Idle from the moment the threshold passed, never before the last sample.
      const idleAt = Math.max(last, t - (input.idleSeconds - threshold) * 1000)
      const at = isIdle ? new Date(idleAt).toISOString() : iso
      events.push(() => {
        ctx.emit(isIdle ? idle : active, { at })
      })
    }
    if (nowActive && appId !== null && appId !== st.appId) {
      events.push(() => {
        ctx.emit(appChanged, { appId, at: iso })
      })
    }

    const writes: BatchItem<'sqlite'>[] = []
    const day = ctx.dayOf(new Date(t))
    let spanId: string | null = null
    const [open] =
      st.spanId === null ? [] : await ctx.db.select().from(spans).where(eq(spans.id, st.spanId))
    // After a silence, or into another day, the open span stays where its last sample left it.
    const gapped = last !== null && t - last > GAP_MS
    if (open !== undefined && !gapped && open.day === day) {
      if (nowActive && open.appId === appId) {
        writes.push(
          ctx.db.update(spans).set({ toAt: iso, updatedAt: iso }).where(eq(spans.id, open.id)),
        )
        spanId = open.id
      } else {
        // Ends now; on idle, at the last input, never before it began.
        const from = new Date(open.fromAt).getTime()
        const end = !isLocked && isIdle ? Math.max(from, t - input.idleSeconds * 1000) : t
        const toAt = new Date(end).toISOString()
        writes.push(ctx.db.update(spans).set({ toAt, updatedAt: iso }).where(eq(spans.id, open.id)))
      }
    }
    if (nowActive && spanId === null && appId !== null) {
      spanId = uuidv7(new Date(t))
      writes.push(
        ctx.db.insert(spans).values({
          id: spanId,
          appId,
          groupId: appId === OTHER ? null : groupId,
          fromAt: iso,
          toAt: iso,
          day,
          createdAt: iso,
          updatedAt: iso,
        }),
      )
    }

    // A title only while titles are on, capped, and not twice in a row.
    const title = input.title?.trim()
    if (st.titles && title !== undefined && title !== '') {
      const since = new Date(now - RAW_MS).toISOString()
      const [lastTitle] = await ctx.db
        .select({ title: titles.title })
        .from(titles)
        .where(gte(titles.at, since))
        .orderBy(desc(titles.at))
        .limit(1)
      const [n] = await ctx.db.select({ n: count() }).from(titles)
      if (lastTitle?.title !== title && (n?.n ?? 0) < MAX_TITLES) {
        writes.push(
          ctx.db
            .insert(titles)
            .values({ id: uuidv7(new Date(t)), at: iso, title, createdAt: iso, updatedAt: iso }),
        )
      }
    }
    writes.push(putState(ctx, { lastAt: iso, locked: isLocked, idle: isIdle, appId, spanId }))
    // Everything lands together, and only then is anything published.
    await ctx.db.batch(writes as Batch)
    for (const emit of events) emit()
    await emitUpdated(ctx)
    return answer
  }

  /** Deletes raw rows past a day and spans past 400 days (decision 3). */
  async function prune(ctx: PluginContext) {
    const now = ctx.now().getTime()
    const raw = new Date(now - RAW_MS).toISOString()
    const old = new Date(now - SPAN_MS).toISOString()
    const [ti, sp] = await ctx.db.batch([
      ctx.db.delete(titles).where(lt(titles.at, raw)).returning({ id: titles.id }),
      ctx.db.delete(spans).where(lt(spans.toAt, old)).returning({ id: spans.id }),
    ])
    return { titles: rowsOf(ti), spans: rowsOf(sp) }
  }

  /** Today's minutes by group id (OTHER for spans in no group), and the groups by label. */
  async function dayMinutes(ctx: PluginContext) {
    const day = ctx.dayOf()
    const all = await ctx.db
      .select({ id: groups.id, label: groups.label })
      .from(groups)
      .orderBy(asc(groups.label))
    const rows = await ctx.db
      .select({ groupId: spans.groupId, fromAt: spans.fromAt, toAt: spans.toAt })
      .from(spans)
      .where(eq(spans.day, day))
    const ms = new Map<string, number>()
    for (const r of rows) {
      const key = r.groupId !== null && all.some((g) => g.id === r.groupId) ? r.groupId : OTHER
      ms.set(key, (ms.get(key) ?? 0) + new Date(r.toAt).getTime() - new Date(r.fromAt).getTime())
    }
    const minutes = (key: string) => Math.round((ms.get(key) ?? 0) / MINUTE)
    return { day, all, minutes }
  }

  const status = async (ctx: PluginContext): Promise<PortalStatus> => {
    if (pruneFailed) return failing(PRUNE_CAUSE)
    const [named] = await ctx.db.select({ n: count() }).from(apps)
    return (named?.n ?? 0) === 0 ? needsSetup(NAME_STEP) : READY
  }

  return definePlugin({
    manifest,
    status,
    // No daily line until #112 can class it `activity`: a portal's line has no class today, so
    // it would reach the AI (ADR-0036 decision 2).
    knows: { dailyLine: () => null },
    actions: [
      implement(today, async (_input, ctx) => {
        const { day, all, minutes } = await dayMinutes(ctx)
        const st = await readState(ctx)
        const fresh =
          st.lastAt !== null && ctx.now().getTime() - new Date(st.lastAt).getTime() <= GAP_MS
        let current = null
        if (!st.paused && fresh && !st.locked && !st.idle && st.appId !== null) {
          const [app] = await ctx.db
            .select({ label: apps.label })
            .from(apps)
            .where(eq(apps.id, st.appId))
          current = { appId: st.appId, label: app?.label ?? 'Other' }
        }
        return {
          day,
          groups: all.map((g) => ({ id: g.id, label: g.label, minutes: minutes(g.id) })),
          otherMinutes: minutes(OTHER),
          current,
          paused: st.paused,
        }
      }),
      // Silas's read (#1083): labels and minutes only. The total is the sum of the parts shown,
      // so the numbers Silas gives always add up.
      implement(summary, async (_input, ctx) => {
        const { day, all, minutes } = await dayMinutes(ctx)
        const byGroup = all.map((g) => ({ label: g.label, minutes: minutes(g.id) }))
        const otherMinutes = minutes(OTHER)
        const totalMinutes = byGroup.reduce((sum, g) => sum + g.minutes, otherMinutes)
        return { day, groups: byGroup, otherMinutes, totalMinutes }
      }),
      implement(listApps, async (_input, ctx) => {
        const st = await readState(ctx)
        const named = await ctx.db.select().from(apps).orderBy(asc(apps.label))
        return {
          apps: named.map((a) => ({
            id: a.id,
            label: a.label,
            groupId: a.groupId,
            exes: exesOf(a.exes),
          })),
          groups: await ctx.db
            .select({ id: groups.id, label: groups.label })
            .from(groups)
            .orderBy(asc(groups.label)),
          settings: settingsOf(st),
          kept: await keptOf(ctx),
        }
      }),
      implement(saveApp, async ({ id, label, groupId, exes }, ctx) => {
        const at = ctx.now().toISOString()
        if (groupId !== null) {
          const [g] = await ctx.db
            .select({ id: groups.id })
            .from(groups)
            .where(eq(groups.id, groupId))
          if (g === undefined) throw new ActionError('unknown_group', 'No such group.', 404)
        }
        const mine = [...new Set(exes.map((e) => e.toLowerCase()))]
        const others = await ctx.db.select({ id: apps.id, exes: apps.exes }).from(apps)
        if (others.some((o) => o.id !== id && exesOf(o.exes).some((e) => mine.includes(e)))) {
          throw new ActionError('exe_taken', 'An executable belongs to one app only.', 409)
        }
        if (id !== undefined) {
          const done = await ctx.db
            .update(apps)
            .set({ label, groupId, exes: JSON.stringify(mine), updatedAt: at })
            .where(eq(apps.id, id))
            .returning({ id: apps.id })
          if (done.length === 0) throw new ActionError('unknown_app', 'No such app.', 404)
        } else {
          if (others.length >= MAX_APPS)
            throw new ActionError('too_many', 'The app list is full.', 409)
          id = shortId('app')
          await ctx.db.insert(apps).values({
            id,
            label,
            groupId,
            exes: JSON.stringify(mine),
            createdAt: at,
            updatedAt: at,
          })
        }
        ctx.log.info({ app: id, exes: mine.length }, 'app saved')
        await emitUpdated(ctx)
        return { id }
      }),
      implement(deleteApp, async ({ id }, ctx) => {
        const done = await ctx.db.delete(apps).where(eq(apps.id, id)).returning({ id: apps.id })
        if (done.length > 0) await emitUpdated(ctx)
        return { deleted: done.length > 0 }
      }),
      implement(saveGroup, async ({ id, label }, ctx) => {
        const at = ctx.now().toISOString()
        if (id !== undefined) {
          const done = await ctx.db
            .update(groups)
            .set({ label, updatedAt: at })
            .where(eq(groups.id, id))
            .returning({ id: groups.id })
          if (done.length === 0) throw new ActionError('unknown_group', 'No such group.', 404)
        } else {
          const [n] = await ctx.db.select({ n: count() }).from(groups)
          if ((n?.n ?? 0) >= MAX_GROUPS)
            throw new ActionError('too_many', 'There are as many groups as there may be.', 409)
          id = shortId('grp')
          await ctx.db.insert(groups).values({ id, label, createdAt: at, updatedAt: at })
        }
        await emitUpdated(ctx)
        return { id }
      }),
      implement(deleteGroup, async ({ id }, ctx) => {
        const at = ctx.now().toISOString()
        const [, done] = await ctx.db.batch([
          ctx.db.update(apps).set({ groupId: null, updatedAt: at }).where(eq(apps.groupId, id)),
          ctx.db.delete(groups).where(eq(groups.id, id)).returning({ id: groups.id }),
        ])
        if (rowsOf(done) > 0) await emitUpdated(ctx)
        return { deleted: rowsOf(done) > 0 }
      }),
      implement(sample, (input, ctx) => inTurn(() => take(input, ctx))),
      implement(setPaused, ({ paused }, ctx) =>
        inTurn(async () => {
          // A pause ends the span where the last sample left it, and forgets what came before.
          await putState(ctx, paused ? { paused, ...FRESH } : { paused })
          ctx.log.info({ paused }, 'pc activity paused or resumed')
          await emitUpdated(ctx)
          return settingsOf(await readState(ctx))
        }),
      ),
      implement(setSettings, (input, ctx) =>
        inTurn(async () => {
          const patch = {
            ...(input.titles === undefined ? {} : { titles: input.titles }),
            ...(input.idleAfterMinutes === undefined
              ? {}
              : { idleAfterMinutes: input.idleAfterMinutes }),
          }
          // Titles off: the titles kept go with it (they are kept only while titles are on).
          if (input.titles === false)
            await ctx.db.batch([ctx.db.delete(titles), putState(ctx, patch)])
          else await putState(ctx, patch)
          await emitUpdated(ctx)
          return settingsOf(await readState(ctx))
        }),
      ),
      implement(forget, (_input, ctx) =>
        inTurn(async () => {
          // The open span goes too; what the last sample saw (ids and times) stays, so the next
          // one is no new start.
          const [sp, ti] = await ctx.db.batch([
            ctx.db.delete(spans).returning({ id: spans.id }),
            ctx.db.delete(titles).returning({ id: titles.id }),
            putState(ctx, { spanId: null }),
          ])
          const counts = { spans: rowsOf(sp), titles: rowsOf(ti) }
          ctx.log.info(counts, 'pc activity deleted')
          await emitUpdated(ctx)
          return counts
        }),
      ),
    ],
    events: [updated, unlocked, locked, idle, active, appChanged],
    jobs: [
      defineJob({
        name: 'activity.prune',
        description:
          'Deletes executable names and titles older than a day, and spans older than 400 days.',
        schedule: '17 * * * *',
        catchUp: true,
        run: async (ctx) => {
          try {
            const counts = await prune(ctx)
            pruneFailed = false
            ctx.log.info(counts, 'pc activity pruned')
          } catch (err) {
            pruneFailed = true
            throw err
          }
        },
      }),
    ],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default activityPlugin()
