// Ring on the server: a port of v0.1's Ring widget, its Ring server (widgets\ring\server.mjs) and
// the hub's Ring code (ring_events, ring_snapshot, /ring, watchRing), ADR-0012.
// - Shadow mode: v0.1's Ring server holds the only Ring client (the refresh token rotates), so
//   ring.import reads its API every minute: cameras, history and its cached snapshot. Core never
//   makes a Ring client then, refuses live view and sign-in, and sends no alert.
// - Write mode (after the cutover): core's own ring-client-api client (ring-client.ts). ring.poll
//   reads cameras and history every minute and raises the doorbell, person and motion alerts for
//   new events, with a fresh snapshot (ADR-0015), and ring.connectionDown while Ring can't be
//   reached or wants a new sign-in.
// - Snapshots follow v0.1's battery rule: a battery camera gets a fresh one at most once an hour
//   counted from the last try, a wired one every 25 s; only a forced one (Refresh, /ring snap new,
//   ring.snapshot, an alert) skips the wait. Photos and clips are blobs (ADR-0016).
// Logs carry ids, counts, statuses and durations: never tokens, emails, codes, URLs or names.
import {
  ActionError,
  defineAlert,
  defineCommand,
  defineJob,
  definePlugin,
  implement,
  type CommandReply,
  type PluginContext,
} from '@widgetbutler/sdk'
import { and, desc, eq, inArray, lt, ne, notInArray } from 'drizzle-orm'
import {
  clip,
  dashboard,
  events as eventsAction,
  image,
  liveEnd,
  liveStart,
  signIn,
  snapshot as snapshotAction,
  takeSnapshot,
  updated,
  type Dashboard,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { isPerson, label, localFull, localShort, short, toBase64 } from './format.ts'
import { LEGACY_URL, LegacyRing, type Fetch } from './legacy.ts'
import { CoreRing, createRingApi, type RingApiFactory } from './ring-client.ts'
import * as t from './schema.ts'
import { createRestClient, SignIns, type RestClientFactory } from './sign-in.ts'
import {
  CameraError,
  SourceError,
  type RingSource,
  type SourceCamera,
  type SourceEvent,
} from './source.ts'

/** Events read per camera each minute. */
const HISTORY = 30
/** Events the widget lists. */
const DASHBOARD_EVENTS = 15
/** v0.1's snapshot cache: a battery camera at most hourly, a wired one every 25 s. */
export const BATTERY_MS = 60 * 60_000
export const WIRED_MS = 25_000
/** Only events younger than this alert, so the first poll after the cutover sends nothing old. */
export const FRESH_MS = 15 * 60_000
/** ring.events and /ring read Ring first when the last read is older than this. */
const STALE_MS = 90_000
/** How long the dashboard waits for a due snapshot before answering with the one it has. */
const DASHBOARD_WAIT_MS = 8_000
/** Events (and their clips) older than this are dropped. */
const KEEP_MS = 90 * 24 * 60 * 60_000
const DAY_MS = 24 * 60 * 60_000

const NO_CLIP = 'Clip not available. Recorded clips need a Ring Protect subscription.'
const REAUTH_ALERT = 'Ring needs a new sign-in with 2FA: open the Ring widget.'

type CameraRow = typeof t.cameras.$inferSelect
type SnapRow = typeof t.snapshots.$inferSelect
type Connection = Dashboard['connection']

export interface RingOptions {
  /** Reads Ring from this in every mode; tests use it for the plugin's own logic. */
  source?: RingSource
  /** v0.1's Ring server (shadow mode); tests pass a local test server. */
  legacyUrl?: string
  /** HTTP for v0.1's server and clip downloads; tests pass their own. */
  fetch?: Fetch
  /** Makes core's Ring client (write mode); tests pass a fake Ring. */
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

/** An expected failure as the caller sees it. */
function actionError(err: unknown, code: string): unknown {
  if (err instanceof SourceError) return new ActionError(err.status, err.message, 503)
  if (err instanceof CameraError) return new ActionError(code, err.message, 503)
  return err
}

export function ringPlugin(opts: RingOptions = {}) {
  const fetchFn: Fetch = opts.fetch ?? ((input, init) => fetch(input, init))
  const legacy = new LegacyRing(opts.legacyUrl ?? LEGACY_URL, fetchFn)
  const core = new CoreRing({ factory: opts.ringApiFactory ?? createRingApi, fetch: fetchFn })
  const signIns = new SignIns(opts.restClientFactory ?? createRestClient, core)
  const sourceFor = (ctx: PluginContext): RingSource =>
    opts.source ?? (ctx.mode() === 'shadow' ? legacy : core)

  // Per core run.
  let polling: Promise<void> | null = null
  /** Failed reads in a row: the connection shows "down" from the second (one blip isn't). */
  let failedReads = 0
  /** Shadow mode: when v0.1 was last asked for each camera's snapshot. */
  const askedV01 = new Map<string, number>()
  const snapping = new Map<string, Promise<SnapRow | null>>()
  let prunedAt = -Infinity

  // ---- tables ----

  const cameraRows = (ctx: PluginContext): CameraRow[] => {
    const rows = ctx.db.select().from(t.cameras).orderBy(t.cameras.position).all()
    for (const r of rows) core.names.add(r.name)
    return rows
  }

  const snapRow = (ctx: PluginContext, cameraId: string): SnapRow | null =>
    ctx.db.select().from(t.snapshots).where(eq(t.snapshots.cameraId, cameraId)).get() ?? null

  const latestEvents = (ctx: PluginContext, limit: number, cameraId?: string) =>
    ctx.db
      .select()
      .from(t.events)
      .where(cameraId === undefined ? undefined : eq(t.events.cameraId, cameraId))
      .orderBy(desc(t.events.at), desc(t.events.id))
      .limit(limit)
      .all()

  function readState(ctx: PluginContext): {
    connection: Connection
    readAt: string | null
  } {
    const row = ctx.db.select().from(t.state).where(eq(t.state.id, 1)).get()
    return row === undefined
      ? { connection: { status: 'ok', since: null, message: null }, readAt: null }
      : {
          connection: { status: row.connection, since: row.since, message: row.message },
          readAt: row.readAt,
        }
  }

  function writeState(
    ctx: PluginContext,
    patch: Partial<Omit<typeof t.state.$inferInsert, 'id'>>,
  ): void {
    const cur = readState(ctx)
    const row = {
      connection: cur.connection.status,
      since: cur.connection.since,
      message: cur.connection.message,
      readAt: cur.readAt,
      ...patch,
    }
    ctx.db
      .insert(t.state)
      .values({ id: 1, ...row })
      .onConflictDoUpdate({ target: t.state.id, set: row })
      .run()
  }

  const emit = (ctx: PluginContext, what: 'events' | 'snapshot' | 'connection' | 'cameras') => {
    ctx.emit(updated, { at: ctx.now().toISOString(), what })
  }

  /** Keeps Ring's camera list, in its order. Answers whether anything changed. */
  async function storeCameras(ctx: PluginContext, cams: SourceCamera[]): Promise<boolean> {
    const now = ctx.now().toISOString()
    const before = cameraRows(ctx)
    const key = (c: Omit<CameraRow, 'updatedAt'>) =>
      JSON.stringify([c.id, c.position, c.name, c.model, c.battery, c.onBattery])
    const next = cams.map((c, position) => ({ ...c, position }))
    const changed =
      before.length !== next.length || before.some((b, i) => key(b) !== key(next[i] ?? b))
    if (!changed) return false
    for (const c of cams) core.names.add(c.name)
    // A camera Ring no longer lists goes, with its snapshot (never on an empty list).
    const ids = next.map((c) => c.id)
    const gone =
      next.length === 0
        ? []
        : ctx.db.select().from(t.snapshots).where(notInArray(t.snapshots.cameraId, ids)).all()
    ctx.db.transaction((tx) => {
      for (const c of next) {
        const row = { ...c, updatedAt: now }
        tx.insert(t.cameras)
          .values(row)
          .onConflictDoUpdate({ target: t.cameras.id, set: row })
          .run()
      }
      if (next.length > 0) {
        tx.delete(t.cameras).where(notInArray(t.cameras.id, ids)).run()
        tx.delete(t.snapshots).where(notInArray(t.snapshots.cameraId, ids)).run()
      }
    })
    for (const s of gone) {
      if (s.blobId !== null && !blobInUse(ctx, s.blobId, s.cameraId))
        await ctx.blobs.delete(s.blobId)
    }
    return true
  }

  /** Keeps new events and recording changes. Answers the new ones. */
  function storeEvents(
    ctx: PluginContext,
    list: SourceEvent[],
    source: RingSource['name'],
  ): { added: SourceEvent[]; changed: boolean } {
    if (list.length === 0) return { added: [], changed: false }
    const known = new Map(
      ctx.db
        .select({ id: t.events.id, recording: t.events.recording })
        .from(t.events)
        .where(
          inArray(
            t.events.id,
            list.map((e) => e.id),
          ),
        )
        .all()
        .map((r) => [r.id, r.recording]),
    )
    const added: SourceEvent[] = []
    let changed = false
    ctx.db.transaction((tx) => {
      for (const e of list) {
        if (!known.has(e.id)) {
          tx.insert(t.events)
            .values({ ...e, source })
            .onConflictDoNothing()
            .run()
          known.set(e.id, e.recording)
          added.push(e)
          changed = true
        } else if (known.get(e.id) !== e.recording && e.recording !== null) {
          tx.update(t.events).set({ recording: e.recording }).where(eq(t.events.id, e.id)).run()
          known.set(e.id, e.recording)
          changed = true
        }
      }
    })
    return { added, changed }
  }

  // ---- connection ----

  const alertText = (status: Connection['status'], message: string | null): string | null =>
    status === 'ok'
      ? null
      : status === 'down'
        ? `Ring connection down: ${message ?? 'no answer'}`
        : REAUTH_ALERT

  async function setConnection(
    ctx: PluginContext,
    status: Connection['status'],
    message: string | null,
  ): Promise<void> {
    const cur = readState(ctx).connection
    if (cur.status !== status || cur.message !== message || cur.since === null) {
      writeState(ctx, {
        connection: status,
        since: cur.status !== status || cur.since === null ? ctx.now().toISOString() : cur.since,
        message,
      })
      emit(ctx, 'connection')
      if (cur.status !== status) ctx.log.info({ status }, 'Ring connection changed')
    }
    // Shadow mode: v0.1 still alerts (core would answer "shadow" anyway).
    if (ctx.mode() !== 'write') return
    if (status === 'ok') {
      if (cur.status !== 'ok') {
        await ctx.alerts.resolve(connectionDown, 'server', { text: 'Ring is reachable again.' })
      }
      return
    }
    const text = alertText(status, message) ?? ''
    const before = alertText(cur.status, cur.message)
    // One alert at a time for the key: a new kind of trouble replaces the last one's.
    if (before !== null && cur.status !== status && before !== text) {
      await ctx.alerts.resolve(connectionDown, 'server')
    }
    await ctx.alerts.raise(connectionDown, 'server', { text })
  }

  async function readFailed(ctx: PluginContext, err: SourceError): Promise<void> {
    failedReads++
    ctx.log.warn(
      { status: err.status, reason: err.message, inARow: failedReads },
      'Ring read failed',
    )
    const cur = readState(ctx).connection
    if (err.status === 'down' && cur.status === 'ok' && cur.since !== null && failedReads < 2)
      return
    await setConnection(ctx, err.status, err.message)
  }

  // ---- snapshots ----

  const isDue = (cam: SourceCamera, row: SnapRow | null, now: number): boolean => {
    if (row?.triedAt === null || row?.triedAt === undefined) return true
    // v0.1: Date.now() - s.tried > snapMaxAge(c)
    return now - Date.parse(row.triedAt) > (cam.onBattery ? BATTERY_MS : WIRED_MS)
  }

  /** True if another row still points at the blob. */
  const blobInUse = (ctx: PluginContext, blobId: string, cameraId: string): boolean =>
    ctx.db
      .select({ id: t.snapshots.cameraId })
      .from(t.snapshots)
      .where(and(eq(t.snapshots.blobId, blobId), ne(t.snapshots.cameraId, cameraId)))
      .get() !== undefined ||
    ctx.db.select({ id: t.clips.eventId }).from(t.clips).where(eq(t.clips.blobId, blobId)).get() !==
      undefined

  function upsertSnap(ctx: PluginContext, row: SnapRow): void {
    const set = { blobId: row.blobId, takenAt: row.takenAt, triedAt: row.triedAt }
    ctx.db
      .insert(t.snapshots)
      .values(row)
      .onConflictDoUpdate({ target: t.snapshots.cameraId, set })
      .run()
  }

  async function keepPhoto(
    ctx: PluginContext,
    cam: SourceCamera,
    photo: { data: Uint8Array; takenAt: Date },
    source: RingSource['name'],
  ): Promise<SnapRow | null> {
    const row = snapRow(ctx, cam.id)
    const takenAt = photo.takenAt.toISOString()
    // v0.1 answers with its cached photo until it takes a new one: keep it once.
    if (source === 'v0.1' && row?.blobId != null && row.takenAt === takenAt) return row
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
      // In shadow mode v0.1 decides when to try; its photo's time stands in for its last try,
      // so the hour after the cutover counts from it.
      triedAt: source === 'v0.1' ? takenAt : (row?.triedAt ?? ctx.now().toISOString()),
    }
    upsertSnap(ctx, next)
    const old = row?.blobId
    if (old != null && old !== blobId && !blobInUse(ctx, old, cam.id)) await ctx.blobs.delete(old)
    emit(ctx, 'snapshot')
    ctx.log.info({ camera: cam.id, bytes: photo.data.length }, 'Ring snapshot stored')
    return next
  }

  /**
   * A camera's snapshot:
   * - "force": a fresh one now (v0.1's ?force=1);
   * - "due": a fresh one only when the battery rule allows, else the latest;
   * - "latest": the latest, or "due" when there's none;
   * - "import": shadow mode's minute import, v0.1's cached photo.
   * Fails only when forced; otherwise a failure answers the latest.
   */
  async function snapshot(
    ctx: PluginContext,
    cam: SourceCamera,
    how: 'force' | 'due' | 'latest' | 'import',
  ): Promise<SnapRow | null> {
    const source = sourceFor(ctx)
    const row = snapRow(ctx, cam.id)
    if (how === 'latest' && row?.blobId != null) return row
    const now = ctx.now().getTime()
    if (how === 'due' || how === 'latest') {
      // v0.1 applies the battery rule itself; it's asked at most as often as for a wired camera.
      const due =
        source.name === 'v0.1'
          ? now - (askedV01.get(cam.id) ?? -Infinity) > WIRED_MS
          : isDue(cam, row, now)
      if (!due) return row
    }
    const force = how === 'force'
    const key = `${cam.id}:${force ? 'force' : 'cached'}`
    const running = snapping.get(key)
    if (running !== undefined) return await running
    const task = (async () => {
      if (source.name === 'v0.1') askedV01.set(cam.id, now)
      else
        upsertSnap(ctx, {
          ...(row ?? { cameraId: cam.id, blobId: null, takenAt: null }),
          triedAt: ctx.now().toISOString(),
        })
      try {
        const photo = await source.snapshot(ctx, cam, { force: force || source.name === 'core' })
        if (photo === null) return row
        return await keepPhoto(ctx, cam, photo, source.name)
      } catch (err) {
        if (force || !(err instanceof SourceError || err instanceof CameraError)) throw err
        ctx.log.warn({ camera: cam.id, kind: err.name }, 'Ring snapshot failed')
        return snapRow(ctx, cam.id)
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

  /** Every new ding and motion under 15 minutes old: an alert with a fresh snapshot. */
  async function alertNew(ctx: PluginContext, added: SourceEvent[], cams: SourceCamera[]) {
    const now = ctx.now().getTime()
    const fresh = added
      .filter(
        (e) => (e.kind === 'ding' || e.kind === 'motion') && now - Date.parse(e.at) <= FRESH_MS,
      )
      .sort((a, b) => a.at.localeCompare(b.at))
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
    const old = ctx.db
      .select({ id: t.events.id })
      .from(t.events)
      .where(lt(t.events.at, cutoff))
      .all()
    if (old.length === 0) return
    const ids = old.map((e) => e.id)
    const gone = ctx.db.select().from(t.clips).where(inArray(t.clips.eventId, ids)).all()
    ctx.db.transaction((tx) => {
      tx.delete(t.clips).where(inArray(t.clips.eventId, ids)).run()
      tx.delete(t.events).where(inArray(t.events.id, ids)).run()
    })
    for (const c of gone) await ctx.blobs.delete(c.blobId)
    ctx.log.info({ events: ids.length, clips: gone.length }, 'dropped old Ring events')
  }

  /** One read: cameras, history, the connection, and (by mode) the snapshot import or alerts. */
  async function pollOnce(ctx: PluginContext): Promise<void> {
    const source = sourceFor(ctx)
    let cams: SourceCamera[]
    const added: SourceEvent[] = []
    let eventsChanged = false
    try {
      cams = await source.cameras(ctx)
      if (await storeCameras(ctx, cams)) emit(ctx, 'cameras')
      for (const cam of cams) {
        const r = storeEvents(ctx, await source.history(ctx, cam, HISTORY), source.name)
        added.push(...r.added)
        eventsChanged ||= r.changed
      }
    } catch (err) {
      if (!(err instanceof SourceError)) throw err
      await readFailed(ctx, err)
      return
    }
    failedReads = 0
    writeState(ctx, { readAt: ctx.now().toISOString() })
    await setConnection(ctx, 'ok', null)
    if (eventsChanged) emit(ctx, 'events')
    if (added.length > 0)
      ctx.log.info({ added: added.length, source: source.name }, 'new Ring events')
    if (source.name === 'v0.1') {
      for (const cam of cams) await snapshot(ctx, cam, 'import')
    } else if (ctx.mode() === 'write') {
      await alertNew(ctx, added, cams)
    }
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

  /** Reads Ring first when the last read is old (for the tool and /ring). */
  async function freshen(ctx: PluginContext): Promise<void> {
    const readAt = readState(ctx).readAt
    if (readAt !== null && ctx.now().getTime() - Date.parse(readAt) < STALE_MS) return
    await pollNow(ctx)
  }

  /** The camera asked for, or the first (v0.1's widget, tool and /ring use the first). */
  async function cameraFor(ctx: PluginContext, id?: string): Promise<CameraRow> {
    let rows = cameraRows(ctx)
    if (rows.length === 0) {
      await pollNow(ctx)
      rows = cameraRows(ctx)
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

  function view(ctx: PluginContext): Dashboard {
    const state = readState(ctx)
    return {
      mode: ctx.mode(),
      connection: state.connection,
      cameras: cameraRows(ctx).map((c) => {
        const s = snapRow(ctx, c.id)
        return {
          ...asCamera(c),
          snapshot:
            s?.blobId != null && s.takenAt !== null
              ? { cameraId: c.id, id: s.blobId, takenAt: s.takenAt }
              : null,
        }
      }),
      events: latestEvents(ctx, DASHBOARD_EVENTS).map((e) => ({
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

  const refuseInShadow = (ctx: PluginContext, what: string) => {
    if (ctx.mode() === 'shadow') {
      throw new ActionError(
        'read_only',
        `${what} works after the cutover: v0.1's Ring server holds the Ring sign-in until then.`,
        409,
      )
    }
  }

  // ---- alerts (ADR-0015; v0.1's switches ring_ding, ring_person, ring_motion, ring_server_down
  // are all on by default) ----

  const doorbell = defineAlert({
    name: 'ring.doorbell',
    title: 'Doorbell rings',
    description: 'Sends each doorbell ring with a fresh snapshot.',
  })
  const person = defineAlert({
    name: 'ring.person',
    title: 'Person at a camera',
    description: 'Sends motion where Ring saw a person, with a fresh snapshot.',
  })
  const motion = defineAlert({
    name: 'ring.motion',
    title: 'Other motion',
    description: 'Sends other motion (a car, an animal, anything), with a fresh snapshot.',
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
    const cam = cameraRows(ctx)[0]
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
    const lines = cameraRows(ctx).flatMap((c) => [
      `**${c.name}**`,
      ...latestEvents(ctx, 8, c.id).map(
        (e) =>
          `- ${localShort(e.at, tz)} — ${e.kind}${e.detection === null ? '' : ` (${e.detection})`}`,
      ),
    ])
    return {
      text: lines.length === 0 ? 'No events' : lines.join('\n'),
      buttons: [[{ text: '📷 Snapshot', command: '/ring snap' }]],
    }
  }

  return definePlugin({
    manifest,
    actions: [
      implement(eventsAction, async ({ limit }, ctx) => {
        await freshen(ctx)
        const tz = ctx.owner().timeZone
        return {
          ok: true as const,
          cameras: cameraRows(ctx).map((c) => ({
            name: c.name,
            battery: c.battery,
            events: latestEvents(ctx, limit, c.id).map((e) => ({
              what: label(e.kind, e.detection),
              at: e.at,
              local: localShort(e.at, tz),
            })),
          })),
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
          chatPhoto: { type: photo.type, data: toBase64(photo.data) },
        }
      }),

      implement(dashboard, async (_input, ctx) => {
        if (readState(ctx).readAt === null) await pollNow(ctx)
        // A fresh snapshot only when the battery rule allows one, never forced.
        const due = Promise.all(
          cameraRows(ctx).map((c) =>
            snapshot(ctx, asCamera(c), 'due').catch((err: unknown) => {
              ctx.log.warn({ camera: c.id, kind: (err as Error).name }, 'Ring snapshot failed')
            }),
          ),
        )
        await waitAtMost(due, DASHBOARD_WAIT_MS)
        return view(ctx)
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
        return { type: blob.type, data: toBase64(blob.data) }
      }),

      implement(takeSnapshot, async ({ cameraId }, ctx) => {
        const cam = await cameraFor(ctx, cameraId)
        const photo = await photoOf(ctx, asCamera(cam), 'force')
        return { cameraId: cam.id, id: photo.row.blobId, takenAt: photo.row.takenAt }
      }),

      implement(clip, async ({ eventId }, ctx) => {
        const cached = ctx.db.select().from(t.clips).where(eq(t.clips.eventId, eventId)).get()
        if (cached !== undefined) {
          const blob = await ctx.blobs.get(cached.blobId)
          if (blob !== null) return { type: 'video/mp4' as const, data: toBase64(blob.data) }
        }
        const event = ctx.db.select().from(t.events).where(eq(t.events.id, eventId)).get()
        if (event === undefined) throw new ActionError('not_found', 'No such event.', 404)
        let bytes: Uint8Array | null
        try {
          bytes = await sourceFor(ctx).clip(ctx, event.cameraId, eventId)
        } catch (err) {
          throw actionError(err, 'clip_failed')
        }
        if (bytes === null) throw new ActionError('no_clip', NO_CLIP, 404)
        try {
          const { id } = await ctx.blobs.put(bytes)
          const row = { eventId, blobId: id, savedAt: ctx.now().toISOString() }
          ctx.db
            .insert(t.clips)
            .values(row)
            .onConflictDoUpdate({ target: t.clips.eventId, set: row })
            .run()
          ctx.log.info({ event: eventId, bytes: bytes.length }, 'Ring clip kept')
        } catch (err) {
          // Too big or not an MP4: played this once, fetched again next time.
          if (!(err instanceof ActionError)) throw err
          ctx.log.warn(
            { event: eventId, bytes: bytes.length, code: err.code },
            'Ring clip not kept',
          )
        }
        return { type: 'video/mp4' as const, data: toBase64(bytes) }
      }),

      implement(liveStart, async ({ cameraId, offer }, ctx) => {
        refuseInShadow(ctx, 'Live view')
        const source = sourceFor(ctx)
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
        refuseInShadow(ctx, 'Live view')
        await sourceFor(ctx).liveEnd?.(ctx, session)
        return { ok: true as const }
      }),

      implement(signIn, async (input, ctx) => {
        refuseInShadow(ctx, 'Signing in to Ring')
        const result = await signIns.run(ctx, input)
        if (result.status === 'signed_in') {
          failedReads = 0
          // Read Ring with the new token, so the widget shows it working; not for too long.
          await waitAtMost(pollNow(ctx), 20_000)
        }
        return result
      }),
    ],
    events: [updated],
    jobs: [
      defineJob({
        name: 'ring.import',
        description: "Reads v0.1's Ring server: cameras, events and its snapshot (shadow mode).",
        schedule: '* * * * *',
        catchUp: false,
        quiet: true,
        mode: 'shadow',
        timeoutMs: 120_000,
        run: pollNow,
      }),
      defineJob({
        name: 'ring.poll',
        description: 'Reads Ring: cameras and events, and sends doorbell and motion alerts.',
        schedule: '* * * * *',
        catchUp: false,
        quiet: true,
        mode: 'write',
        timeoutMs: 120_000,
        run: pollNow,
      }),
    ],
    commands: [
      defineCommand({
        command: 'ring',
        description: 'snap | snap new | events: the doorbell camera',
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
