// Bodies kept open beside the console (#700, ADR-0038 decision 6): the scene part `kept`, its
// one-id route, its read's filter, its event and the CLI's lines. Synthetic portals only.
import { describe, expect, it } from 'vitest'
import { SCENE } from '../src/auth/scopes.ts'
import { openDatabase, type Db } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { settings } from '../src/db/schema/core.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { startCore } from '../src/core.ts'
import { EventBus } from '../src/events/bus.ts'
import { SCENE_CHANGED } from '../src/events/core-events.ts'
import { watchScene } from '../src/layout/scene.ts'
import { KeptError, LayoutStore } from '../src/layout/store.ts'
import { keepPortal, showScene } from '../src/ops/layout.ts'
import { standIns } from '../src/plugins/stand-ins.ts'
import { silentLogger, tempHome, testApp, testConfig } from './helpers.ts'

const PORTALS = ['zorbulon', 'quibble', 'frobnitz', 'wibbet', 'snorkel', 'plonk', 'glib'] as const

async function freshStore(): Promise<{ db: Db; store: LayoutStore }> {
  const db = openDatabase(':memory:')
  await migrate(db.sqlite, [CORE_MIGRATIONS])
  return { db, store: new LayoutStore(db) }
}

async function savedRow(db: Db): Promise<unknown> {
  const rows = await db.orm.select().from(settings)
  return rows.find((r) => r.owner === 'layout' && r.key === 'scene.kept')?.value
}

describe('LayoutStore kept', () => {
  it('starts empty, adds in order, lets go, and asks nothing twice', async () => {
    const { db, store } = await freshStore()
    expect((await store.scene(PORTALS)).kept).toEqual({ ids: [] })
    expect(await store.setKept('quibble', true, PORTALS)).toEqual(['quibble'])
    expect(await store.setKept('zorbulon', true, PORTALS)).toEqual(['quibble', 'zorbulon'])
    // A duplicate keep changes nothing, and a let-go of what isn't kept writes nothing.
    expect(await store.setKept('quibble', true, PORTALS)).toEqual(['quibble', 'zorbulon'])
    expect(await store.setKept('wibbet', false, PORTALS)).toEqual(['quibble', 'zorbulon'])
    expect(await store.setKept('quibble', false, PORTALS)).toEqual(['zorbulon'])
    expect(await savedRow(db)).toEqual({ ids: ['zorbulon'] })
  })

  it('refuses a seventh and an unknown portal, writing nothing', async () => {
    const { db, store } = await freshStore()
    for (const p of PORTALS.slice(0, 6)) await store.setKept(p, true, PORTALS)
    // The refusal names the saved ids, so a portal that is off and still counted can be let go.
    await expect(store.setKept('glib', true, PORTALS)).rejects.toMatchObject({
      code: 'kept_full',
      message:
        '6 portals are already kept open: zorbulon, quibble, frobnitz, wibbet, snorkel, plonk.',
    })
    await expect(store.setKept('glorp', true, PORTALS)).rejects.toBeInstanceOf(KeptError)
    await expect(store.setKept('glorp', false, PORTALS)).rejects.toMatchObject({
      code: 'unknown_portal',
    })
    await expect(store.setKept('Not A Portal', true, PORTALS)).rejects.toThrow('Layout setting')
    expect(await savedRow(db)).toEqual({ ids: PORTALS.slice(0, 6) })
  })

  it('leaves a portal that is off out of the answer, keeps it saved, and lets it go', async () => {
    const { db, store } = await freshStore()
    await store.setKept('zorbulon', true, PORTALS)
    await store.setKept('quibble', true, PORTALS)
    const on = ['quibble']
    expect((await store.scene(on)).kept).toEqual({ ids: ['quibble'] })
    expect(await savedRow(db)).toEqual({ ids: ['zorbulon', 'quibble'] })
    // Back on, it is back, in the portal order (here by name, ADR-0040); while off, the owner can
    // still let it go.
    expect((await store.scene(PORTALS)).kept).toEqual({ ids: ['quibble', 'zorbulon'] })
    expect(await store.setKept('zorbulon', false, on)).toEqual(['quibble'])
  })

  it('reads a junk row entry by entry: a bad id or a repeat goes, six at most', async () => {
    const { db, store } = await freshStore()
    const junk = {
      ids: [
        'zorbulon',
        'Bad Id',
        7,
        'zorbulon',
        'quibble',
        'frobnitz',
        'wibbet',
        'plonk',
        'x',
        'y',
      ],
    }
    await db.orm.insert(settings).values({
      owner: 'layout',
      key: 'scene.kept',
      value: junk,
      updatedAt: '2026-11-08T00:00:00.000Z',
    })
    // The first six that fit, answered in the portal order (by name here).
    expect((await store.scene([...PORTALS, 'x', 'y'])).kept.ids).toEqual([
      'frobnitz',
      'plonk',
      'quibble',
      'wibbet',
      'x',
      'zorbulon',
    ])
  })

  it('never lets two writers undo each other, in either order', async () => {
    for (const order of [
      ['zorbulon', 'quibble'],
      ['quibble', 'zorbulon'],
    ] as const) {
      const { db, store } = await freshStore()
      await Promise.all(order.map((p) => store.setKept(p, true, PORTALS)))
      expect(await savedRow(db)).toEqual({ ids: order })
    }
  })
})

describe('PUT /v1/layout/<portal>/kept', () => {
  // example and six synthetic stand-ins of it (example-02 to example-07), each with a widget.
  const app = () => testApp({ standIns: standIns(6, new Set(['example'])) })
  const put = (t: Awaited<ReturnType<typeof app>>, portal: string, body: unknown, token?: string) =>
    t.call('PUT', `/v1/layout/${portal}/kept`, { token: token ?? t.admin, body })

  it('adds and removes one id for admin, publishes the retained event, and refuses the rest', async () => {
    const t = await app()
    const seen: { kept?: unknown }[] = []
    t.bus.subscribe([SCENE_CHANGED.topic], (e) => seen.push(e.payload as { kept?: unknown }))
    const res = await put(t, 'example', { kept: true })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ kept: { ids: ['example'] } })
    expect(seen.at(-1)?.kept).toEqual({ ids: ['example'] })
    expect(t.bus.retainedFor([SCENE_CHANGED.topic])).toHaveLength(1)
    // The same keep again is no change, so nothing new is published.
    expect((await put(t, 'example', { kept: true })).status).toBe(200)
    expect(seen).toHaveLength(1)
    for (const p of ['example-02', 'example-03', 'example-04', 'example-05', 'example-06']) {
      expect((await put(t, p, { kept: true })).status).toBe(200)
    }
    const full = await put(t, 'example-07', { kept: true })
    expect(full.status).toBe(409)
    expect(await full.json()).toMatchObject({ error: 'kept_full' })
    const unknown = await put(t, 'zorbulon', { kept: true })
    expect(unknown.status).toBe(404)
    expect(await unknown.json()).toMatchObject({ error: 'unknown_portal' })
    expect((await put(t, 'example', { kept: 'yes' })).status).toBe(400)
    expect((await put(t, 'Not_A_Portal', { kept: true })).status).toBe(400)
    expect(seen).toHaveLength(6)
    const gone = await put(t, 'example-02', { kept: false })
    const left = { ids: ['example', 'example-03', 'example-04', 'example-05', 'example-06'] }
    expect(await gone.json()).toEqual({ kept: left })
    expect(seen.at(-1)?.kept).toEqual(left)
  })

  it('needs admin: a body, the scene and no token are refused, and the part is not a PATCH', async () => {
    const t = await app()
    const widget = t.tokens.createEphemeral('window:example', ['plugin:example'])
    const scene = t.tokens.createEphemeral('window:scene', [SCENE])
    expect((await put(t, 'example', { kept: true }, widget.token)).status).toBe(403)
    expect((await put(t, 'example', { kept: true }, scene.token)).status).toBe(403)
    // PATCH too (the hub sends it), behind the same admin gate.
    const patchKept = (token?: string) =>
      t.call('PATCH', '/v1/layout/example/kept', {
        ...(token === undefined ? {} : { token }),
        body: { kept: true },
      })
    expect((await patchKept(widget.token)).status).toBe(403)
    expect((await patchKept()).status).toBe(401)
    expect((await patchKept(t.admin)).status).toBe(200)
    expect((await t.layout.scene(['example'])).kept.ids).toEqual(['example'])
    expect((await put(t, 'example', { kept: false })).status).toBe(200)
    expect((await t.call('PUT', '/v1/layout/example/kept', { body: { kept: true } })).status).toBe(
      401,
    )
    const patch = await t.call('PATCH', '/v1/layout/scene/kept', {
      token: t.admin,
      body: { ids: ['example'] },
    })
    expect(patch.status).toBe(404)
    expect((await t.layout.scene(['example'])).kept.ids).toEqual([])
  })

  it('lets two writers at once each keep their own, in either order', async () => {
    // The hub's keep and the shell's for a body are the same admin call on different ids.
    for (const pair of [
      ['example-03', 'example'],
      ['example', 'example-03'],
    ]) {
      const t = await app()
      await Promise.all(pair.map((p) => put(t, p, { kept: true })))
      const ids = (await t.layout.scene(['example', 'example-03'])).kept.ids
      expect([...ids].sort()).toEqual(['example', 'example-03'])
    }
  })

  it('is read with the other parts, by the scene and by the shell', async () => {
    const t = await app()
    await put(t, 'example-02', { kept: true })
    const scene = t.tokens.createEphemeral('window:scene', [SCENE])
    const read = await t.call('GET', '/v1/layout/scene', { token: scene.token })
    expect(await read.json()).toMatchObject({ scene: { kept: { ids: ['example-02'] } } })
    const all = await t.call('GET', '/v1/layout', { token: t.admin })
    expect(await all.json()).toMatchObject({ scene: { kept: { ids: ['example-02'] } } })
  })
})

describe('a kept change', () => {
  it('is published by the watch', async () => {
    const { store } = await freshStore()
    const bus = new EventBus(silentLogger())
    const stop = watchScene({
      store,
      bus,
      portals: () => PORTALS,
      everyMs: 10,
      now: () => new Date('2026-11-08T00:00:00.000Z'),
      log: silentLogger(),
    })
    try {
      await store.setKept('zorbulon', true, PORTALS)
      await expect
        .poll(() => bus.retainedFor([SCENE_CHANGED.topic])[0]?.payload)
        .toMatchObject({ kept: { ids: ['zorbulon'] } })
      await store.setKept('zorbulon', false, PORTALS)
      await expect
        .poll(() => bus.retainedFor([SCENE_CHANGED.topic])[0]?.payload)
        .toMatchObject({ kept: { ids: [] } })
    } finally {
      stop()
    }
  })

  it('is made from the CLI, which refuses an unknown portal and saves nothing', async () => {
    const home = await tempHome()
    try {
      const config = testConfig(home.home, { devPlugins: true })
      // The CLI needs a database: core makes it on its first start.
      await (await startCore(config, { stdout: false })).stop('test')
      const on = (await showScene(config)).belt.order
      const first = on[0]
      if (first === undefined) throw new Error('a dev home runs a portal with a widget')
      expect(await keepPortal(config, first, true)).toEqual([first])
      await expect(keepPortal(config, 'zorbulon', true)).rejects.toThrow('Not a portal')
      expect((await showScene(config)).kept.ids).toEqual([first])
      expect(await keepPortal(config, first, false)).toEqual([])
    } finally {
      await home.cleanup()
    }
  })
})
