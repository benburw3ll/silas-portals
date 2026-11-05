// WHOOP on the server (a port of v0.1's WHOOP widget, ADR-0012).
// - Shadow mode: v0.1 still holds the rotating refresh token, so this plugin never calls WHOOP.
//   whoop.import re-reads v0.1's data\whoop\latest.json every 5 minutes (and before each read)
//   and keeps it as the snapshot. Core refuses the plugin's token writes and sign-ins (ADR-0016).
// - Write mode (after the cutover moved the token into core's secrets): whoop.fetch refreshes
//   the token when it is about to expire and builds the snapshot from WHOOP's API every 15
//   minutes, exactly as v0.1's whoop-fetch.ps1 did. whoop.connect signs in again through
//   core's callback on port 8767 when WHOOP asks for it.
// The snapshot lives in the database only (ADR-0013). Logs carry statuses and HTTP codes, never
// health values or tokens.
import {
  ActionError,
  defineJob,
  definePlugin,
  implement,
  type PluginContext,
} from '@widgetbutler/sdk'
import { eq } from 'drizzle-orm'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  connect,
  dashboard,
  data,
  refresh,
  Snapshot,
  updated,
  type Data,
  type Dashboard,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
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
import { snapshots } from './schema.ts'
import { normalizeLegacy, snapshot } from './snapshot.ts'

/** v0.1 fetched every 15 minutes; a snapshot older than that is fetched again on read. */
const STALE_MS = 15 * 60_000
const ROW = 1

interface Stored {
  snapshot: Snapshot
  source: 'v0.1' | 'core'
  savedAt: string
  legacyHash: string | null
}

function readStored(ctx: PluginContext): Stored | null {
  const row = ctx.db.select().from(snapshots).where(eq(snapshots.id, ROW)).get()
  if (row === undefined) return null
  const parsed = Snapshot.safeParse(JSON.parse(row.json))
  if (!parsed.success) return null
  return {
    snapshot: parsed.data,
    source: row.source === 'core' ? 'core' : 'v0.1',
    savedAt: row.savedAt,
    legacyHash: row.legacyHash,
  }
}

function store(
  ctx: PluginContext,
  snap: Snapshot,
  source: Stored['source'],
  legacyHash: string | null = null,
): void {
  const row = {
    json: JSON.stringify(snap),
    source,
    savedAt: ctx.now().toISOString(),
    legacyHash,
  }
  ctx.db
    .insert(snapshots)
    .values({ id: ROW, ...row })
    .onConflictDoUpdate({ target: snapshots.id, set: row })
    .run()
  ctx.emit(updated, { at: row.savedAt, status: snap.status })
}

/** The last good data a failing fetch keeps showing (v0.1's last_good). */
const lastGood = (prev: Snapshot | null): Data | undefined =>
  prev?.status === 'ok' ? prev : prev !== null && 'last_good' in prev ? prev.last_good : undefined

const isStale = (s: Stored | null, now: Date) =>
  s === null || now.getTime() - Date.parse(s.savedAt) >= STALE_MS

export function whoopPlugin(opts: { fetch?: Fetch } = {}) {
  const http: Fetch = opts.fetch ?? ((input, init) => fetch(input, init))
  /** One fetch at a time, like v0.1's WhoopWidgetFetch mutex. */
  let inflight: Promise<void> | null = null

  /** Shadow mode: keep v0.1's latest.json, when it changed. */
  async function importShadow(ctx: PluginContext): Promise<void> {
    if (ctx.legacyRoot === null) return
    let bytes: Buffer
    try {
      bytes = await readFile(join(ctx.legacyRoot, 'data', 'whoop', 'latest.json'))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
      throw err
    }
    const hash = createHash('sha256').update(bytes).digest('hex')
    if (readStored(ctx)?.legacyHash === hash) return
    let parsed: z.ZodSafeParseResult<Snapshot>
    try {
      const text = bytes.toString('utf8').replace(/^\uFEFF/, '')
      parsed = Snapshot.safeParse(normalizeLegacy(JSON.parse(text)))
    } catch {
      ctx.log.warn({}, "v0.1's WHOOP snapshot isn't JSON (mid-write?); kept the last one")
      return
    }
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join('.')}:${i.code}`)
      ctx.log.warn({ issues }, "v0.1's WHOOP snapshot has an unexpected shape; kept the last one")
      return
    }
    store(ctx, parsed.data, 'v0.1', hash)
    ctx.log.info({ status: parsed.data.status }, 'imported v0.1 WHOOP snapshot')
  }

  /** Write mode: WFetch. A failure keeps the last good data, as v0.1 does. */
  async function fetchOnce(ctx: PluginContext): Promise<void> {
    const now = ctx.now().toISOString()
    const prev = readStored(ctx)?.snapshot ?? null
    const tokens = await readTokens(ctx)
    if (tokens?.refresh_token === null || tokens?.refresh_token === undefined) {
      store(ctx, { status: 'not_connected', updated_at: now }, 'core')
      return
    }
    try {
      const api = apiGetter(ctx, http, tokens)
      await api.ready()
      const snap = await snapshot((path) => api.get(path), ctx.now())
      store(ctx, snap, 'core')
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
      store(
        ctx,
        {
          status: whoop?.reauth === true ? 'reauth_needed' : 'error',
          error: message,
          error_at: now,
          ...(good === undefined ? {} : { last_good: good }),
        },
        'core',
      )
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

  /** Brings the snapshot up to date before a read: v0.1's file in shadow, WHOOP when stale. */
  async function fresh(ctx: PluginContext): Promise<void> {
    if (ctx.mode() === 'shadow') {
      await importShadow(ctx)
    } else if (isStale(readStored(ctx), ctx.now()) && (await ctx.secrets.has(TOKENS_SECRET))) {
      await fetchNow(ctx)
    }
  }

  async function view(ctx: PluginContext): Promise<z.input<typeof Dashboard>> {
    const s = readStored(ctx)
    const status = s?.snapshot.status
    const signedIn = ctx.mode() === 'shadow' ? s !== null : await ctx.secrets.has(TOKENS_SECRET)
    return {
      mode: ctx.mode(),
      snapshot: s?.snapshot ?? null,
      source: s?.source ?? null,
      connected: signedIn && status !== 'not_connected' && status !== 'reauth_needed',
    }
  }

  return definePlugin({
    manifest,
    actions: [
      implement(data, async (_input, ctx) => {
        await fresh(ctx)
        const snap = readStored(ctx)?.snapshot ?? {
          status: 'not_connected' as const,
          updated_at: ctx.now().toISOString(),
        }
        return { ok: true as const, ...snap }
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
        if (client === null) {
          throw new ActionError(
            'not_set_up',
            "WHOOP's client ID and secret aren't stored yet: run `cli secrets import-legacy`, which copies them from v0.1.",
            409,
          )
        }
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
        if (result.ok) await fetchNow(ctx)
        return { connected: result.ok, message: result.message }
      }),
    ],
    events: [updated],
    jobs: [
      defineJob({
        name: 'whoop.import',
        description: "Re-imports v0.1's WHOOP snapshot (shadow mode only).",
        schedule: '*/5 * * * *',
        catchUp: false,
        mode: 'shadow',
        run: importShadow,
      }),
      defineJob({
        name: 'whoop.fetch',
        description:
          'Refreshes the WHOOP token when needed and fetches recovery, strain and sleep (after the cutover).',
        schedule: '*/15 * * * *',
        catchUp: false,
        mode: 'write',
        run: fetchNow,
      }),
    ],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default whoopPlugin()
