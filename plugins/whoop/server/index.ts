// WHOOP on the server (a port of v0.1's WHOOP widget). whoop.fetch refreshes the token when it
// is about to expire and builds the snapshot from WHOOP's API every 15 minutes, exactly as v0.1's
// whoop-fetch.ps1 did. whoop.connect signs in again through core's callback on port 8767 when
// WHOOP asks for it.
// The snapshot lives in the database only (ADR-0013). Logs carry statuses and HTTP codes, never
// health values or tokens.
import {
  ActionError,
  defineJob,
  definePlugin,
  failing,
  implement,
  needsSetup,
  NotSetUpError,
  READY,
  type PluginContext,
  type PortalStatus,
} from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { addDays, earlierBy, newest, WEEK, weekTo, type Night } from '../bedtimes.ts'
import {
  bedtimes,
  connect,
  dashboard,
  data,
  days as dayRange,
  recoveryScored,
  refresh,
  Snapshot,
  updated,
  type Data,
  type Dashboard,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { dailyLine } from './daily.ts'
import {
  apiGetter,
  AUTH_URL,
  CALLBACK_PORT,
  exchangeCode,
  readClient,
  readTokens,
  REDIRECT_URI,
  SCOPE,
  TOKENS_SECRET,
  WhoopError,
  type Fetch,
} from './api.ts'
import { dataOf, ringsOf, RINGS_VIEW } from '../scores.ts'
import { daysOf, dayWrites, hasScore, readDays } from './days.ts'
import { firstNight, nightWrites, readNights } from './nights.ts'
import { snapshots } from './schema.ts'
import { pastNights, snapshot } from './snapshot.ts'
import { backfill, heldDays, rewriteChanged } from './timeline.ts'

/** v0.1 fetched every 15 minutes; a snapshot older than that is fetched again on read. */
const STALE_MS = 15 * 60_000
const ROW = 1
/** The body's trend: 12 weeks of nights, and the 6 days before them its first average reads. */
const TREND_DAYS = 12 * WEEK + WEEK - 1
/** The nights whoop.bedtimes gives one by one. */
const NIGHTS_LISTED = 14

interface Stored {
  snapshot: Snapshot
  /** "v0.1" for a snapshot imported before the cutover, until the next fetch. */
  source: 'v0.1' | 'core'
  savedAt: string
}

async function readStored(ctx: PluginContext): Promise<Stored | null> {
  const [row] = await ctx.db.select().from(snapshots).where(eq(snapshots.id, ROW))
  if (row === undefined) return null
  const parsed = Snapshot.safeParse(JSON.parse(row.json))
  if (!parsed.success) return null
  return {
    snapshot: parsed.data,
    source: row.source === 'core' ? 'core' : 'v0.1',
    savedAt: row.savedAt,
  }
}

/**
 * Stores a snapshot, and with it the days it holds (whoop.days): its own, or the last good data a
 * failing fetch keeps, so the days already stored land on the next save too; and the `nights` a
 * fetch read (whoop.bedtimes). The days it changed are copied onto the shared timeline (#105)
 * before whoop.updated goes out.
 */
async function store(
  ctx: PluginContext,
  snap: Snapshot,
  nights: readonly Night[] = [],
): Promise<void> {
  const row = {
    json: JSON.stringify(snap),
    source: 'core',
    savedAt: ctx.now().toISOString(),
    legacyHash: null,
  }
  const good = dataOf(snap)
  const scored = good === null ? [] : daysOf(good)
  const held = [...new Set([...scored, ...nights].map((d) => d.date))]
  const before = await heldDays(ctx, held)
  await ctx.db.batch([
    ctx.db
      .insert(snapshots)
      .values({ id: ROW, ...row })
      .onConflictDoUpdate({ target: snapshots.id, set: row }),
    ...(good === null ? [] : dayWrites(ctx, good)),
    ...nightWrites(ctx, nights),
  ])
  await rewriteChanged(ctx, held, before)
  ctx.emit(updated, { at: row.savedAt, status: snap.status })
}

/** The last good data a failing fetch keeps showing (v0.1's last_good). */
const lastGood = (prev: Snapshot | null): Data | undefined =>
  prev?.status === 'ok' ? prev : prev !== null && 'last_good' in prev ? prev.last_good : undefined

/**
 * whoop.recoveryScored's payload when `snap` has a scored recovery that `prev` (or the last good
 * data it kept) didn't, else null.
 */
function newlyScored(
  prev: Snapshot | null,
  snap: Snapshot,
  now: Date,
): { cycleId: string; at: string } | null {
  if (snap.status !== 'ok') return null
  const { cycle_id: id, score_state: state, created_at: created } = snap.recovery
  if (id === null || state !== 'SCORED') return null
  const before = lastGood(prev)?.recovery
  if (before?.score_state === 'SCORED' && String(before.cycle_id) === String(id)) return null
  const at = Date.parse(created ?? '')
  return { cycleId: String(id), at: new Date(Number.isNaN(at) ? now : at).toISOString() }
}

const isStale = (s: Stored | null, now: Date) =>
  s === null || now.getTime() - Date.parse(s.savedAt) >= STALE_MS

/**
 * The steps that set WHOOP up (#206), as its status and its tool say them: one plain line each
 * (#813). The secret's JSON keys are in the README.
 */
export const STORE_CLIENT_STEP =
  "Store WHOOP's client ID and secret with `cli secrets set whoop.client`."
export const CONNECT_STEP = 'Open WHOOP in the console and press Connect WHOOP to sign in.'
export const RECONNECT_STEP =
  'WHOOP refused the stored sign-in. Open WHOOP in the console and press Connect WHOOP to sign in again.'

/** The step to take before WHOOP can be read, or null when it is signed in. Reads secrets only. */
async function setupStep(ctx: PluginContext): Promise<string | null> {
  const tokens = await readTokens(ctx)
  if (tokens?.refresh_token !== null && tokens?.refresh_token !== undefined) return null
  return (await readClient(ctx)) === null ? STORE_CLIENT_STEP : CONNECT_STEP
}

/**
 * WHOOP's state (#206), from its secrets and the last snapshot: needs setup until it is signed
 * in or after WHOOP refused the sign-in; failing while the last fetch failed.
 */
async function whoopStatus(ctx: PluginContext): Promise<PortalStatus> {
  const step = await setupStep(ctx)
  if (step !== null) return needsSetup(step)
  const snap = (await readStored(ctx))?.snapshot
  if (snap?.status === 'reauth_needed') return needsSetup(RECONNECT_STEP)
  if (snap?.status === 'error') return failing(snap.error)
  return READY
}

export function whoopPlugin(opts: { fetch?: Fetch } = {}) {
  const http: Fetch = opts.fetch ?? ((input, init) => fetch(input, init))
  /** One fetch at a time, like v0.1's WhoopWidgetFetch mutex. */
  let inflight: Promise<void> | null = null
  /**
   * The cycle whoop.recoveryScored last named. A not_connected snapshot keeps no last good data,
   * so after a new sign-in only this stops the same cycle being announced again.
   */
  let announced: string | null = null

  /** WFetch. A failure keeps the last good data, as v0.1 does. */
  async function fetchOnce(ctx: PluginContext): Promise<void> {
    const now = ctx.now().toISOString()
    const prev = (await readStored(ctx))?.snapshot ?? null
    const tokens = await readTokens(ctx)
    if (tokens?.refresh_token === null || tokens?.refresh_token === undefined) {
      await store(ctx, { status: 'not_connected', updated_at: now })
      return
    }
    try {
      const api = apiGetter(ctx, http, tokens)
      await api.ready()
      const { data: snap, nights } = await snapshot((path) => api.get(path), ctx.now())
      await store(ctx, snap, nights)
      const scored = newlyScored(prev, snap, ctx.now())
      if (scored !== null && scored.cycleId !== announced) {
        announced = scored.cycleId
        ctx.emit(recoveryScored, scored)
      }
      ctx.log.info({ days: snap.history.length }, 'WHOOP fetched')
    } catch (err) {
      if (ctx.signal.aborted) throw err
      const whoop = err instanceof WhoopError ? err : null
      const message =
        whoop?.message ??
        (err instanceof z.ZodError
          ? 'WHOOP sent data in an unexpected shape'
          : "Couldn't reach WHOOP")
      const good = lastGood(prev)
      await store(ctx, {
        status: whoop?.reauth === true ? 'reauth_needed' : 'error',
        error: message,
        error_at: now,
        ...(good === undefined ? {} : { last_good: good }),
      })
      ctx.log.warn(
        { http: whoop?.status ?? null, reauth: whoop?.reauth ?? false, kind: (err as Error).name },
        'WHOOP fetch failed',
      )
    }
  }

  const fetchNow = (ctx: PluginContext): Promise<void> => {
    inflight ??= fetchOnce(ctx).finally(() => {
      inflight = null
    })
    return inflight
  }

  /**
   * whoop.pastNights: the year of bedtimes WHOOP already had, read once, so the trend starts with
   * a past to compare with. It waits for a fetch that worked, and a failure is tried again at its
   * next run: the fetches go on keeping each new night either way.
   */
  async function readPast(ctx: PluginContext): Promise<void> {
    const [row] = await ctx.db
      .select({ at: snapshots.pastNightsAt })
      .from(snapshots)
      .where(eq(snapshots.id, ROW))
    if (row?.at !== null) return
    if ((await readStored(ctx))?.snapshot.status !== 'ok') return
    const tokens = await readTokens(ctx)
    if (tokens?.refresh_token === null || tokens?.refresh_token === undefined) return
    try {
      const api = apiGetter(ctx, http, tokens)
      await api.ready()
      const nights = await pastNights((path) => api.get(path), ctx.now())
      const held = nights.map((n) => n.date)
      const before = await heldDays(ctx, held)
      const at = ctx.now().toISOString()
      await ctx.db.batch([
        ctx.db.update(snapshots).set({ pastNightsAt: at }).where(eq(snapshots.id, ROW)),
        ...nightWrites(ctx, nights, true),
      ])
      await rewriteChanged(ctx, held, before)
      ctx.emit(updated, { at, status: 'ok' })
      ctx.log.info({ nights: nights.length }, 'WHOOP past nights read')
    } catch (err) {
      if (ctx.signal.aborted) throw err
      const status = err instanceof WhoopError ? err.status : null
      ctx.log.warn({ http: status, kind: (err as Error).name }, 'WHOOP past nights not read')
    }
  }

  /**
   * A fetch with the tokens a sign-in has just stored. A fetch already running read the old
   * tokens before the sign-in, so it is waited out rather than joined: joining it kept the
   * status at "reauth" until the next scheduled run.
   */
  async function fetchAfterSignIn(ctx: PluginContext): Promise<void> {
    const running = inflight
    if (running !== null) await running.catch(() => undefined)
    await fetchNow(ctx)
  }

  /** Brings the snapshot up to date before a read, from WHOOP when it's stale. */
  async function fresh(ctx: PluginContext): Promise<void> {
    if (isStale(await readStored(ctx), ctx.now()) && (await ctx.secrets.has(TOKENS_SECRET))) {
      await fetchNow(ctx)
    }
  }

  async function view(ctx: PluginContext): Promise<z.input<typeof Dashboard>> {
    const s = await readStored(ctx)
    const status = s?.snapshot.status
    const signedIn = await ctx.secrets.has(TOKENS_SECRET)
    return {
      snapshot: s?.snapshot ?? null,
      source: s?.source ?? null,
      connected: signedIn && status !== 'not_connected' && status !== 'reauth_needed',
      nights: await readNights(ctx, addDays(ctx.dayOf(), -TREND_DAYS)),
    }
  }

  return definePlugin({
    manifest,
    knows: { dailyLine },
    // The shared timeline (#105, ADR-0086): every day whoop_days keeps, from the table alone.
    timeline: { backfill },
    // The console tile's rings (ADR-0048), from the stored snapshot only: whoop.fetch keeps it
    // every 15 minutes and its whoop.updated redraws the tile, so the tile asks WHOOP nothing.
    glance: async (viewId, ctx) =>
      viewId === RINGS_VIEW
        ? ringsOf(
            dataOf((await readStored(ctx))?.snapshot ?? null),
            earlierBy(await readNights(ctx, addDays(ctx.dayOf(), -3 * WEEK))),
          )
        : null,
    status: whoopStatus,
    actions: [
      implement(data, async (_input, ctx) => {
        await fresh(ctx)
        const snap = (await readStored(ctx))?.snapshot
        // Not signed in: the one "not set up" error every portal answers with (#206).
        if (snap === undefined || snap.status === 'not_connected') {
          throw new NotSetUpError((await setupStep(ctx)) ?? CONNECT_STEP)
        }
        return { ok: true as const, ...snap }
      }),

      // The days kept, for another portal's calendar: from the table only, never a fetch.
      implement(dayRange, async ({ from, to }, ctx) => {
        if (from > to) {
          throw new ActionError(
            'bad_range',
            `The range starts (${from}) after it ends (${to}).`,
            400,
          )
        }
        const step = await setupStep(ctx)
        if (step !== null) throw new NotSetUpError(step)
        const rows = (await readDays(ctx, from, to)).filter(hasScore)
        ctx.log.debug({ days: rows.length }, 'WHOOP days read')
        return {
          days: rows.map(({ date, recovery, strain, sleepHours, sleepPct }) => ({
            date,
            recovery,
            strain,
            sleepHours,
            sleepPct,
          })),
        }
      }),

      implement(bedtimes, async ({ weeks }, ctx) => {
        const step = await setupStep(ctx)
        if (step !== null) throw new NotSetUpError(step)
        await fresh(ctx)
        const since = await firstNight(ctx)
        const nights = since === null ? [] : await readNights(ctx, since)
        const to = newest(nights)
        ctx.log.debug({ nights: nights.length }, 'WHOOP bedtimes read')
        if (to === null) return { weeks: [], minutesEarlier: null, nights: [], keptSince: null }
        const listed = addDays(to, 1 - NIGHTS_LISTED)
        return {
          weeks: Array.from({ length: weeks }, (_, i) =>
            addDays(to, (i + 1 - weeks) * WEEK),
          ).flatMap((end) => {
            const { average, nights: n } = weekTo(nights, end)
            return average === null
              ? []
              : [{ from: addDays(end, 1 - WEEK), to: end, average, nights: n }]
          }),
          minutesEarlier: earlierBy(nights),
          nights: nights.filter((n) => n.date >= listed),
          keptSince: since,
        }
      }),

      implement(dashboard, async (_input, ctx) => {
        await fresh(ctx)
        return view(ctx)
      }),

      implement(refresh, async (_input, ctx) => {
        await fetchNow(ctx)
        return view(ctx)
      }),

      implement(connect, async (_input, ctx) => {
        const client = await readClient(ctx)
        if (client === null) throw new NotSetUpError(STORE_CLIENT_STEP)
        const result = await ctx.loopback.receive({
          port: CALLBACK_PORT,
          path: '/callback',
          url: (state) => {
            const q = new URLSearchParams({
              response_type: 'code',
              client_id: client.client_id,
              redirect_uri: REDIRECT_URI,
              scope: SCOPE,
              state,
            })
            return `${AUTH_URL}?${q.toString()}`
          },
          handle: async (query) => {
            const error = query.get('error')
            if (error !== null) {
              const why = query.get('error_description')
              return {
                ok: false,
                message: `WHOOP said: ${error}${why === null ? '' : ` (${why})`}`,
              }
            }
            const code = query.get('code')
            if (code === null || code === '') {
              return { ok: false, message: 'WHOOP sent no sign-in code. Try again.' }
            }
            try {
              await exchangeCode(ctx, http, client, code)
            } catch (err) {
              if (err instanceof WhoopError) return { ok: false, message: err.message }
              throw err
            }
            return {
              ok: true,
              message: 'WHOOP is connected. You can close this tab: the widget updates shortly.',
            }
          },
        })
        if (result.ok) await fetchAfterSignIn(ctx)
        return { connected: result.ok, message: result.message }
      }),
    ],
    events: [updated, recoveryScored],
    jobs: [
      defineJob({
        name: 'whoop.fetch',
        description:
          'Refreshes the WHOOP token when needed and fetches recovery, strain and sleep.',
        schedule: '*/15 * * * *',
        catchUp: false,
        run: fetchNow,
      }),
      defineJob({
        name: 'whoop.pastNights',
        description:
          'Reads the past year of bedtimes from WHOOP once after it is connected, then does nothing.',
        // Between two fetches: it waits for one that worked.
        schedule: '5,20,35,50 * * * *',
        catchUp: false,
        timeoutMs: 5 * 60_000,
        run: readPast,
      }),
    ],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default whoopPlugin()
