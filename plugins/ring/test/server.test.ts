// Ring's server, with synthetic data only: a fake v0.1 Ring server on a random local port, and a
// fake Ring cloud in place of ring-client-api. Nothing here reaches Ring or v0.1's real server.
import type { ActionImpl, JobDef } from '@widgetbutler/sdk'
import { fakeContext, type FakeContextOptions } from '@widgetbutler/sdk/testing'
import { testDb } from '@widgetbutler/sdk/testing/db'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dashboard as dashboardContract } from '../contract.ts'
import { ringPlugin } from '../server/index.ts'
import {
  createRingApi,
  tokenJson,
  type RingApiFactory,
  type RingApiLike,
  type RingCameraLike,
  type RingEventData,
  type RingLogSink,
} from '../server/ring-client.ts'
import * as t from '../server/schema.ts'

const T0 = new Date('2026-03-01T12:00:00.000Z')
const CAMERA_ID = '1234567'
const CAMERA_NAME = 'Test Porch'
// Assembled, so no token-shaped string sits in the source.
const TOKEN_1 = ['synthetic', 'refresh', 'one'].join('-')
const TOKEN_2 = ['synthetic', 'refresh', 'two'].join('-')

/** A tiny JPEG-looking byte array (the blob store tells images by their first bytes). */
const jpeg = (n: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, n, 1, 2, 3])
const ago = (minutes: number) => new Date(T0.getTime() - minutes * 60_000).toISOString()

// ---- a fake v0.1 Ring server ----

interface FakeV01 {
  url: string
  requests: string[]
  snapshot: { data: Uint8Array; time: string }
  close(): Promise<void>
}

async function fakeV01(): Promise<FakeV01> {
  const state = {
    requests: [] as string[],
    snapshot: { data: jpeg(1), time: ago(30) },
  }
  const history = [
    { id: '7000000000000000002', kind: 'ding', cv: null, time: ago(5), recording: 'ready' },
    { id: '7000000000000000001', kind: 'motion', cv: 'human', time: ago(9), recording: 'ready' },
  ]
  const server: Server = createServer((req, res) => {
    const path = req.url ?? '/'
    state.requests.push(path)
    const json = (body: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (path === '/api/cameras') {
      json([{ id: Number(CAMERA_ID), name: CAMERA_NAME, model: 'Doorbell Test', battery: 80 }])
    } else if (path.startsWith(`/api/history/${CAMERA_ID}`)) {
      json(history)
    } else if (path.startsWith(`/api/snapshot/${CAMERA_ID}`)) {
      res.writeHead(200, { 'content-type': 'image/jpeg', 'x-snapshot-time': state.snapshot.time })
      res.end(state.snapshot.data)
    } else {
      res.writeHead(404)
      res.end()
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return Object.assign(state, {
    url: `http://127.0.0.1:${String(port)}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve()
        })
      }),
  })
}

// ---- a fake Ring cloud ----

class FakeRing {
  /**
   * "refused": Ring turns the refresh token down, as ring-client-api reports it. "hang": Ring
   * can't be reached, and ring-client-api retries forever, so the camera list never comes.
   */
  mode: 'ok' | 'refused' | 'hang' = 'ok'
  calls = 0
  snapshots = 0
  made: string[] = []
  apis: FakeApi[] = []
  events: { id: string; kind: string; detection: string | null; at: string }[] = []

  readonly factory: RingApiFactory = (options, log) => {
    this.made.push(options.refreshToken)
    const api = new FakeApi(this, log)
    this.apis.push(api)
    return Promise.resolve(api)
  }

  call(log: RingLogSink): void {
    this.calls++
    if (this.mode === 'refused') {
      // ring-client-api logs Ring's answer to the refresh, then throws this.
      const answer = Object.assign(new Error(''), {
        response: { status: 401, body: { error: 'invalid_grant' } },
      })
      log('error', [answer])
      throw new Error('Refresh token is not valid.  Unable to authenticate with Ring servers.')
    }
  }
}

class FakeApi implements RingApiLike {
  readonly #ring: FakeRing
  readonly #log: RingLogSink
  readonly #listeners = new Set<(u: { newRefreshToken: string }) => void>()
  readonly onRefreshTokenUpdated = {
    subscribe: (next: (u: { newRefreshToken: string }) => void) => {
      this.#listeners.add(next)
      return { unsubscribe: () => this.#listeners.delete(next) }
    },
  }

  constructor(ring: FakeRing, log: RingLogSink) {
    this.#ring = ring
    this.#log = log
  }

  /** Ring hands out a new refresh token, as it does on every sign-in refresh. */
  rotate(newRefreshToken: string): void {
    for (const next of this.#listeners) next({ newRefreshToken })
  }

  getCameras(): Promise<RingCameraLike[]> {
    if (this.#ring.mode === 'hang') return new Promise<never>(() => undefined)
    this.#ring.call(this.#log)
    const ring = this.#ring
    const log = this.#log
    const camera: RingCameraLike = {
      id: Number(CAMERA_ID),
      name: CAMERA_NAME,
      model: 'Doorbell Test',
      batteryLevel: 80,
      operatingOnBattery: true,
      getEvents: ({ limit }) => {
        ring.call(log)
        const events: RingEventData[] = ring.events.slice(0, limit).map((e) => ({
          ding_id_str: e.id,
          kind: e.kind,
          cv_properties: { detection_type: e.detection },
          created_at: e.at,
          recording_status: 'ready',
        }))
        return Promise.resolve({ events })
      },
      getSnapshot: () => {
        ring.call(log)
        ring.snapshots++
        return Promise.resolve(
          Object.assign(jpeg(100 + ring.snapshots), { timeMillis: T0.getTime() }),
        )
      },
      getRecordingUrl: () => Promise.reject(new Error('Not found')),
      createSimpleWebRtcSession: () => {
        throw new Error('not used here')
      },
    }
    return Promise.resolve([camera])
  }

  disconnected = false

  disconnect(): void {
    this.disconnected = true
    this.#listeners.clear()
  }
}

// ---- setup ----

function setup(mode: 'shadow' | 'write', opts: { legacyUrl?: string } = {}) {
  const ring = new FakeRing()
  const plugin = ringPlugin({
    ringApiFactory: ring.factory,
    ...(opts.legacyUrl === undefined ? {} : { legacyUrl: opts.legacyUrl }),
  })
  const db = testDb(plugin.migrations)
  const secrets = new Map(mode === 'write' ? [['token', tokenJson(TOKEN_1, T0)]] : [])
  const blobs = new Map<string, Uint8Array>()
  const make = (o: FakeContextOptions = {}) =>
    fakeContext({ now: T0, mode, db, secrets, blobs, legacyRoot: '/v01', ...o })
  const job = (name: string): JobDef => {
    const j = plugin.jobs.find((x) => x.name === name)
    if (j === undefined) throw new Error(`no job ${name}`)
    return j
  }
  const action = (name: string): ActionImpl => {
    const a = plugin.actions.find((x) => x.contract.name === name)
    if (a === undefined) throw new Error(`no action ${name}`)
    return a
  }
  return { ring, plugin, db, secrets, blobs, make, job, action }
}

let v01: FakeV01 | null = null
afterEach(async () => {
  await v01?.close()
  v01 = null
})

describe('shadow mode', () => {
  it("imports v0.1's server once, keeps its snapshot, and never makes a Ring client", async () => {
    v01 = await fakeV01()
    const s = setup('shadow', { legacyUrl: v01.url })
    const first = s.make()
    await s.job('ring.import').run(first.job)

    expect(s.db.select().from(t.cameras).all()).toMatchObject([
      { id: CAMERA_ID, name: CAMERA_NAME, battery: 80, onBattery: true },
    ])
    const events = s.db.select().from(t.events).all()
    expect(events.map((e) => [e.id, e.kind, e.detection, e.source])).toEqual([
      ['7000000000000000002', 'ding', null, 'v0.1'],
      ['7000000000000000001', 'motion', 'human', 'v0.1'],
    ])
    const snap = s.db.select().from(t.snapshots).get()
    expect(snap?.takenAt).toBe(v01.snapshot.time)
    expect(s.blobs.size).toBe(1)
    expect(first.emitted.map((e) => (e.payload as { what: string }).what).sort()).toEqual([
      'cameras',
      'connection',
      'events',
      'snapshot',
    ])
    expect(v01.requests.some((r) => r.includes('force'))).toBe(false)

    // Again, a minute later: v0.1 answers the same, so nothing changes.
    const second = s.make({ now: new Date(T0.getTime() + 60_000) })
    await s.job('ring.import').run(second.job)
    expect(second.emitted).toEqual([])
    expect(s.db.select().from(t.events).all()).toHaveLength(2)
    expect(s.blobs.size).toBe(1)

    // The widget's view, and the refusals: still no Ring client of core's own.
    const view = dashboardContract.output.parse(
      await s.action('ring.dashboard').run({}, second.ctx),
    )
    expect(view).toMatchObject({ mode: 'shadow', connection: { status: 'ok' } })
    expect(view.cameras[0]?.snapshot?.id).toBe(snap?.blobId)
    await expect(
      s.action('ring.liveStart').run({ offer: 'v=0 synthetic offer' }, second.ctx),
    ).rejects.toMatchObject({ code: 'read_only', status: 409 })
    await expect(
      s.action('ring.signIn').run({ email: 'a@b.test', password: 'pw' }, second.ctx),
    ).rejects.toMatchObject({ code: 'read_only', status: 409 })
    expect(s.ring.made).toEqual([])
    expect(s.ring.calls).toBe(0)
    expect(second.raised).toEqual([])
  })
})

describe('write mode', () => {
  it('raises one doorbell alert, with a fresh snapshot, for a fresh ding only', async () => {
    const s = setup('write')
    s.ring.events = [
      { id: '7000000000000000012', kind: 'ding', detection: null, at: ago(1) },
      { id: '7000000000000000011', kind: 'ding', detection: null, at: ago(20) },
    ]
    const first = s.make()
    await s.job('ring.poll').run(first.job)
    expect(first.raised).toHaveLength(1)
    expect(first.raised[0]).toMatchObject({
      alert: 'ring.doorbell',
      key: '7000000000000000012',
      status: 'sent',
      message: { text: `🛎️ Doorbell ring — ${CAMERA_NAME} at Mar 1, 11:59 AM` },
    })
    expect(first.raised[0]?.message.photo?.mediaType).toBe('image/jpeg')
    expect(s.ring.snapshots).toBe(1)

    // The next poll sees the same events: no alert again.
    const second = s.make({ now: new Date(T0.getTime() + 60_000) })
    await s.job('ring.poll').run(second.job)
    expect(second.raised).toEqual([])
    expect(
      s.db
        .select()
        .from(t.events)
        .all()
        .map((e) => e.source),
    ).toEqual(['core', 'core'])
  })

  it('stores each new refresh token Ring hands out, and keeps its client', async () => {
    const s = setup('write')
    await s.job('ring.poll').run(s.make().job)
    expect(s.ring.made).toEqual([TOKEN_1])

    s.ring.apis[0]?.rotate(TOKEN_2)
    await vi.waitFor(() => {
      expect(JSON.parse(s.secrets.get('token') ?? '{}')).toEqual({
        refreshToken: TOKEN_2,
        updatedAt: T0.toISOString(),
      })
    })
    await s.job('ring.poll').run(s.make().job)
    expect(s.ring.made).toEqual([TOKEN_1])
  })

  it('asks for a new sign-in when Ring refuses the token, and stops calling Ring', async () => {
    const s = setup('write')
    const ctx = s.make()
    await s.job('ring.poll').run(ctx.job)
    s.ring.mode = 'refused'
    await s.job('ring.poll').run(ctx.job)

    const view = dashboardContract.output.parse(await s.action('ring.dashboard').run({}, ctx.ctx))
    expect(view.connection).toMatchObject({ status: 'reauth_needed' })
    expect(ctx.raised.at(-1)).toMatchObject({
      alert: 'ring.connectionDown',
      key: 'server',
      message: { text: 'Ring needs a new sign-in with 2FA: open the Ring widget.' },
    })

    // Nothing reaches Ring while the refused token is the stored one.
    const calls = s.ring.calls
    await s.job('ring.poll').run(ctx.job)
    expect(s.ring.calls).toBe(calls)
    expect(s.ring.made).toEqual([TOKEN_1])

    // A new token (a sign-in) makes a new client, and the connection is back.
    s.ring.mode = 'ok'
    s.secrets.set('token', tokenJson(TOKEN_2, T0))
    await s.job('ring.poll').run(ctx.job)
    expect(s.ring.made).toEqual([TOKEN_1, TOKEN_2])
    expect(ctx.resolved).toEqual([
      { alert: 'ring.connectionDown', key: 'server', text: 'Ring is reachable again.' },
    ])
  })

  it("drops a client Ring doesn't answer, and makes a new one next time", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const s = setup('write')
      s.ring.mode = 'hang'
      const ctx = s.make()
      const poll = s.job('ring.poll').run(ctx.job)
      await vi.advanceTimersByTimeAsync(30_000)
      await poll
      expect(s.ring.apis[0]?.disconnected).toBe(true)
      expect(s.db.select().from(t.state).get()).toMatchObject({
        connection: 'down',
        message: "Ring didn't answer within 30 s.",
      })
      s.ring.mode = 'ok'
      await s.job('ring.poll').run(ctx.job)
      expect(s.ring.made).toEqual([TOKEN_1, TOKEN_1])
      expect(s.db.select().from(t.state).get()?.connection).toBe('ok')
    } finally {
      vi.useRealTimers()
    }
  })

  it("switches off ring-client-api's push receiver", async () => {
    const hid = Buffer.from(JSON.stringify({ rt: TOKEN_1, hid: 'synthetic-hardware' }))
    const api = await createRingApi(
      { refreshToken: hid.toString('base64'), cameraStatusPollingSeconds: 300, debug: false },
      () => undefined,
    )
    try {
      expect(Object.hasOwn(api, 'registerPushReceiver')).toBe(true)
      await expect(
        (api as unknown as { registerPushReceiver: () => Promise<unknown> }).registerPushReceiver(),
      ).resolves.toBeUndefined()
    } finally {
      api.disconnect()
    }
  })
})
