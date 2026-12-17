// Ring on the server: a port of v0.1's Ring widget, its Ring server and the hub's Ring code
// (ring_events, ring_snapshot, /ring, watchRing).
// - Core's own ring-client-api client (ring-client.ts). ring.poll reads cameras and history every
//   minute, sends ring.ding and ring.motion for new events (ADR-0026), and raises the doorbell,
//   person and motion alerts for them, with a fresh snapshot (ADR-0015), and ring.connectionDown
//   while Ring can't be reached or wants a new sign-in.
// - Snapshots follow v0.1's battery rule: a battery camera gets a fresh one at most once an hour
//   counted from the last try, a wired one every 25 s; only a forced one (Refresh, /ring snap new,
//   ring.snapshot, an alert) skips the wait. Photos and clips are blobs (ADR-0016).
// Logs carry ids, counts, statuses, error codes and durations: never tokens, emails, 2FA codes,
// URLs or names.
import {
  ActionError,
  defineAlert,
  defineCommand,
  defineJob,
  definePlugin,
  failing,
  FREE_LINE_VIEW,
  implement,
  needsSetup,
  NotSetUpError,
  READY,
  type CommandReply,
  type PluginContext,
} from '@silas/sdk'
import { and, desc, eq, inArray, isNull, lt, ne, notInArray, or } from 'drizzle-orm'
import {
  clip,
  dashboard,
  ding as dingEvent,
  events as eventsAction,
  image,
  liveEnd,
  liveStart,
  motion as motionEvent,
  signIn,
  snapshot as snapshotAction,
  takeSnapshot,
  updated,
  type Dashboard,
} from '../contract.ts'
import { latestStill, RING_STILL_VIEW } from '../glance.ts'
import { manifest } from '../manifest.ts'
import { dailyLine, NO_EVENTS_LINE } from './daily.ts'
import { bufferBase64, isPerson, label, localFull, localShort, short } from './format.ts'
import { ringLine } from './line.ts'
import {
  CoreRing,
  createRingApi,
  readToken,
  REAUTH_MESSAGE,
  SIGNED_OUT_MESSAGE,
  type RingApiFactory,
} from './ring-client.ts'
import * as t from './schema.ts'
import { createRestClient, SignIns, type RestClientFactory } from './sign-in.ts'
import {
  CameraError,
  SourceError,
  type Fetch,
  type RingSource,
  type SourceCamera,
  type SourceEvent,
} from './source.ts'
import { backfill, keepDays, KEEP_MS } from './timeline.ts'

/** Events read per camera each minute. */
const HISTORY = 30
/** Events the widget lists. */
const DASHBOARD_EVENTS = 15
/** v0.1's snapshot cache: a battery camera at most hourly, a wired one every 25 s. */
export const BATTERY_MS = 60 * 60_000
export const WIRED_MS = 25_000
/** Only events younger than this alert, so a first poll sends nothing old. */
export const FRESH_MS = 15 * 60_000
/**
 * Only events at most this old send ring.ding and ring.motion (#160), alert or not: what an
 * automation does with one (a light on) is for now, so a ring found after a restart sends none.
 */
export const EVENT_FRESH_MS = 2 * 60_000
/** ring.events and /ring read Ring first when the last read is older than this. */
const STALE_MS = 90_000
/** How long the dashboard waits for a due snapshot before answering with the one it has. */
const DASHBOARD_WAIT_MS = 8_000
const DAY_MS = 24 * 60 * 60_000

const NO_CLIP = 'Clip not available. Recorded clips need a Ring Protect subscription.'
const REAUTH_ALERT = 'Ring needs a new sign-in with 2FA: open the Ring widget.'

type CameraRow = typeof t.cameras.$inferSelect
type SnapRow = typeof t.snapshots.$inferSelect
type Connection = Dashboard['connection']

export interface RingOptions {
  /** Reads Ring from this; tests use it for the plugin's own logic. */
  source?: RingSource
  /** HTTP for clip downloads; tests pass their own. */
  fetch?: Fetch
  /** Makes core's Ring client; tests pass a fake Ring. */
  ringApiFactory?: RingApiFactory
  /** Makes the sign-in client (ring.signIn); tests pass a fake. */
  restClientFactory?: RestClientFactory
}

const asCamera = (c: CameraRow): SourceCamera => ({
  id: c.id,
  name: c.name,
  model: c.model,
  battery: c.battery,
  onBattery: c.onBattery,
})

/** Waits for `work` at most `ms`; it keeps going in the background after that. */
async function waitAtMost(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    work.catch(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms)
      timer.unref()
    }),
  ])
  clearTimeout(timer)
}

/**
 * An expected failure as the caller sees it. No sign-in, or one Ring refused, is the one "not set
 * up" error every portal answers with (#206); its message is the step.
 */
function actionError(err: unknown, code: string): unknown {
  if (err instanceof SourceError) {
    return err.status === 'down'
      ? new ActionError(err.status, err.message, 503)
      : new NotSetUpError(err.message)
  }
  if (err instanceof CameraError) return new ActionError(code, err.message, 503)
  return err
}

export function ringPlugin(opts: RingOptions = {}) {
  const fetchFn: Fetch = opts.fetch ?? ((input, init) => fetch(input, init))
  const core = new CoreRing({ factory: opts.ringApiFactory ?? createRingApi, fetch: fetchFn })
  const signIns = new SignIns(opts.restClientFactory ?? createRestClient, core)
  const source: RingSource = opts.source ?? core

  // Per core run.
  let polling: Promise<void> | null = null
  /** Failed reads in a row: the connection shows "down" from the second (one blip isn't). */
  let failedReads = 0
  const snapping = new Map<string, Promise<SnapRow | null>>()
  let prunedAt = -Infinity

  // ---- tables ----

  const cameraRows = async (ctx: PluginContext): Promise<CameraRow[]> => {
    const rows = await ctx.db.select().from(t.cameras).orderBy(t.cameras.position)
    for (const r of rows) core.names.add(r.name)
    return rows
  }

  const snapRow = async (ctx: PluginContext, cameraId: string): Promise<SnapRow | null> =>
    (await ctx.db.select().from(t.snapshots).where(eq(t.snapshots.cameraId, cameraId)))[0] ?? null

  const latestEvents = async (ctx: PluginContext, limit: number, cameraId?: string) =>
    await ctx.db
      .select()
      .from(t.events)
      .where(cameraId === undefined ? undefined : eq(t.events.cameraId, cameraId))
      .orderBy(desc(t.events.at), desc(t.events.id))
      .limit(limit)

  async function readState(ctx: PluginContext): Promise<{
    connection: Connection
    readAt: string | null
  }> {
    const [row] = await ctx.db.select().from(t.state).where(eq(t.state.id, 1))
    return row === undefined
      ? { connection: { status: 'ok', since: null, message: null }, readAt: null }
      : {
          connection: { status: row.connection, since: row.since, message: row.message },
          readAt: row.readAt,
        }
  }

  async function writeState(
    ctx: PluginContext,
    patch: Partial<Omit<typeof t.state.$inferInsert, 'id'>>,
  ): Promise<void> {
    const cur = await readState(ctx)
    const row = {
      connection: cur.connection.status,
      since: cur.connection.since,
      message: cur.connection.message,
      readAt: cur.readAt,
      ...patch,
    }
    await ctx.db
      .insert(t.state)
      .values({ id: 1, ...row })
      .onConflictDoUpdate({ target: t.state.id, set: row })
  }

  const emit = (ctx: PluginContext, what: 'events' | 'snapshot' | 'connection' | 'cameras') => {
    ctx.emit(updated, { at: ctx.now().toISOString(), what })
  }

  /** Keeps Ring's camera list, in its order. Answers whether anything changed. */
  async function storeCameras(ctx: PluginContext, cams: SourceCamera[]): Promise<boolean> {
    const now = ctx.now().toISOString()
    const before = await cameraRows(ctx)
    const key = (c: Omit<CameraRow, 'updatedAt'>) =>
      JSON.stringify([c.id, c.position, c.name, c.model, c.battery, c.onBattery])
    const next = cams.map((c, position) => ({ ...c, position }))
    // An empty list never removes the cameras, so it changes nothing and sends no update.
    if (next.length === 0) return false
    const changed =
      before.length !== next.length || before.some((b, i) => key(b) !== key(next[i] ?? b))
    if (!changed) return false
    for (const c of cams) core.names.add(c.name)
    // A camera Ring no longer lists goes, with its snapshot.
    const ids = next.map((c) => c.id)
    const gone = await ctx.db
      .select()
      .from(t.snapshots)
      .where(notInArray(t.snapshots.cameraId, ids))
    await ctx.db.batch([
      ...next.map((c) => {
        const row = { ...c, updatedAt: now }
        return ctx.db
          .insert(t.cameras)
          .values(row)
          .onConflictDoUpdate({ target: t.cameras.id, set: row })
      }),
      ctx.db.delete(t.cameras).where(notInArray(t.cameras.id, ids)),
      ctx.db.delete(t.snapshots).where(notInArray(t.snapshots.cameraId, ids)),
    ])
    for (const s of gone) {
      if (s.blobId !== null && !(await blobInUse(ctx, s.blobId, s.cameraId)))
        await ctx.blobs.delete(s.blobId)
    }
    return true
  }

  /**
   * Keeps new events and recording changes. Answers the new ones. The read only decides what to
   * send: each write guards itself, so an event another read stored meanwhile isn't new twice.
   */
  async function storeEvents(
    ctx: PluginContext,
    list: SourceEvent[],
  ): Promise<{ added: SourceEvent[]; changed: boolean }> {
    if (list.length === 0) return { added: [], changed: false }
    const rows = await ctx.db
      .select({ id: t.events.id, recording: t.events.recording })
      .from(t.events)
      .where(
        inArray(
          t.events.id,
          list.map((e) => e.id),
        ),
      )
    const known = new Map(rows.map((r) => [r.id, r.recording]))
    const inserts: SourceEvent[] = []
    const updates: { id: string; recording: string }[] = []
    for (const e of list) {
      if (!known.has(e.id)) {
        inserts.push(e)
        known.set(e.id, e.recording)
      } else if (known.get(e.id) !== e.recording && e.recording !== null) {
        updates.push({ id: e.id, recording: e.recording })
        known.set(e.id, e.recording)
      }
    }
    if (inserts.length + updates.length === 0) return { added: [], changed: false }
    const results = await ctx.db.batch([
      ...inserts.map((e) =>
        ctx.db
          .insert(t.events)
          .values({ ...e, source: 'core' })
          .onConflictDoNothing()
          .returning({ id: t.events.id }),
      ),
      ...updates.map((u) =>
        ctx.db
          .update(t.events)
          .set({ recording: u.recording })
          .where(
            and(
              eq(t.events.id, u.id),
              or(isNull(t.events.recording), ne(t.events.recording, u.recording)),
            ),
          )
          .returning({ id: t.events.id }),
      ),
    ])
    const wrote = (i: number) => (results[i] ?? []).length > 0
    const added = inserts.filter((_, i) => wrote(i))
    return { added, changed: results.some((_, i) => wrote(i)) }
  }

  // ---- connection ----

  /**
   * The connection alert's text, or null for none. No token on a home that never read Ring is a
   * portal asking for its connection, which the widget does calmly; no alert (#236). Once a read
   * worked (`readAt`, kept in the database), a missing or refused token is a lost sign-in.
   */
  const alertText = (
    status: Connection['status'],
    message: string | null,
    connected: boolean,
  ): string | null =>
    status === 'ok' || (status === 'signed_out' && !connected)
      ? null
      : status === 'down'
        ? `Ring connection down: ${message ?? 'no answer'}`
        : REAUTH_ALERT

  async function setConnection(
    ctx: PluginContext,
    status: Connection['status'],
    message: string | null,
  ): Promise<void> {
    const state = await readState(ctx)
    const cur = state.connection
    const connected = state.readAt !== null
    if (cur.status !== status || cur.message !== message || cur.since === null) {
      await writeState(ctx, {
        connection: status,
        since: cur.status !== status || cur.since === null ? ctx.now().toISOString() : cur.since,
        message,
      })
      emit(ctx, 'connection')
      if (cur.status !== status) ctx.log.info({ status }, 'Ring connection changed')
    }
    if (status === 'ok') {
      if (cur.status !== 'ok') {
        await ctx.alerts.resolve(connectionDown, 'server', { text: 'Ring is reachable again.' })
      }
      return
    }
    const text = alertText(status, message, connected)
    if (text === null) {
      // Never connected: an alert an older version raised for it is closed quietly (a no-op when
      // none is open, so it holds after a restart too).
      await ctx.alerts.resolve(connectionDown, 'server')
      return
    }
    const before = alertText(cur.status, cur.message, connected)
    // One alert at a time for the key: a new kind of trouble replaces the last one's.
    if (before !== null && cur.status !== status && before !== text) {
      await ctx.alerts.resolve(connectionDown, 'server')
    }
    await ctx.alerts.raise(connectionDown, 'server', { text })
  }

  /**
   * A read that failed. Waiting on a sign-in is the portal's state, not an outage (#1273): with no
   * token the poll warns of nothing, and the change to signed out is logged once, by
   * setConnection; a refused sign-in warns as it comes, not every minute after. Ring failing a
   * signed-in read warns each time. A read the client's backoff refused made no call (#1501): the
   * last real failure stays the state, the alert and the count.
   */
  async function readFailed(ctx: PluginContext, err: SourceError): Promise<void> {
    if (err.waiting) return
    const cur = (await readState(ctx)).connection
    if (err.status !== 'down') {
      failedReads = 0
      if (err.status === 'reauth_needed' && cur.status !== err.status)
        ctx.log.warn({ status: err.status, reason: err.message }, 'Ring read failed')
      await setConnection(ctx, err.status, err.message)
      return
    }
    failedReads++
    ctx.log.warn(
      { status: err.status, reason: err.message, inARow: failedReads },
      'Ring read failed',
    )
    if (cur.status === 'ok' && cur.since !== null && failedReads < 2) return
    await setConnection(ctx, err.status, err.message)
  }

  // ---- snapshots ----

  const isDue = (cam: SourceCamera, row: SnapRow | null, now: number): boolean => {
    if (row?.triedAt === null || row?.triedAt === undefined) return true
    // v0.1: Date.now() - s.tried > snapMaxAge(c)
    return now - Date.parse(row.triedAt) > (cam.onBattery ? BATTERY_MS : WIRED_MS)
  }

  /** True if another row still points at the blob. */
  const blobInUse = async (
    ctx: PluginContext,
    blobId: string,
    cameraId: string,
  ): Promise<boolean> =>
    (
      await ctx.db
        .select({ id: t.snapshots.cameraId })
        .from(t.snapshots)
        .where(and(eq(t.snapshots.blobId, blobId), ne(t.snapshots.cameraId, cameraId)))
        .limit(1)
    ).length > 0 ||
    (
      await ctx.db
        .select({ id: t.clips.eventId })
        .from(t.clips)
        .where(eq(t.clips.blobId, blobId))
        .limit(1)
    ).length > 0

  async function upsertSnap(ctx: PluginContext, row: SnapRow): Promise<void> {
    const set = { blobId: row.blobId, takenAt: row.takenAt, triedAt: row.triedAt }
    await ctx.db
      .insert(t.snapshots)
      .values(row)
      .onConflictDoUpdate({ target: t.snapshots.cameraId, set })
  }

  /**
   * Marks a try, touching only `triedAt`: a snapshot kept since the row was read keeps its blob,
   * not the one it replaced (and deleted).
   */
  async function markTried(ctx: PluginContext, cameraId: string): Promise<void> {
    const triedAt = ctx.now().toISOString()
    await ctx.db
      .insert(t.snapshots)
      .values({ cameraId, blobId: null, takenAt: null, triedAt })
      .onConflictDoUpdate({ target: t.snapshots.cameraId, set: { triedAt } })
  }

  /**
   * One camera's photos are kept one at a time: each reads the row it replaces, so a forced and a
   * due snapshot landing together would leave the first one's blob with no row, for good.
   */
  const keeping = new Map<string, Promise<unknown>>()

  async function keepPhoto(
    ctx: PluginContext,
    cam: SourceCamera,
    photo: { data: Uint8Array; takenAt: Date },
  ): Promise<SnapRow | null> {
    const before = keeping.get(cam.id) ?? Promise.resolve()
    const mine = before.then(() => keepPhotoNow(ctx, cam, photo))
    const settled = mine.then(
      () => undefined,
      () => undefined,
    )
    keeping.set(cam.id, settled)
    try {
      return await mine
    } finally {
      if (keeping.get(cam.id) === settled) keeping.delete(cam.id)
    }
  }

  async function keepPhotoNow(
    ctx: PluginContext,
    cam: SourceCamera,
    photo: { data: Uint8Array; takenAt: Date },
  ): Promise<SnapRow | null> {
    const row = await snapRow(ctx, cam.id)
    const takenAt = photo.takenAt.toISOString()
    let blobId: string
    try {
      blobId = (await ctx.blobs.put(photo.data)).id
    } catch (err) {
      if (err instanceof ActionError) throw new CameraError("The camera's snapshot isn't an image.")
      throw err
    }
    const next: SnapRow = {
      cameraId: cam.id,
      blobId,
      takenAt,
      triedAt: row?.triedAt ?? ctx.now().toISOString(),
    }
    await upsertSnap(ctx, next)
    const old = row?.blobId
    if (old != null && old !== blobId && !(await blobInUse(ctx, old, cam.id)))
      await ctx.blobs.delete(old)
    emit(ctx, 'snapshot')
    ctx.log.info({ camera: cam.id, bytes: photo.data.length }, 'Ring snapshot stored')
    return next
  }

  /**
   * A camera's snapshot:
   * - "force": a fresh one now (v0.1's ?force=1);
   * - "due": a fresh one only when the battery rule allows, else the latest;
   * - "latest": the latest, or "due" when there's none.
   * Fails only when forced; otherwise a failure answers the latest.
   */
  async function snapshot(
    ctx: PluginContext,
    cam: SourceCamera,
    how: 'force' | 'due' | 'latest',
  ): Promise<SnapRow | null> {
    const row = await snapRow(ctx, cam.id)
    if (how === 'latest' && row?.blobId != null) return row
    if (how !== 'force' && !isDue(cam, row, ctx.now().getTime())) return row
    const force = how === 'force'
    const key = `${cam.id}:${force ? 'force' : 'cached'}`
    const running = snapping.get(key)
    if (running !== undefined) return await running
    const task = (async () => {
      await markTried(ctx, cam.id)
      try {
        const photo = await source.snapshot(ctx, cam)
        if (photo === null) return row
        return await keepPhoto(ctx, cam, photo)
      } catch (err) {
        if (force || !(err instanceof SourceError || err instanceof CameraError)) throw err
        // The backoff's own refusal made no call: no failure to warn of (#1501).
        if (!(err instanceof SourceError && err.waiting)) {
          ctx.log.warn({ camera: cam.id, kind: err.name }, 'Ring snapshot failed')
        }
        return await snapRow(ctx, cam.id)
      }
    })().finally(() => snapping.delete(key))
    snapping.set(key, task)
    return await task
  }

  /** The snapshot with its bytes, for the chat; an ActionError when there's none. */
  async function photoOf(ctx: PluginContext, cam: SourceCamera, how: 'force' | 'due' | 'latest') {
    let row: SnapRow | null
    try {
      row = await snapshot(ctx, cam, how)
    } catch (err) {
      throw actionError(err, 'snapshot_failed')
    }
    const blob = row?.blobId == null ? null : await ctx.blobs.get(row.blobId)
    if (row?.takenAt == null || blob === null) {
      throw new ActionError('no_snapshot', 'Snapshot unavailable.', 503)
    }
    return {
      row: { ...row, blobId: blob.id, takenAt: row.takenAt },
      data: blob.data,
      type: blob.type === 'image/png' ? ('image/png' as const) : ('image/jpeg' as const),
    }
  }

  // ---- reading Ring ----

  /** The new dings and motion under 15 minutes old, oldest first. */
  const freshOf = (ctx: PluginContext, added: readonly SourceEvent[]): SourceEvent[] => {
    const now = ctx.now().getTime()
    return added
      .filter(
        (e) => (e.kind === 'ding' || e.kind === 'motion') && now - Date.parse(e.at) <= FRESH_MS,
      )
      .sort((a, b) => a.at.localeCompare(b.at))
  }

  /**
   * ring.ding or ring.motion for each fresh event at most 2 minutes old: ids and times, never
   * names or photos.
   */
  function announce(ctx: PluginContext, fresh: readonly SourceEvent[]): void {
    const now = ctx.now().getTime()
    for (const e of fresh) {
      if (now - Date.parse(e.at) > EVENT_FRESH_MS) continue
      const at = new Date(e.at).toISOString()
      if (e.kind === 'ding') ctx.emit(dingEvent, { cameraId: e.cameraId, eventId: e.id, at })
      else {
        ctx.emit(motionEvent, {
          cameraId: e.cameraId,
          eventId: e.id,
          person: isPerson(e.detection),
          at,
        })
      }
    }
  }

  /** Each fresh event: an alert with a fresh snapshot. */
  async function alertNew(ctx: PluginContext, fresh: SourceEvent[], cams: SourceCamera[]) {
    const photos = new Map<
      string,
      { mediaType: 'image/jpeg' | 'image/png'; data: Uint8Array } | null
    >()
    for (const e of fresh) {
      const cam = cams.find((c) => c.id === e.cameraId)
      const [alert, what] =
        e.kind === 'ding'
          ? [doorbell, '🛎️ Doorbell ring']
          : isPerson(e.detection)
            ? [person, '🚶 Person detected']
            : [motion, '👀 Motion']
      const text = `${what} — ${cam?.name ?? 'Camera'} at ${localShort(e.at, ctx.owner().timeZone)}`
      let photo = photos.get(e.cameraId)
      if (photo === undefined && cam !== undefined) {
        // One fresh snapshot per camera and poll, however many events came in.
        photo = await photoOf(ctx, cam, 'force').then(
          (p) => ({ mediaType: p.type, data: p.data }),
          () => null,
        )
        photos.set(e.cameraId, photo)
      }
      let status = await ctx.alerts.raise(alert, e.id, {
        text,
        ...(photo == null ? {} : { photo }),
      })
      // v0.1 sent the text alone when the photo didn't go.
      if (status === 'failed' && photo != null)
        status = await ctx.alerts.raise(alert, e.id, { text })
      ctx.log.info({ alert: alert.name, event: e.id, status, photo: photo != null }, 'Ring event')
    }
  }

  /** Drops events older than 90 days, with their clips. */
  async function prune(ctx: PluginContext): Promise<void> {
    const now = ctx.now().getTime()
    if (now - prunedAt < DAY_MS) return
    prunedAt = now
    const cutoff = new Date(now - KEEP_MS).toISOString()
    const old = await ctx.db
      .select({ id: t.events.id })
      .from(t.events)
      .where(lt(t.events.at, cutoff))
    if (old.length === 0) return
    const ids = old.map((e) => e.id)
    const gone = await ctx.db.select().from(t.clips).where(inArray(t.clips.eventId, ids))
    await ctx.db.batch([
      ctx.db.delete(t.clips).where(inArray(t.clips.eventId, ids)),
      ctx.db.delete(t.events).where(inArray(t.events.id, ids)),
    ])
    for (const c of gone) await ctx.blobs.delete(c.blobId)
    ctx.log.info({ events: ids.length, clips: gone.length }, 'dropped old Ring events')
  }

  /** One read: cameras, history, the connection, and alerts for new events. */
  async function pollOnce(ctx: PluginContext): Promise<void> {
    let cams: SourceCamera[]
    const added: SourceEvent[] = []
    let eventsChanged = false
    try {
      cams = await source.cameras(ctx)
      if (await storeCameras(ctx, cams)) emit(ctx, 'cameras')
      // Every camera is read before any event is kept: a ring stored by a read that then failed
      // on another camera would be known next time, and never alerted.
      const lists: SourceEvent[][] = []
      for (const cam of cams) lists.push(await source.history(ctx, cam, HISTORY))
      for (const list of lists) {
        const r = await storeEvents(ctx, list)
        added.push(...r.added)
        eventsChanged ||= r.changed
      }
    } catch (err) {
      if (!(err instanceof SourceError)) throw err
      await readFailed(ctx, err)
      return
    }
    failedReads = 0
    await writeState(ctx, { readAt: ctx.now().toISOString() })
    await setConnection(ctx, 'ok', null)
    if (eventsChanged) emit(ctx, 'events')
    if (added.length > 0) ctx.log.info({ added: added.length }, 'new Ring events')
    // The days the new events fell on, on the shared timeline (#1402): never fails the read.
    await keepDays(
      ctx,
      added.map((e) => ctx.dayOf(new Date(e.at))),
    )
    const fresh = freshOf(ctx, added)
    announce(ctx, fresh)
    await alertNew(ctx, fresh, cams)
    await source.sweep?.(ctx)
    await prune(ctx)
  }

  /** One read at a time: callers meanwhile share the running one. */
  const pollNow = (ctx: PluginContext): Promise<void> => {
    polling ??= pollOnce(ctx).finally(() => {
      polling = null
    })
    return polling
  }

  /**
   * A read with the token a sign-in has just stored. A read already running holds the old client,
   * so it is waited out rather than joined: joining it showed the old token's answer (a refusal,
   * say) until the next minute's poll.
   */
  async function pollAfterSignIn(ctx: PluginContext): Promise<void> {
    const running = polling
    if (running !== null) await running.catch(() => undefined)
    await pollNow(ctx)
  }

  /** Reads Ring first when the last read is old (for the tool and /ring). */
  async function freshen(ctx: PluginContext): Promise<void> {
    const readAt = (await readState(ctx)).readAt
    if (readAt !== null && ctx.now().getTime() - Date.parse(readAt) < STALE_MS) return
    await pollNow(ctx)
  }

  /** The camera asked for, or the first (v0.1's widget, tool and /ring use the first). */
  async function cameraFor(ctx: PluginContext, id?: string): Promise<CameraRow> {
    let rows = await cameraRows(ctx)
    if (rows.length === 0) {
      await pollNow(ctx)
      rows = await cameraRows(ctx)
    }
    const cam = id === undefined ? rows[0] : rows.find((c) => c.id === id)
    if (cam === undefined) {
      throw new ActionError(
        'no_camera',
        id === undefined ? 'No Ring cameras.' : 'No such camera.',
        404,
      )
    }
    return cam
  }

  async function view(ctx: PluginContext): Promise<Dashboard> {
    const state = await readState(ctx)
    const cameras = await cameraRows(ctx)
    const snaps = await Promise.all(cameras.map((c) => snapRow(ctx, c.id)))
    return {
      connection: state.connection,
      cameras: cameras.map((c, i) => {
        const s = snaps[i] ?? null
        return {
          ...asCamera(c),
          snapshot:
            s?.blobId != null && s.takenAt !== null
              ? { cameraId: c.id, id: s.blobId, takenAt: s.takenAt }
              : null,
        }
      }),
      events: (await latestEvents(ctx, DASHBOARD_EVENTS)).map((e) => ({
        id: e.id,
        cameraId: e.cameraId,
        kind: e.kind,
        detection: e.detection,
        at: e.at,
        recording: e.recording,
      })),
      updatedAt: state.readAt,
    }
  }

  // ---- alerts (ADR-0015; v0.1's switches ring_ding, ring_person, ring_motion, ring_server_down
  // are all on by default). An event's alert has no buttons and nothing resolves it, so core
  // closes it once it goes (#1191); the connection's stays open until Ring is reachable again ----

  const doorbell = defineAlert({
    name: 'ring.doorbell',
    title: 'Doorbell rings',
    description: 'Sends each doorbell ring with a fresh snapshot.',
    closeOnSend: true,
  })
  const person = defineAlert({
    name: 'ring.person',
    title: 'Person at a camera',
    description: 'Sends motion where Ring saw a person, with a fresh snapshot.',
    closeOnSend: true,
  })
  const motion = defineAlert({
    name: 'ring.motion',
    title: 'Other motion',
    description: 'Sends other motion (a car, an animal, anything), with a fresh snapshot.',
    closeOnSend: true,
  })
  const connectionDown = defineAlert({
    name: 'ring.connectionDown',
    title: 'Ring connection down',
    description:
      "Says when Ring can't be reached or wants a new sign-in, and again when it's back.",
  })

  // ---- the /ring command (v0.1's) ----

  async function snapReply(ctx: PluginContext, fresh: boolean): Promise<CommandReply> {
    await freshen(ctx)
    const [cam] = await cameraRows(ctx)
    if (cam === undefined) return { text: 'No Ring cameras' }
    let photo: Awaited<ReturnType<typeof photoOf>>
    try {
      photo = await photoOf(ctx, asCamera(cam), fresh ? 'force' : 'due')
    } catch (err) {
      if (!(err instanceof ActionError)) throw err
      return { text: `Snapshot unavailable: ${short(err.message, 120)}` }
    }
    const tz = ctx.owner().timeZone
    return {
      text: `📷 ${cam.name} — ${localFull(photo.row.takenAt, tz)} · battery ${cam.battery ?? '?'}%`,
      photo: { mediaType: photo.type, data: photo.data },
      buttons: [
        [
          { text: '🔄 Fresh snapshot', command: '/ring snap new' },
          { text: '📋 Events', command: '/ring events' },
        ],
      ],
    }
  }

  async function eventsReply(ctx: PluginContext): Promise<CommandReply> {
    await freshen(ctx)
    const tz = ctx.owner().timeZone
    const lines: string[] = []
    for (const c of await cameraRows(ctx)) {
      lines.push(
        `**${c.name}**`,
        ...(await latestEvents(ctx, 8, c.id)).map(
          (e) =>
            `- ${localShort(e.at, tz)} — ${e.kind}${e.detection === null ? '' : ` (${e.detection})`}`,
        ),
      )
    }
    return {
      text: lines.length === 0 ? 'No events' : lines.join('\n'),
      buttons: [[{ text: '📷 Snapshot', command: '/ring snap' }]],
    }
  }

  return definePlugin({
    manifest,
    knows: { dailyLine, emptyLines: [NO_EVENTS_LINE] },
    // The shared timeline (#1402, server/timeline.ts): rings and motion by camera id, and their
    // day counts, which outlive the 90 days ring_events keeps.
    timeline: { backfill },
    // The latest still (#388), as the widget captions it, and the rail's line (#1272, line.ts):
    // from what is stored only.
    glance: async (viewId, ctx) => {
      if (viewId === RING_STILL_VIEW) {
        return latestStill(await view(ctx), ctx.now(), ctx.owner().timeZone)
      }
      return viewId === FREE_LINE_VIEW ? await ringLine(ctx) : null
    },
    // From the stored connection and token, never Ring itself (#206): the poll reads Ring every
    // minute. A home with no token needs the sign-in, whatever the last poll saw.
    status: async (ctx) => {
      const { connection } = await readState(ctx)
      if (connection.status === 'reauth_needed') return needsSetup(REAUTH_MESSAGE)
      const noToken = opts.source === undefined && (await readToken(ctx)) === null
      if (connection.status === 'signed_out' || noToken) return needsSetup(SIGNED_OUT_MESSAGE)
      // Ring's own words (a library's error) stay in the widget and the log: Silas gets this.
      if (connection.status === 'down') return failing("Ring isn't answering.")
      return READY
    },
    actions: [
      implement(eventsAction, async ({ limit }, ctx) => {
        await freshen(ctx)
        const tz = ctx.owner().timeZone
        return {
          ok: true as const,
          cameras: await Promise.all(
            (await cameraRows(ctx)).map(async (c) => ({
              name: c.name,
              battery: c.battery,
              events: (await latestEvents(ctx, limit, c.id)).map((e) => ({
                what: label(e.kind, e.detection),
                at: e.at,
                local: localShort(e.at, tz),
              })),
            })),
          ),
        }
      }),

      implement(snapshotAction, async ({ fresh }, ctx) => {
        const cam = await cameraFor(ctx)
        const photo = await photoOf(ctx, asCamera(cam), fresh ? 'force' : 'latest')
        return {
          ok: true as const,
          camera: cam.name,
          takenAt: photo.row.takenAt,
          battery: cam.battery,
          chatPhoto: { type: photo.type, data: bufferBase64(photo.data) },
        }
      }),

      implement(dashboard, async ({ stored }, ctx) => {
        // What is stored, at once (#1301): the body shows it while the full read below is on its
        // way. It reads nothing from Ring and waits for no snapshot.
        if (stored === true) return await view(ctx)
        if ((await readState(ctx)).readAt === null) await pollNow(ctx)
        // A fresh snapshot only when the battery rule allows one, never forced.
        const due = Promise.all(
          (await cameraRows(ctx)).map((c) =>
            snapshot(ctx, asCamera(c), 'due').catch((err: unknown) => {
              ctx.log.warn({ camera: c.id, kind: (err as Error).name }, 'Ring snapshot failed')
            }),
          ),
        )
        await waitAtMost(due, DASHBOARD_WAIT_MS)
        return await view(ctx)
      }),

      implement(image, async ({ id }, ctx) => {
        const blob = await ctx.blobs.get(id)
        if (!blob?.type.startsWith('image/')) {
          throw new ActionError(
            'not_found',
            'That snapshot is gone; ask for the dashboard again.',
            404,
          )
        }
        return { type: blob.type, data: bufferBase64(blob.data) }
      }),

      implement(takeSnapshot, async ({ cameraId }, ctx) => {
        const cam = await cameraFor(ctx, cameraId)
        const photo = await photoOf(ctx, asCamera(cam), 'force')
        return { cameraId: cam.id, id: photo.row.blobId, takenAt: photo.row.takenAt }
      }),

      implement(clip, async ({ eventId }, ctx) => {
        const [cached] = await ctx.db.select().from(t.clips).where(eq(t.clips.eventId, eventId))
        if (cached !== undefined) {
          const blob = await ctx.blobs.get(cached.blobId)
          if (blob !== null) return { type: 'video/mp4' as const, data: bufferBase64(blob.data) }
        }
        const [event] = await ctx.db.select().from(t.events).where(eq(t.events.id, eventId))
        if (event === undefined) throw new ActionError('not_found', 'No such event.', 404)
        let bytes: Uint8Array | null
        try {
          bytes = await source.clip(ctx, event.cameraId, eventId)
        } catch (err) {
          throw actionError(err, 'clip_failed')
        }
        if (bytes === null) throw new ActionError('no_clip', NO_CLIP, 404)
        try {
          const { id } = await ctx.blobs.put(bytes)
          const row = { eventId, blobId: id, savedAt: ctx.now().toISOString() }
          await ctx.db
            .insert(t.clips)
            .values(row)
            .onConflictDoUpdate({ target: t.clips.eventId, set: row })
          ctx.log.info({ event: eventId, bytes: bytes.length }, 'Ring clip kept')
        } catch (err) {
          // Not an MP4: played this once, fetched again next time (one too big is refused before here).
          if (!(err instanceof ActionError)) throw err
          ctx.log.warn(
            { event: eventId, bytes: bytes.length, code: err.code },
            'Ring clip not kept',
          )
        }
        return { type: 'video/mp4' as const, data: bufferBase64(bytes) }
      }),

      implement(liveStart, async ({ cameraId, offer }, ctx) => {
        if (source.liveStart === undefined) {
          throw new ActionError('unsupported', 'Live view needs core’s own Ring client.', 409)
        }
        const cam = await cameraFor(ctx, cameraId)
        try {
          return await source.liveStart(ctx, cam.id, offer)
        } catch (err) {
          throw actionError(err, 'live_failed')
        }
      }),

      implement(liveEnd, async ({ session }, ctx) => {
        await source.liveEnd?.(ctx, session)
        return { ok: true as const }
      }),

      implement(signIn, async (input, ctx) => {
        const result = await signIns.run(ctx, input)
        if (result.status === 'signed_in') {
          failedReads = 0
          // Read Ring with the new token, so the widget shows it working; not for too long.
          await waitAtMost(pollAfterSignIn(ctx), 20_000)
        }
        return result
      }),
    ],
    events: [updated, dingEvent, motionEvent],
    jobs: [
      defineJob({
        name: 'ring.poll',
        description: 'Reads Ring: cameras and events, and sends doorbell and motion alerts.',
        schedule: '* * * * *',
        catchUp: false,
        quiet: true,
        timeoutMs: 120_000,
        run: pollNow,
      }),
    ],
    commands: [
      defineCommand({
        command: 'ring',
        description: 'The doorbell camera: snap, snap new or events',
        timeoutMs: 60_000,
        run: async (arg, ctx) => {
          const a = arg.trim()
          if (/^ev/i.test(a)) return await eventsReply(ctx)
          if (/^snap/i.test(a)) return await snapReply(ctx, /force|new/i.test(a))
          return {
            text: 'Usage: /ring snap | /ring events',
            buttons: [
              [
                { text: '📷 Snap', command: '/ring snap' },
                { text: '📋 Events', command: '/ring events' },
              ],
            ],
          }
        },
      }),
    ],
    alerts: [doorbell, person, motion, connectionDown],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default ringPlugin()
