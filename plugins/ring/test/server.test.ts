// Ring's server, with synthetic data only: a fake Ring cloud in place of ring-client-api.
// Nothing here reaches Ring.
import type { ActionImpl, JobDef, PluginDb } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it, vi } from 'vitest'
import { dashboard as dashboardContract } from '../contract.ts'
import { scrub } from '../server/format.ts'
import { ringPlugin, type RingOptions } from '../server/index.ts'
import {
  CoreRing,
  createRingApi,
  tokenJson,
  type RingApiFactory,
  type RingApiLike,
  type RingCameraLike,
  type RingEventData,
  type RingLogSink,
} from '../server/ring-client.ts'
import * as t from '../server/schema.ts'
import { ATTEMPT_MS, SignIns, type RestClientFactory } from '../server/sign-in.ts'
import { SourceError, type RingSource, type SourceCamera } from '../server/source.ts'

const T0 = new Date('2026-03-01T12:00:00.000Z')
const CAMERA_ID = '1234567'
const CAMERA_NAME = 'Test Porch'
// Assembled, so no token-shaped string sits in the source.
const TOKEN_1 = ['synthetic', 'refresh', 'one'].join('-')
const TOKEN_2 = ['synthetic', 'refresh', 'two'].join('-')
const TOKEN_3 = ['synthetic', 'refresh', 'three'].join('-')

/** A tiny JPEG-looking byte array (the blob store tells images by their first bytes). */
const jpeg = (n: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, n, 1, 2, 3])
const ago = (minutes: number) => new Date(T0.getTime() - minutes * 60_000).toISOString()

// ---- a fake Ring cloud ----

class FakeRing {
  /**
   * "refused": Ring turns the refresh token down, as ring-client-api reports it. "hang": Ring
   * can't be reached, and ring-client-api retries forever, so the camera list never comes.
   * "offline": the same, as this PC's lost network looks (ring-client-api logs each retry's code).
   */
  mode: 'ok' | 'refused' | 'hang' | 'offline' | 'unavailable' = 'ok'
  calls = 0
  snapshots = 0
  made: string[] = []
  apis: FakeApi[] = []
  events: { id: string; kind: string; detection: string | null; at: string }[] = []
  /** Where Ring keeps the events' recordings; none when null. */
  clipUrl: string | null = null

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
    if (this.#ring.mode === 'offline') {
      // ring-client-api's line for a retry that got no answer (lib/rest-client.js).
      this.#log('error', [
        'Retry #1 failed to reach Ring server at https://ring.example.invalid/devices.  Error: fetch failed, Cause: getaddrinfo ENOTFOUND ring.example.invalid, Code: ENOTFOUND.  Trying again in 5 seconds...',
      ])
      return new Promise<never>(() => undefined)
    }
    if (this.#ring.mode === 'unavailable') {
      this.#ring.calls++
      return Promise.reject(Object.assign(new Error('Unavailable'), { response: { status: 503 } }))
    }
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
      getRecordingUrl: () =>
        ring.clipUrl === null
          ? Promise.reject(new Error('Not found'))
          : Promise.resolve(ring.clipUrl),
      createSimpleWebRtcSession: () => {
        throw new Error('not used here')
      },
    }
    return Promise.resolve([camera])
  }

  disconnected = false

  /**
   * ring-client-api's disconnect() ends its own subscriptions, not its subscribers': a token
   * refresh it had out can still hand out a new token after it.
   */
  disconnect(): void {
    this.disconnected = true
  }
}

// ---- a fake Ring sign-in ----

const EMAIL = 'owner@example.com'
const PASSWORD = ['synthetic', 'pass', 'word'].join('-')
const CODE = ['48', '15', '16'].join('')

/**
 * Ring's sign-in, which asks for a 2FA code and takes only `code`. It logs what it is given, so
 * the tests can see the plugin's log never carries it.
 */
function fakeSignIn(code: string, token: string) {
  const out = { cleared: 0 }
  const factory: RestClientFactory = (auth, log) => {
    const client = {
      promptFor2fa: undefined as string | undefined,
      getCurrentAuth: () => {
        log('info', [`signing in as ${auth.email} with ${auth.password}`])
        client.promptFor2fa = 'Please enter the code sent to your text/email'
        return Promise.reject(new Error('Your Ring account is configured to use 2fa.'))
      },
      getAuth: (given?: string) => {
        log('error', [`code ${String(given)} for ${auth.email}`])
        return given === code
          ? Promise.resolve({ refresh_token: token })
          : Promise.reject(new Error(`Verification code ${String(given)} is not valid`))
      },
      clearTimeouts: () => {
        out.cleared++
      },
    }
    return Promise.resolve(client)
  }
  return { factory, out }
}

/**
 * The plugin's database, with its next read of a snapshot row answered only on `release()`. The
 * read itself runs at once, so another snapshot can land between it and the write after it.
 */
function holdNextSnapRead(db: PluginDb) {
  type Settle = (value: unknown) => unknown
  interface Query {
    then: (ok?: Settle, ko?: Settle) => Promise<unknown>
  }
  let open = (): void => undefined
  const gate = new Promise<void>((resolve) => {
    open = resolve
  })
  let reach = (): void => undefined
  const reached = new Promise<void>((resolve) => {
    reach = resolve
  })
  let armed = true
  const select = db.select.bind(db) as unknown as (...args: unknown[]) => {
    from: (table: unknown) => Query
  }
  const held = Object.assign(Object.create(db) as PluginDb, {
    select: (...args: unknown[]) => {
      const builder = select(...args)
      const from = builder.from.bind(builder)
      builder.from = (table: unknown) => {
        const query = from(table)
        if (!armed || table !== t.snapshots) return query
        armed = false
        const then = query.then.bind(query)
        query.then = (ok?: Settle, ko?: Settle) => {
          const read = then()
          reach()
          return gate.then(() => read).then(ok, ko)
        }
        return query
      }
      return builder
    },
  })
  return {
    db: held,
    reached,
    release: () => {
      open()
    },
  }
}

// ---- setup ----

function setup(opts: Pick<RingOptions, 'restClientFactory' | 'fetch'> = {}) {
  const ring = new FakeRing()
  const plugin = ringPlugin({ ringApiFactory: ring.factory, ...opts })
  const db = testDb(plugin.migrations)
  const secrets = new Map([['token', tokenJson(TOKEN_1, T0)]])
  const blobs = new Map<string, Uint8Array>()
  const make = (o: FakeContextOptions = {}) => fakeContext({ now: T0, db, secrets, blobs, ...o })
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

describe('the Ring plugin', () => {
  it('raises one doorbell alert, with a fresh snapshot, for a fresh ding only', async () => {
    const s = setup()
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
    const named = (f: { emitted: { topic: string; payload: unknown }[] }) =>
      f.emitted.filter((e) => e.topic !== 'ring.updated')
    expect(named(first)).toEqual([
      {
        topic: 'ring.ding',
        payload: {
          cameraId: CAMERA_ID,
          eventId: '7000000000000000012',
          at: new Date(ago(1)).toISOString(),
        },
      },
    ])

    // The next poll sees the same events: no alert again.
    const second = s.make({ now: new Date(T0.getTime() + 60_000) })
    await s.job('ring.poll').run(second.job)
    expect(second.raised).toEqual([])
    expect(named(second)).toEqual([])
    expect((await s.db.select().from(t.events)).map((e) => e.source)).toEqual(['core', 'core'])
  })

  it('sends ring.ding only for a ring at most 2 minutes old, while its alert keeps 15 (#160)', async () => {
    const s = setup()
    s.ring.events = [{ id: '7000000000000000015', kind: 'ding', detection: null, at: ago(5) }]
    const ctx = s.make()
    await s.job('ring.poll').run(ctx.job)
    expect(ctx.raised.map((r) => r.key)).toEqual(['7000000000000000015'])
    expect(ctx.emitted.filter((e) => e.topic === 'ring.ding')).toEqual([])
  })

  it('hauls back only what is new: a known event gets its recording, not a second alert', async () => {
    const s = setup()
    // Stored earlier, before its recording was ready.
    await s.db.insert(t.events).values({
      id: '7000000000000000021',
      cameraId: CAMERA_ID,
      kind: 'ding',
      detection: null,
      at: ago(2),
      recording: null,
      source: 'v0.1',
    })
    s.ring.events = [
      { id: '7000000000000000021', kind: 'ding', detection: null, at: ago(2) },
      { id: '7000000000000000022', kind: 'motion', detection: 'human', at: ago(1) },
    ]
    const ctx = s.make()
    await s.job('ring.poll').run(ctx.job)
    // One batch held an update and an insert: only the insert is new.
    expect(ctx.raised.map((r) => r.key)).toEqual(['7000000000000000022'])
    expect(ctx.emitted.filter((e) => e.topic === 'ring.motion').map((e) => e.payload)).toEqual([
      {
        cameraId: CAMERA_ID,
        eventId: '7000000000000000022',
        person: true,
        at: new Date(ago(1)).toISOString(),
      },
    ])
    const rows = await s.db.select().from(t.events)
    expect(rows.map((r) => [r.id, r.recording, r.source]).sort()).toEqual([
      ['7000000000000000021', 'ready', 'v0.1'],
      ['7000000000000000022', 'ready', 'core'],
    ])
  })

  it('stores each new refresh token Ring hands out, and keeps its client', async () => {
    const s = setup()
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

  it('stores a rotated token whose first store failed before its next call to Ring', async () => {
    const s = setup()
    const warned: string[] = []
    const say = () => undefined
    const f = s.make({
      log: { debug: say, info: say, error: say, warn: (_obj, msg) => warned.push(msg ?? '') },
    })
    // The secret store refuses once: the write of the token Ring hands out next.
    let refuse = 1
    const secrets: typeof f.ctx.secrets = {
      ...f.ctx.secrets,
      rotate: (name, next) =>
        refuse-- > 0 ? Promise.reject(new Error('busy')) : f.ctx.secrets.rotate(name, next),
    }
    await s.job('ring.poll').run({ ...f.job, secrets })
    s.ring.apis[0]?.rotate(TOKEN_2)
    await vi.waitFor(() => {
      expect(warned).toContain("couldn't store the rotated Ring token")
    })
    expect(JSON.parse(s.secrets.get('token') ?? '{}')).toMatchObject({ refreshToken: TOKEN_1 })

    // The next poll stores it first, and keeps the client that has it.
    await s.job('ring.poll').run(s.make().job)
    expect(JSON.parse(s.secrets.get('token') ?? '{}')).toMatchObject({ refreshToken: TOKEN_2 })
    expect(s.ring.made).toEqual([TOKEN_1])
  })

  it('stores a token a dropped client still hands out, unless another was stored since', async () => {
    const s = setup()
    const stored = () => JSON.parse(s.secrets.get('token') ?? '{}') as { refreshToken?: string }
    await s.job('ring.poll').run(s.make().job)
    // The camera list fails and the client is dropped; the token refresh it had out answers later.
    s.ring.mode = 'unavailable'
    await s.job('ring.poll').run(s.make().job)
    expect(s.ring.apis[0]?.disconnected).toBe(true)
    s.ring.apis[0]?.rotate(TOKEN_2)
    await vi.waitFor(() => {
      expect(stored().refreshToken).toBe(TOKEN_2)
    })
    // The next client starts from it, not from the token Ring has rotated away.
    s.ring.mode = 'ok'
    await s.job('ring.poll').run(s.make().job)
    expect(s.ring.made).toEqual([TOKEN_1, TOKEN_2])

    // A token stored since (a sign-in) wins over a late one from the client it replaced.
    s.secrets.set('token', tokenJson(TOKEN_3, T0))
    await s.job('ring.poll').run(s.make().job)
    s.ring.apis[1]?.rotate(['synthetic', 'refresh', 'late'].join('-'))
    await s.job('ring.poll').run(s.make().job)
    expect(stored().refreshToken).toBe(TOKEN_3)
    expect(s.ring.made).toEqual([TOKEN_1, TOKEN_2, TOKEN_3])
  })

  it('plays a clip whole, and refuses one too big to keep without reading it whole', async () => {
    /** A clip Ring serves in pieces, counting the pieces read. */
    let read = 0
    const served = (pieces: Uint8Array[], headers: Record<string, string> = {}) =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull: (c) => {
            const piece = pieces[read++]
            if (piece === undefined) c.close()
            else c.enqueue(piece)
          },
        }),
        { headers },
      )
    let next = (): Response => served([])
    const s = setup({ fetch: () => Promise.resolve(next()) })
    s.ring.clipUrl = 'https://clips.example.com/a/7.mp4'
    s.ring.events = [{ id: '7000000000000000041', kind: 'motion', detection: null, at: ago(30) }]
    const { ctx } = s.make()
    await s.job('ring.poll').run(s.make().job)
    const play = () => s.action('ring.clip').run({ eventId: '7000000000000000041' }, ctx)

    // Within the bound: played whole, its pieces joined.
    next = () => served([new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])])
    expect(await play()).toEqual({
      type: 'video/mp4',
      data: Buffer.from([1, 2, 3, 4, 5]).toString('base64'),
    })

    // 40 pieces of 1 MB (the same one), past the 25 MB a blob can be.
    const mb = new Uint8Array(1024 * 1024)
    const big = Array.from({ length: 40 }, () => mb)
    const tooBig = { code: 'clip_failed', message: 'That clip is too big to play here.' }
    // Its length says so: refused before the body is read.
    read = 0
    next = () => served(big, { 'content-length': String(40 * 1024 * 1024) })
    await expect(play()).rejects.toMatchObject(tooBig)
    expect(read).toBeLessThanOrEqual(1)
    // No length: refused once the pieces pass the bound, not after all 40.
    read = 0
    next = () => served(big)
    await expect(play()).rejects.toMatchObject(tooBig)
    expect(read).toBeLessThan(30)
    expect(await s.db.select().from(t.clips)).toEqual([])
  })

  it('answers the stored dashboard at once, with no read of Ring and no snapshot (#1301)', async () => {
    const s = setup()
    // Never read: nothing stored, and asking for it reads nothing from Ring either.
    const before = s.make()
    const empty = dashboardContract.output.parse(
      await s.action('ring.dashboard').run({ stored: true }, before.ctx),
    )
    expect(empty).toMatchObject({ cameras: [], events: [], updatedAt: null })
    expect(s.ring.made).toEqual([])

    s.ring.events = [{ id: '7000000000000000031', kind: 'motion', detection: null, at: ago(30) }]
    const ctx = s.make()
    await s.job('ring.poll').run(ctx.job)
    const calls = s.ring.calls
    const snapshots = s.ring.snapshots
    const stored = dashboardContract.output.parse(
      await s.action('ring.dashboard').run({ stored: true }, ctx.ctx),
    )
    expect(stored.cameras.map((c) => c.name)).toEqual([CAMERA_NAME])
    expect(stored.events.map((e) => e.id)).toEqual(['7000000000000000031'])
    expect(stored.updatedAt).not.toBeNull()
    expect(s.ring.calls).toBe(calls)
    expect(s.ring.snapshots).toBe(snapshots)
  })

  it('asks for a new sign-in when Ring refuses the token, and stops calling Ring', async () => {
    const s = setup()
    const ctx = s.make()
    await s.job('ring.poll').run(ctx.job)
    s.ring.mode = 'refused'
    await s.job('ring.poll').run(ctx.job)

    const view = dashboardContract.output.parse(await s.action('ring.dashboard').run({}, ctx.ctx))
    expect(view.connection).toMatchObject({ status: 'reauth_needed' })
    // The portal needs setup, and its tools say so the one way every portal does (#206).
    expect(await s.plugin.status?.(ctx.ctx)).toMatchObject({ state: 'needs-setup' })
    await expect(s.action('ring.snapshot').run({ fresh: true }, ctx.ctx)).rejects.toMatchObject({
      code: 'not_set_up',
    })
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

  it('never marks a sign-in stored while a refused call was out as refused', async () => {
    const s = setup()
    const ctx = s.make()
    await s.job('ring.poll').run(ctx.job)
    const old = s.ring.apis[0]
    if (old === undefined) throw new Error('no client')
    const out: { refuse: (() => void) | null } = { refuse: null }
    old.getCameras = () =>
      new Promise<never>((_, reject) => {
        out.refuse = () => {
          reject(
            new Error('Refresh token is not valid.  Unable to authenticate with Ring servers.'),
          )
        }
      })
    const poll = s.job('ring.poll').run(ctx.job)
    await vi.waitFor(() => {
      expect(out.refuse).not.toBeNull()
    })
    // A sign-in stores a new token; then Ring refuses the old client's call.
    s.secrets.set('token', tokenJson(TOKEN_2, T0))
    out.refuse?.()
    await poll

    await s.job('ring.poll').run(ctx.job)
    expect(s.ring.made).toEqual([TOKEN_1, TOKEN_2])
    expect((await s.db.select().from(t.state))[0]?.connection).toBe('ok')
  })

  it("reads Ring with a sign-in's new token, not by joining a read the old client had out", async () => {
    const s = setup({
      restClientFactory: () =>
        Promise.resolve({
          getCurrentAuth: () => Promise.resolve({ refresh_token: TOKEN_2 }),
          getAuth: () => Promise.reject(new Error('not used here')),
          clearTimeouts: () => undefined,
        }),
    })
    const ctx = s.make()
    await s.job('ring.poll').run(ctx.job)
    const old = s.ring.apis[0]
    if (old === undefined) throw new Error('no client')
    const out: { refuse: (() => void) | null } = { refuse: null }
    old.getCameras = () =>
      new Promise<never>((_, reject) => {
        out.refuse = () => {
          reject(
            new Error('Refresh token is not valid.  Unable to authenticate with Ring servers.'),
          )
        }
      })
    const poll = s.job('ring.poll').run(ctx.job)
    await vi.waitFor(() => {
      expect(out.refuse).not.toBeNull()
    })
    const signingIn = s
      .action('ring.signIn')
      .run({ email: 'owner@example.com', password: 'synthetic' }, ctx.ctx)
    await vi.waitFor(() => {
      expect(s.secrets.get('token')).toBe(tokenJson(TOKEN_2, T0))
    })
    out.refuse?.()
    await poll
    expect(await signingIn).toEqual({ status: 'signed_in' })
    expect(s.ring.made).toEqual([TOKEN_1, TOKEN_2])
    expect((await s.db.select().from(t.state))[0]?.connection).toBe('ok')
  })

  it('alerts a ring that came in a read another camera failed, on the next read', async () => {
    const camera = (id: string): SourceCamera => ({
      id,
      name: CAMERA_NAME,
      model: null,
      battery: null,
      onBattery: false,
    })
    const ring = { id: '90000001', kind: 'ding', detection: null, at: ago(1), recording: null }
    let secondFails = true
    const source: RingSource = {
      cameras: () => Promise.resolve([camera('1111111'), camera('2222222')]),
      history: (_ctx, cam) =>
        cam.id === '2222222' && secondFails
          ? Promise.reject(new SourceError('down', 'Ring answered HTTP 503.'))
          : Promise.resolve(cam.id === '1111111' ? [{ ...ring, cameraId: cam.id }] : []),
      snapshot: () => Promise.resolve(null),
      clip: () => Promise.resolve(null),
    }
    const plugin = ringPlugin({ source })
    const db = testDb(plugin.migrations)
    const [poll] = plugin.jobs
    const first = fakeContext({ now: T0, db })
    await poll?.run(first.job)
    const rings = (c: typeof first) => c.raised.filter((r) => r.alert === 'ring.doorbell')
    expect(rings(first)).toEqual([])

    secondFails = false
    const next = fakeContext({ now: T0, db })
    await poll?.run(next.job)
    expect(rings(next)).toMatchObject([{ alert: 'ring.doorbell', key: ring.id }])
    expect(next.emitted.filter((e) => e.topic === 'ring.ding')).toHaveLength(1)
  })

  it('keeps its cameras when Ring lists none, and sends no camera change for it', async () => {
    let listed: SourceCamera[] = [
      { id: CAMERA_ID, name: CAMERA_NAME, model: null, battery: null, onBattery: false },
    ]
    const source: RingSource = {
      cameras: () => Promise.resolve(listed),
      history: () => Promise.resolve([]),
      snapshot: () => Promise.resolve(null),
      clip: () => Promise.resolve(null),
    }
    const plugin = ringPlugin({ source })
    const db = testDb(plugin.migrations)
    const [poll] = plugin.jobs
    const cameraChanges = (c: ReturnType<typeof fakeContext>) =>
      c.emitted.filter(
        (e) => e.topic === 'ring.updated' && (e.payload as { what: string }).what === 'cameras',
      )
    const first = fakeContext({ now: T0, db })
    await poll?.run(first.job)
    expect(cameraChanges(first)).toHaveLength(1)

    listed = []
    for (let i = 0; i < 2; i++) {
      const next = fakeContext({ now: T0, db })
      await poll?.run(next.job)
      expect(cameraChanges(next)).toEqual([])
    }
    expect(await db.select().from(t.cameras)).toHaveLength(1)
  })

  it('keeps one snapshot blob per camera when a forced and a due snapshot land together', async () => {
    let taken = 0
    const camera: SourceCamera = {
      id: CAMERA_ID,
      name: CAMERA_NAME,
      model: null,
      battery: null,
      onBattery: false,
    }
    const source: RingSource = {
      cameras: () => Promise.resolve([camera]),
      history: () => Promise.resolve([]),
      snapshot: () => Promise.resolve({ data: jpeg(taken++), takenAt: T0 }),
      clip: () => Promise.resolve(null),
    }
    const plugin = ringPlugin({ source })
    const db = testDb(plugin.migrations)
    const blobs = new Map<string, Uint8Array>()
    const [poll] = plugin.jobs
    await poll?.run(fakeContext({ now: T0, db, blobs }).job)
    const { ctx } = fakeContext({ now: new Date(T0.getTime() + 60_000), db, blobs })
    const run = (name: string, input: unknown) =>
      plugin.actions.find((a) => a.contract.name === name)?.run(input, ctx)
    // The widget's Snapshot button while the dashboard takes its due one.
    await Promise.all([
      run('ring.takeSnapshot', { cameraId: CAMERA_ID }),
      run('ring.dashboard', {}),
    ])
    expect(taken).toBe(2)
    const [row] = await db.select().from(t.snapshots)
    expect([...blobs.keys()]).toEqual([row?.blobId])

    // A forced snapshot reads the row; the due one is kept before the forced one marks its try.
    const held = holdNextSnapRead(db)
    const later = fakeContext({ now: new Date(T0.getTime() + 120_000), db: held.db, blobs })
    const act = (name: string, input: unknown) =>
      plugin.actions.find((a) => a.contract.name === name)?.run(input, later.ctx)
    const forced = act('ring.takeSnapshot', { cameraId: CAMERA_ID })
    await held.reached
    await act('ring.dashboard', {})
    held.release()
    await forced
    expect(taken).toBe(4)
    const [last] = await db.select().from(t.snapshots)
    expect([...blobs.keys()]).toEqual([last?.blobId])
  })

  it('asks a home that never had Ring to connect, with no alert; a sign-in lost later alerts', async () => {
    const s = setup()
    s.secrets.delete('token')
    const fresh = s.make()
    // An older version raised the re-sign-in alert for it: the poll closes it, quietly.
    const down = s.plugin.alerts.find((a) => a.name === 'ring.connectionDown')
    expect(down).toBeDefined()
    if (down !== undefined) await fresh.ctx.alerts.raise(down, 'server', { text: 'old' })
    await s.job('ring.poll').run(fresh.job)
    const view = dashboardContract.output.parse(await s.action('ring.dashboard').run({}, fresh.ctx))
    expect(view.connection).toMatchObject({ status: 'signed_out' })
    expect(fresh.raised).toHaveLength(1)
    expect(fresh.resolved).toEqual([{ alert: 'ring.connectionDown', key: 'server', text: null }])
    expect(s.ring.made).toEqual([])

    // Connected once; then the stored sign-in is gone, and core restarts (same database).
    s.secrets.set('token', tokenJson(TOKEN_1, T0))
    await s.job('ring.poll').run(fresh.job)
    s.secrets.delete('token')
    const [poll] = ringPlugin({ ringApiFactory: s.ring.factory }).jobs
    const lost = s.make()
    await poll?.run(lost.job)
    expect(lost.raised).toMatchObject([
      {
        alert: 'ring.connectionDown',
        key: 'server',
        message: { text: 'Ring needs a new sign-in with 2FA: open the Ring widget.' },
      },
    ])
  })

  it("drops a client Ring doesn't answer, and makes a new one next time", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const s = setup()
      s.ring.mode = 'hang'
      const ctx = s.make()
      const poll = s.job('ring.poll').run(ctx.job)
      await vi.advanceTimersByTimeAsync(30_000)
      await poll
      expect(s.ring.apis[0]?.disconnected).toBe(true)
      expect((await s.db.select().from(t.state))[0]).toMatchObject({
        connection: 'down',
        message: "Ring didn't answer within 30 s.",
      })
      s.ring.mode = 'ok'
      await s.job('ring.poll').run(ctx.job)
      expect(s.ring.made).toEqual([TOKEN_1, TOKEN_1])
      expect((await s.db.select().from(t.state))[0]?.connection).toBe('ok')
    } finally {
      vi.useRealTimers()
    }
  })

  it('lets a dropped client go only once the sign-in step out is done (SQ-10)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let answer: (auth: { refresh_token: string }) => void = () => undefined
      const s = setup({
        restClientFactory: () =>
          Promise.resolve({
            getCurrentAuth: () =>
              new Promise<{ refresh_token: string }>((resolve) => {
                answer = resolve
              }),
            getAuth: () => Promise.reject(new Error('not used here')),
            clearTimeouts: () => undefined,
          }),
      })
      s.ring.mode = 'hang'
      const ctx = s.make()
      const signingIn = s.action('ring.signIn').run({ email: EMAIL, password: PASSWORD }, ctx.ctx)
      // The read times out and its client is dropped while the sign-in waits on Ring: its
      // disconnect() would clear the sign-in's own retry wait too, which then never ends.
      const poll = s.job('ring.poll').run(ctx.job)
      await vi.advanceTimersByTimeAsync(30_000)
      await poll
      expect(s.ring.apis[0]?.disconnected).toBe(false)
      s.ring.mode = 'ok'
      answer({ refresh_token: TOKEN_2 })
      expect(await signingIn).toEqual({ status: 'signed_in' })
      expect(s.ring.apis[0]?.disconnected).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits longer before each new client while Ring keeps failing, and starts over on a good read (#1207)', async () => {
    const s = setup()
    s.ring.mode = 'unavailable'
    const warned: { fields: object; msg: string | undefined }[] = []
    const quiet = () => undefined
    const log = {
      debug: quiet,
      info: quiet,
      error: quiet,
      warn: (fields: object, msg?: string) => {
        warned.push({ fields, msg })
      },
    }
    let last = s.make()
    /** A poll at `minutes` past T0: the clients made so far and the state's message. */
    const pollAt = async (minutes: number) => {
      last = s.make({ now: new Date(T0.getTime() + minutes * 60_000), log })
      await s.job('ring.poll').run(last.job)
      const [row] = await s.db.select().from(t.state)
      return { made: s.ring.made.length, message: row?.message ?? null }
    }
    // The first failure drops the client; one glitch costs one poll, so the next makes another.
    expect((await pollAt(0)).made).toBe(1)
    expect((await pollAt(1)).made).toBe(2)
    // Its failure was the second restart in a row: no client for 2 minutes. The wait's own
    // refusal made no call (#1501): the last real failure stays the line, and nothing is warned
    // of, counted or sent as a connection change.
    warned.length = 0
    expect(await pollAt(2)).toEqual({ made: 2, message: 'Ring answered HTTP 503.' })
    expect(warned).toEqual([])
    expect(last.emitted).toEqual([])
    expect((await pollAt(3)).made).toBe(3)
    expect(warned.find((w) => w.msg === 'Ring read failed')?.fields).toMatchObject({ inARow: 3 })
    // Then 4 minutes, 8, 16 and 30 at most: never a client a minute.
    expect((await pollAt(6)).made).toBe(3)
    expect((await pollAt(7)).made).toBe(4)
    expect((await pollAt(14)).made).toBe(4)
    expect((await pollAt(15)).made).toBe(5)
    expect((await pollAt(31)).made).toBe(6)
    expect((await pollAt(60)).made).toBe(6)
    expect((await pollAt(61)).made).toBe(7)
    expect((await pollAt(90)).made).toBe(7)
    expect((await pollAt(91)).made).toBe(8)
    // Ring answers again: a good read starts the count over, so the next failure waits for none.
    s.ring.mode = 'ok'
    expect((await pollAt(121)).made).toBe(9)
    expect((await s.db.select().from(t.state))[0]?.connection).toBe('ok')
    s.ring.mode = 'unavailable'
    expect((await pollAt(122)).made).toBe(9)
    expect((await pollAt(123)).made).toBe(10)
  })

  it("says this PC can't reach Ring, and doesn't grow the wait for it (#1501)", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const s = setup()
      s.ring.mode = 'offline'
      const restarts: object[] = []
      const quiet = () => undefined
      const log = {
        debug: quiet,
        info: quiet,
        error: quiet,
        warn: (fields: object, msg?: string) => {
          if (msg === 'restarting the Ring client') restarts.push(fields)
        },
      }
      const pollAt = async (minutes: number) => {
        const now = new Date(T0.getTime() + minutes * 60_000)
        const poll = s.job('ring.poll').run(s.make({ now, log }).job)
        await vi.advanceTimersByTimeAsync(30_000)
        await poll
        const [row] = await s.db.select().from(t.state)
        return { made: s.ring.made.length, message: row?.message ?? null }
      }
      // Each read times out right after the library's ENOTFOUND line; each next one makes a new
      // client at once, where Ring failing would wait 2 minutes from the second.
      for (const minute of [0, 1, 2]) {
        expect(await pollAt(minute)).toEqual({
          made: minute + 1,
          message: "This PC can't reach Ring (ENOTFOUND).",
        })
      }
      // A read within 25 s of an offline restart (a body's snapshot) makes no client.
      expect(await pollAt(2.25)).toEqual({
        made: 3,
        message: "This PC can't reach Ring (ENOTFOUND).",
      })
      const offline = { timeout: true, failures: 1, restarts: 0, code: 'ENOTFOUND' }
      expect(restarts).toEqual([offline, offline, offline])
      // The network is back: the first read makes a new client, and works.
      s.ring.mode = 'ok'
      expect((await pollAt(3)).made).toBe(4)
      expect((await s.db.select().from(t.state))[0]?.connection).toBe('ok')
    } finally {
      vi.useRealTimers()
    }
  })

  it('warns of nothing a minute while signed out, and logs the change to signed out once (#1273)', async () => {
    const s = setup()
    s.secrets.delete('token')
    const lines: { level: string; fields: object; msg: string | undefined }[] = []
    const at = (level: string) => (fields: object, msg?: string) => {
      lines.push({ level, fields, msg })
    }
    const log = { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') }
    // Five minutes of polls, a minute apart on the fake clock.
    for (let minute = 0; minute < 5; minute++) {
      const now = new Date(T0.getTime() + minute * 60_000)
      await s.job('ring.poll').run(s.make({ now, log }).job)
    }
    expect(lines.filter((l) => l.level === 'warn' || l.level === 'error')).toEqual([])
    expect(lines.filter((l) => l.msg === 'Ring connection changed')).toEqual([
      { level: 'info', fields: { status: 'signed_out' }, msg: 'Ring connection changed' },
    ])
    expect(s.ring.made).toEqual([])
  })

  it('still warns each time a signed-in read fails (#1273)', async () => {
    const s = setup()
    s.ring.mode = 'unavailable'
    const warned: string[] = []
    const quiet = () => undefined
    const log = {
      debug: quiet,
      info: quiet,
      warn: (_fields: object, msg?: string) => {
        warned.push(msg ?? '')
      },
      error: quiet,
    }
    for (let minute = 0; minute < 2; minute++) {
      const now = new Date(T0.getTime() + minute * 60_000)
      await s.job('ring.poll').run(s.make({ now, log }).job)
    }
    expect(warned.filter((m) => m === 'Ring read failed')).toHaveLength(2)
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
    // ring-client-api loads cold here: on a busy CI runner that alone has passed 5 s, and 30 s
    // with every runner on the machine busy (PR #526), and past 60 s with several runs at once
    // (PR #609).
  }, 120_000)
})

describe('the Ring sign-in', () => {
  const signIns = (factory: RestClientFactory) => {
    const core = new CoreRing({
      factory: new FakeRing().factory,
      fetch: () => Promise.reject(new Error('not used here')),
    })
    return new SignIns(factory, core)
  }

  it('lets a sign-in left waiting for its code go after 10 minutes, with no other call', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const ring = fakeSignIn(CODE, TOKEN_2)
      const s = signIns(ring.factory)
      const { ctx } = fakeContext({ now: T0 })
      const first = await s.run(ctx, { email: EMAIL, password: PASSWORD })
      expect(first).toMatchObject({ status: 'code_needed' })
      expect(s.waiting).toBe(1)
      // The client holding the email and password is let go, not kept until the next sign-in.
      await vi.advanceTimersByTimeAsync(ATTEMPT_MS + 1_000)
      expect(s.waiting).toBe(0)
      expect(ring.out.cleared).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves no timer behind once a 2FA sign-in finishes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const s = signIns(fakeSignIn(CODE, TOKEN_2).factory)
      const { ctx } = fakeContext({ now: T0 })
      const asked = await s.run(ctx, { email: EMAIL, password: PASSWORD })
      if (asked.status !== 'code_needed') throw new Error('no code asked for')
      expect(vi.getTimerCount()).toBe(1)
      const done = await s.run(ctx, {
        email: EMAIL,
        password: PASSWORD,
        code: CODE,
        attempt: asked.attempt,
      })
      expect(done).toEqual({ status: 'signed_in' })
      // Nothing holds the sign-in, or what it was given, for the rest of the 10 minutes.
      expect(s.waiting).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('signs in with 2FA, keeps the attempt through a wrong code, and logs none of it', async () => {
    const ring = fakeSignIn(CODE, TOKEN_3)
    const s = setup({ restClientFactory: ring.factory })
    const lines: unknown[] = []
    const at = (level: string) => (fields: object, msg?: string) => {
      lines.push([level, fields, msg])
    }
    const log = { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') }
    const { ctx } = s.make({ log })
    const signIn = s.action('ring.signIn')
    const asked = (await signIn.run({ email: EMAIL, password: PASSWORD }, ctx)) as {
      status: string
      attempt: string
    }
    expect(asked).toMatchObject({
      status: 'code_needed',
      prompt: 'Please enter the code sent to your text/email',
    })

    const wrong = ['99', '99', '99'].join('')
    const step = (code: string) =>
      signIn.run({ email: EMAIL, password: PASSWORD, code, attempt: asked.attempt }, ctx)
    const refused = (await step(wrong)) as { status: string; message: string }
    expect(refused.status).toBe('failed')
    expect(refused.message).not.toContain(wrong)
    expect(JSON.parse(s.secrets.get('token') ?? '{}')).toMatchObject({ refreshToken: TOKEN_1 })

    // The same attempt takes the right code; only the new token is kept.
    expect(await step(CODE)).toEqual({ status: 'signed_in' })
    expect(JSON.parse(s.secrets.get('token') ?? '{}')).toMatchObject({ refreshToken: TOKEN_3 })
    expect(await step(CODE)).toMatchObject({ status: 'failed', message: /expired/ })

    const logged = JSON.stringify(lines)
    expect(lines.length).toBeGreaterThan(0)
    for (const value of [EMAIL, PASSWORD, CODE, wrong, TOKEN_3]) {
      expect(logged).not.toContain(value)
    }
  })
})

describe('scrub', () => {
  // Assembled: a run of letters and digits, as Ring's tokens and URL signatures are.
  const tokenish = 'ab12'.repeat(8)
  it.each([
    [`refresh ${TOKEN_1} refused`, 'refresh *** refused'],
    [`Bearer ${tokenish}`, 'Bearer ***'],
    [`signed in as ${EMAIL}`, 'signed in as <email>'],
    [
      `GET https://clips.example.com/a/7.mp4?sig=${tokenish}&expires=1 failed`,
      'GET https://clips.example.com/a/7.mp4 failed',
    ],
    [`${CAMERA_NAME} is offline`, '<camera> is offline'],
  ])('%s', (text, out) => {
    expect(scrub(text, { secrets: [TOKEN_1], names: [CAMERA_NAME] })).toBe(out)
  })
})
