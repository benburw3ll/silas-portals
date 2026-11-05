// Shadow mode: v0.1's Ring server (widgets\ring\server.mjs on 127.0.0.1:8765) holds the only Ring
// client, because Ring's refresh token rotates and two clients would fight over it. This reads
// its HTTP API, read-only, exactly as v0.1's widget and hub do. It answers only to its own Host,
// which fetch sends from the URL.
import type { PluginContext } from '@widgetbutler/sdk'
import { z } from 'zod'
import {
  CameraError,
  SourceError,
  type RingSource,
  type SourceCamera,
  type SourceEvent,
  type SourcePhoto,
} from './source.ts'

export type Fetch = typeof fetch

export const LEGACY_URL = 'http://127.0.0.1:8765'

/** v0.1's hub waits 20 s for JSON and 30 s for a snapshot. */
const JSON_MS = 20_000
const SNAPSHOT_MS = 30_000
const CLIP_MS = 60_000

const Id = z.union([z.string(), z.number()]).transform(String)

const LegacyCameras = z.array(
  z.looseObject({
    id: Id,
    name: z.string().catch('Camera'),
    model: z.string().nullish(),
    battery: z.coerce.number().nullish().catch(null),
  }),
)

const LegacyHistory = z.array(
  z.looseObject({
    id: z.string().nullish(),
    kind: z.string().nullish(),
    cv: z.string().nullish().catch(null),
    time: z.string().nullish(),
    recording: z.string().nullish().catch(null),
  }),
)

const RING_ID = /^[0-9]{1,24}$/

/** An ISO time, or null when it isn't one. */
export function isoOrNull(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const t = Date.parse(value)
  return Number.isNaN(t) ? null : new Date(t).toISOString()
}

export class LegacyRing implements RingSource {
  readonly name = 'v0.1'
  readonly #base: string
  readonly #fetch: Fetch

  constructor(base: string, fetchFn: Fetch) {
    this.#base = base.replace(/\/+$/, '')
    this.#fetch = fetchFn
  }

  get #where(): string {
    try {
      return new URL(this.#base).host
    } catch {
      return 'its port'
    }
  }

  async #get(ctx: PluginContext, path: string, ms: number, init: RequestInit = {}) {
    // Like every importer, only with v0.1 set up beside core (WIDGETBUTLER_LEGACY_ROOT), so a dev
    // core never reads the live doorbell by accident.
    if (ctx.legacyRoot === null) {
      throw new SourceError(
        'down',
        "v0.1 isn't set up beside core (WIDGETBUTLER_LEGACY_ROOT), so its Ring server isn't read.",
      )
    }
    try {
      return await this.#fetch(`${this.#base}${path}`, {
        ...init,
        signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(ms)]),
      })
    } catch (err) {
      if (ctx.signal.aborted) throw err
      throw new SourceError('down', `v0.1's Ring server (${this.#where}) isn't answering.`)
    }
  }

  async #json(ctx: PluginContext, path: string): Promise<unknown> {
    const res = await this.#get(ctx, path, JSON_MS)
    if (!res.ok) {
      await res.body?.cancel()
      throw new SourceError('down', `v0.1's Ring server answered HTTP ${res.status}.`)
    }
    try {
      return await res.json()
    } catch {
      throw new SourceError('down', "v0.1's Ring server sent something that isn't JSON.")
    }
  }

  async cameras(ctx: PluginContext): Promise<SourceCamera[]> {
    const parsed = LegacyCameras.safeParse(await this.#json(ctx, '/api/cameras'))
    if (!parsed.success)
      throw new SourceError('down', "v0.1's camera list has an unexpected shape.")
    return parsed.data
      .filter((c) => RING_ID.test(c.id))
      .map((c) => ({
        id: c.id,
        name: c.name,
        model: c.model ?? null,
        battery: c.battery ?? null,
        // v0.1 doesn't say how a camera is powered; it applies the battery rule itself. Its
        // battery level is null for a wired camera, so that's the best guess for the widget.
        onBattery: c.battery !== null && c.battery !== undefined,
      }))
  }

  async history(ctx: PluginContext, camera: SourceCamera, limit: number): Promise<SourceEvent[]> {
    const path = `/api/history/${encodeURIComponent(camera.id)}?limit=${String(limit)}`
    const parsed = LegacyHistory.safeParse(await this.#json(ctx, path))
    if (!parsed.success)
      throw new SourceError('down', "v0.1's event history has an unexpected shape.")
    return parsed.data.flatMap((e) => {
      const at = isoOrNull(e.time)
      if (e.id === null || e.id === undefined || !RING_ID.test(e.id) || at === null) return []
      return [
        {
          id: e.id,
          cameraId: camera.id,
          kind: e.kind ?? 'unknown',
          detection: e.cv ?? null,
          at,
          recording: e.recording ?? null,
        },
      ]
    })
  }

  async snapshot(
    ctx: PluginContext,
    camera: SourceCamera,
    { force }: { force: boolean },
  ): Promise<SourcePhoto | null> {
    const path = `/api/snapshot/${encodeURIComponent(camera.id)}${force ? '?force=1' : ''}`
    const res = await this.#get(ctx, path, SNAPSHOT_MS)
    if (res.status === 503 || res.status === 404) {
      await res.body?.cancel()
      if (force) throw new CameraError("v0.1's Ring server has no snapshot from the camera.")
      return null
    }
    if (!res.ok) {
      await res.body?.cancel()
      throw new CameraError(`v0.1's Ring server answered HTTP ${res.status} for the snapshot.`)
    }
    const data = new Uint8Array(await res.arrayBuffer())
    const taken = isoOrNull(res.headers.get('x-snapshot-time'))
    return { data, takenAt: taken === null ? ctx.now() : new Date(taken) }
  }

  async clip(ctx: PluginContext, cameraId: string, eventId: string): Promise<Uint8Array | null> {
    const path = `/api/clip/${encodeURIComponent(cameraId)}/${encodeURIComponent(eventId)}`
    const res = await this.#get(ctx, path, JSON_MS, { redirect: 'manual' })
    await res.body?.cancel()
    // v0.1 answers 402 for any failure: "Clip not available. Recorded clips need a Ring Protect
    // subscription."
    if (res.status === 402 || res.status === 404) return null
    const location = res.headers.get('location')
    if (res.status < 300 || res.status >= 400 || location === null) {
      throw new CameraError(`v0.1's Ring server answered HTTP ${res.status} for the clip.`)
    }
    // The recording URL is signed: it's used once, never kept or logged.
    let file: Response
    try {
      file = await this.#fetch(new URL(location, this.#base), {
        signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(CLIP_MS)]),
      })
    } catch (err) {
      if (ctx.signal.aborted) throw err
      throw new CameraError("Couldn't download the clip from Ring.")
    }
    if (!file.ok) {
      await file.body?.cancel()
      throw new CameraError(`Couldn't download the clip from Ring (HTTP ${file.status}).`)
    }
    return new Uint8Array(await file.arrayBuffer())
  }
}
