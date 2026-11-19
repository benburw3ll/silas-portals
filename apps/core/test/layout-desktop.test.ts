// One list for what sits on the desktop (ADR-0040): the glance list's shape and its read of the
// old `{ count, views }` row, the answer's one rule, and `PUT /v1/layout/<portal>/desktop`.
// Synthetic portals only.
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { ADMIN, SCENE } from '../src/auth/scopes.ts'
import { openDatabase, type Db } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { settings } from '../src/db/schema/core.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { EventBus } from '../src/events/bus.ts'
import { SCENE_CHANGED } from '../src/events/core-events.ts'
import type { AuthVariables } from '../src/http/middleware/auth.ts'
import { layoutRoutes } from '../src/http/routes/layout.ts'
import { LayoutStore } from '../src/layout/store.ts'
import { standIns } from '../src/plugins/stand-ins.ts'
import { silentLogger, testApp } from './helpers.ts'

async function freshStore(): Promise<{ db: Db; store: LayoutStore }> {
  const db = openDatabase(':memory:')
  await migrate(db.sqlite, [CORE_MIGRATIONS])
  return { db, store: new LayoutStore(db) }
}

async function writeRow(db: Db, key: string, value: unknown): Promise<void> {
  const updatedAt = '2026-11-08T00:00:00.000Z'
  await db.orm
    .insert(settings)
    .values({ owner: 'layout', key, value, updatedAt })
    .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } })
}

/** The two rows the desktop lives in, as saved, with their times. */
async function rows(db: Db): Promise<Record<string, unknown>> {
  const all = await db.orm.select().from(settings)
  const pick = (key: string) => all.find((r) => r.owner === 'layout' && r.key === key)
  return { slots: pick('scene.slots'), kept: pick('scene.kept') }
}

const a = { portal: 'frobnitz', view: 'glow' }
const b = { portal: 'quibble', view: 'hum' }

describe('the glance list', () => {
  it('reads an old { count, views } row in order, the empty ones and a repeat dropped, and a list as saved', async () => {
    const { db, store } = await freshStore()
    const on = ['frobnitz', 'quibble']
    await writeRow(db, 'scene.slots', { count: 4, views: [a, null, b, { ...a, view: 'dim' }] })
    expect((await store.scene(on)).slots).toEqual({ count: 2, views: [a, b] })
    // A whole list back as saved; the answer follows the portal order (by name here).
    expect(await store.setSlots([b, a])).toEqual({ count: 2, views: [b, a] })
    expect((await rows(db)).slots).toMatchObject({ value: [b, a] })
    expect((await store.scene(on)).slots).toEqual({ count: 2, views: [a, b] })
    // A hub before ADR-0040 sends { count, views }: read like an old row.
    expect(await store.setSlots({ count: 3, views: [a, null, b] })).toEqual({
      count: 2,
      views: [a, b],
    })
    expect(await store.setSlots({ count: 1 })).toEqual({ count: 1, views: [a] })
    // A list a portal is in twice, or past twelve, is refused.
    await expect(store.setSlots([a, a])).rejects.toThrow('Layout setting')
    const thirteen = Array.from({ length: 13 }, (_, i) => ({ portal: `p-${String(i)}`, view: 'v' }))
    await expect(store.setSlots(thirteen)).rejects.toThrow('Layout setting')
    expect((await rows(db)).slots).toMatchObject({ value: [a] })
  })

  it('answers the tiles of portals on and not kept, and the kept ids, in the portal order', async () => {
    const { db, store } = await freshStore()
    const on = ['zorbulon', 'quibble', 'wibbet', 'plonk']
    await writeRow(db, 'scene.belt', { order: ['wibbet', 'zorbulon', 'quibble'] })
    await writeRow(db, 'scene.slots', [
      { portal: 'zorbulon', view: 'v' },
      { portal: 'quibble', view: 'v' },
      { portal: 'frobnitz', view: 'v' },
      { portal: 'wibbet', view: 'v' },
    ])
    await writeRow(db, 'scene.kept', { ids: ['plonk', 'quibble'] })
    const scene = await store.scene(on)
    expect(scene.belt.order).toEqual(['wibbet', 'zorbulon', 'quibble', 'plonk'])
    // frobnitz is off and quibble is kept: neither is a tile; both rows keep them.
    expect(scene.slots).toEqual({
      count: 2,
      views: [
        { portal: 'wibbet', view: 'v' },
        { portal: 'zorbulon', view: 'v' },
      ],
    })
    expect(scene.kept.ids).toEqual(['quibble', 'plonk'])
    expect((await rows(db)).slots).toMatchObject({ value: { length: 4 } })
  })

  it('starts empty on a new home', async () => {
    const { store } = await freshStore()
    expect((await store.scene(['zorbulon'])).slots).toEqual({ count: 0, views: [] })
  })

  it('answers 400 to glance for a portal with no glance view, writing nothing', async () => {
    // Every portal with a widget gets a free line view (sceneOf), so the route alone is mounted
    // here with a portal that declares none.
    const { db, store } = await freshStore()
    const app = new Hono<{ Variables: AuthVariables }>()
    app.use(async (c, next) => {
      c.set('auth', { id: 't', name: 'test', scopes: [ADMIN], ephemeral: true, createdAt: '' })
      await next()
    })
    const bus = new EventBus(silentLogger())
    app.route('/', layoutRoutes(store, { bus, portals: () => ['zorbulon'], views: () => [] }))
    const res = await app.request('/zorbulon/desktop', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ show: 'glance' }),
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: 'no_glance_view' })
    expect(await rows(db)).toEqual({ slots: undefined, kept: undefined })
    expect(bus.retainedFor([SCENE_CHANGED.topic])).toEqual([])
  })
})

describe('PUT /v1/layout/<portal>/desktop', () => {
  // example (glance views today, picture, week, next, tally), example-02 to -04 (the free line)
  // and example-05 (every shape), each with a widget.
  const app = () => testApp({ standIns: standIns(4, new Set(['example'])) })
  type App = Awaited<ReturnType<typeof app>>
  const put = (t: App, portal: string, body: unknown, method = 'PUT', token?: string) =>
    t.call(method, `/v1/layout/${portal}/desktop`, { token: token ?? t.admin, body })
  const on = ['example', 'example-02', 'example-03', 'example-04', 'example-05']

  it('changes only its portal in both rows, and Full then Let go leaves it at a glance with its view', async () => {
    const t = await app()
    const seen: unknown[] = []
    t.bus.subscribe([SCENE_CHANGED.topic], (e) => seen.push(e.payload))
    const other = { portal: 'example-05', view: 'week' }
    await t.layout.setSlots([other])
    await t.layout.setKept('example-03', true, on)
    const answer = async (portal: string, body: unknown) => {
      const res = await put(t, portal, body)
      expect(res.status, JSON.stringify(body)).toBe(200)
      return await res.json()
    }
    // Glance with no view: the portal's first declared one, added last.
    expect(await answer('example', { show: 'glance' })).toEqual({
      desktop: { show: 'glance', view: 'today' },
    })
    expect(await answer('example', { show: 'glance', view: 'tally' })).toEqual({
      desktop: { show: 'glance', view: 'tally' },
    })
    const tally = { portal: 'example', view: 'tally' }
    expect((await rows(t.db)).slots).toMatchObject({ value: [other, tally] })
    // Full keeps its body and leaves its entry; its tile leaves the answer.
    expect(await answer('example', { show: 'full' })).toEqual({
      desktop: { show: 'full', view: 'tally' },
    })
    expect(await rows(t.db)).toMatchObject({
      slots: { value: [other, tally] },
      kept: { value: { ids: ['example-03', 'example'] } },
    })
    expect((await t.layout.scene(on)).slots.views).toEqual([other])
    expect(seen.at(-1)).toMatchObject({ kept: { ids: ['example', 'example-03'] } })
    // "Let go" on the body: back at a glance with its view.
    expect(
      (await t.call('PUT', '/v1/layout/example/kept', { token: t.admin, body: { kept: false } }))
        .status,
    ).toBe(200)
    expect((await t.layout.scene(on)).slots.views).toEqual([tally, other])
    // Glance on a kept portal lets go of its body in the same write.
    await answer('example-03', { show: 'full' })
    await t.layout.setSlots([other, tally, { portal: 'example-03', view: 'x' }])
    expect(await answer('example-05', { show: 'full' })).toEqual({
      desktop: { show: 'full', view: 'week' },
    })
    expect(await answer('example-05', { show: 'glance' })).toEqual({
      desktop: { show: 'glance', view: 'week' },
    })
    expect((await rows(t.db)).kept).toMatchObject({ value: { ids: ['example-03'] } })
    // Off takes it out of both; the others stay. Asking again writes nothing.
    expect(await answer('example', { show: 'off' })).toEqual({
      desktop: { show: 'off', view: null },
    })
    const after = await rows(t.db)
    expect(after).toMatchObject({
      slots: { value: [other, { portal: 'example-03', view: 'x' }] },
      kept: { value: { ids: ['example-03'] } },
    })
    const published = seen.length
    expect(await answer('example', { show: 'off' })).toEqual({
      desktop: { show: 'off', view: null },
    })
    expect(await rows(t.db)).toEqual(after)
    expect(seen).toHaveLength(published)
  })

  it('refuses a 13th at a glance and a 7th kept with 409, and writes nothing', async () => {
    const t = await app()
    const twelve = Array.from({ length: 12 }, (_, i) => ({
      portal: `zorb-${String(i)}`,
      view: 'v',
    }))
    await t.layout.setSlots(twelve)
    await writeRow(t.db, 'scene.kept', { ids: ['k-1', 'k-2', 'k-3', 'k-4', 'k-5', 'k-6'] })
    const before = await rows(t.db)
    const glance = await put(t, 'example', { show: 'glance' })
    expect(glance.status).toBe(409)
    expect(await glance.json()).toMatchObject({ error: 'slots_full' })
    const full = await put(t, 'example', { show: 'full' })
    expect(full.status).toBe(409)
    expect(await full.json()).toMatchObject({ error: 'kept_full' })
    expect(await rows(t.db)).toEqual(before)
    // A saved portal that is off can always be taken off.
    expect((await put(t, 'zorb-3', { show: 'off' })).status).toBe(200)
    expect((await put(t, 'zorb-3', { show: 'glance' })).status).toBe(404)
  })

  it('answers 400 to an undeclared view and a bad body, and 404 to an unknown portal', async () => {
    const t = await app()
    const refused = async (portal: string, body: unknown, status: number, error: string) => {
      const res = await put(t, portal, body)
      expect(res.status, JSON.stringify(body)).toBe(status)
      expect(await res.json()).toMatchObject({ error })
    }
    await refused('example', { show: 'glance', view: 'glow' }, 400, 'unknown_view')
    await refused('example', { show: 'full', view: 'today' }, 400, 'invalid_request')
    await refused('example', { show: 'medium' }, 400, 'invalid_request')
    await refused('example', { show: 'glance', extra: 1 }, 400, 'invalid_request')
    await refused('Not_A_Portal', { show: 'off' }, 400, 'invalid_request')
    await refused('zorbulon', { show: 'full' }, 404, 'unknown_portal')
    await refused('zorbulon', { show: 'off' }, 404, 'unknown_portal')
    expect(await rows(t.db)).toEqual({ slots: undefined, kept: undefined })
  })

  it('needs admin for PUT and PATCH: a widget or scene token gets 403, none 401', async () => {
    const t = await app()
    const widget = t.tokens.createEphemeral('window:example', ['plugin:example']).token
    const scene = t.tokens.createEphemeral('window:scene', [SCENE]).token
    const body = { show: 'glance' }
    for (const method of ['PUT', 'PATCH']) {
      expect((await put(t, 'example', body, method, widget)).status, method).toBe(403)
      expect((await put(t, 'example', body, method, scene)).status, method).toBe(403)
      const none = await t.call(method, '/v1/layout/example/desktop', { body })
      expect(none.status, method).toBe(401)
    }
    expect(await rows(t.db)).toEqual({ slots: undefined, kept: undefined })
    expect((await put(t, 'example', body, 'PATCH')).status).toBe(200)
    expect((await t.layout.scene(on)).slots.views).toEqual([{ portal: 'example', view: 'today' }])
  })

  it('keeps a kept portal’s entry through an old slots card’s save, so Let go returns it to a glance', async () => {
    const t = await app()
    await put(t, 'example', { show: 'glance', view: 'tally' })
    await put(t, 'example', { show: 'full' })
    // Asking again for what is so writes nothing.
    const before = await rows(t.db)
    expect((await put(t, 'example', { show: 'full' })).status).toBe(200)
    expect(await rows(t.db)).toEqual(before)
    // The card saw no example tile, and saves what it shows.
    const card = { views: [{ portal: 'example-05', view: 'week' }] }
    const slots = '/v1/layout/scene/slots'
    expect((await t.call('PATCH', slots, { token: t.admin, body: card })).status).toBe(200)
    await t.call('PUT', '/v1/layout/example/kept', { token: t.admin, body: { kept: false } })
    expect((await t.layout.scene(on)).slots.views).toEqual([
      { portal: 'example', view: 'tally' },
      { portal: 'example-05', view: 'week' },
    ])
  })

  it('lets a desktop change and a keep at once each land, in either order', async () => {
    for (const first of ['desktop', 'kept'] as const) {
      const t = await app()
      const desktop = () => put(t, 'example', { show: 'glance' })
      const keep = () =>
        t.call('PUT', '/v1/layout/example-05/kept', { token: t.admin, body: { kept: true } })
      await Promise.all(first === 'desktop' ? [desktop(), keep()] : [keep(), desktop()])
      const scene = await t.layout.scene(on)
      expect(scene.slots.views).toEqual([{ portal: 'example', view: 'today' }])
      expect(scene.kept.ids).toEqual(['example-05'])
    }
  })
})
