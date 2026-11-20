// A kept body's saved place and size (ADR-0045): the `scene.keptPlaces` row, its one-portal route,
// the let-goes that forget it, and GET /v1/layout's `kept` part. Synthetic portals only.
import { describe, expect, it } from 'vitest'
import { openDatabase, type Db } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { settings } from '../src/db/schema/core.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { SCENE_CHANGED } from '../src/events/core-events.ts'
import { LayoutStore } from '../src/layout/store.ts'
import { standIns } from '../src/plugins/stand-ins.ts'
import { examplePlugin, testApp } from './helpers.ts'

const PORTALS = ['zorbulon', 'quibble', 'frobnitz']

async function freshStore(): Promise<{ db: Db; store: LayoutStore }> {
  const db = openDatabase(':memory:')
  await migrate(db.sqlite, [CORE_MIGRATIONS])
  return { db, store: new LayoutStore(db) }
}

async function savedPlaces(db: Db): Promise<unknown> {
  const rows = await db.orm.select().from(settings)
  return rows.find((r) => r.owner === 'layout' && r.key === 'scene.keptPlaces')?.value
}

describe('LayoutStore kept places', () => {
  it('saves a kept body’s place, forgets it with null, and refuses a portal not kept', async () => {
    const { db, store } = await freshStore()
    await store.setKept('zorbulon', true, PORTALS)
    expect(await store.setKeptPlace('zorbulon', { x: 40, y: 12 }, PORTALS)).toEqual({
      zorbulon: { x: 40, y: 12 },
    })
    expect(await store.keptPlaces(['zorbulon'])).toEqual({ zorbulon: { x: 40, y: 12 } })
    // Only the ids asked for: a portal off is left out of the answer, not the row.
    expect(await store.keptPlaces([])).toEqual({})
    expect(await store.setKeptPlace('zorbulon', null, PORTALS)).toEqual({})
    await expect(store.setKeptPlace('quibble', { x: 1, y: 1 }, PORTALS)).rejects.toMatchObject({
      code: 'not_kept',
    })
    await expect(store.setKeptPlace('glorp', { x: 1, y: 1 }, PORTALS)).rejects.toMatchObject({
      code: 'unknown_portal',
    })
    await expect(store.setKeptPlace('zorbulon', { x: 1.5, y: 20_001 }, PORTALS)).rejects.toThrow(
      'Layout setting',
    )
    expect(await savedPlaces(db)).toEqual({})
  })

  it('forgets the place when the body is let go, from the kept route or the desktop route', async () => {
    const { db, store } = await freshStore()
    for (const p of PORTALS) await store.setKept(p, true, PORTALS)
    for (const p of PORTALS) await store.setKeptPlace(p, { x: 10, y: 20 }, PORTALS)
    await store.setKept('zorbulon', false, PORTALS)
    await store.setDesktop('quibble', 'off', undefined, PORTALS, () => [])
    // Full again for one still kept keeps its place.
    await store.setDesktop('frobnitz', 'full', undefined, PORTALS, () => [])
    expect(await savedPlaces(db)).toEqual({ frobnitz: { x: 10, y: 20 } })
    await store.setDesktop('frobnitz', 'glance', undefined, PORTALS, () => ['line'])
    expect(await savedPlaces(db)).toEqual({})
  })

  it('reads a junk row entry by entry', async () => {
    const { db, store } = await freshStore()
    await store.setKept('zorbulon', true, PORTALS)
    await store.setKept('quibble', true, PORTALS)
    await db.orm.insert(settings).values({
      owner: 'layout',
      key: 'scene.keptPlaces',
      value: { zorbulon: { x: 5, y: 6 }, quibble: { x: -1, y: 0 }, 'Bad Id': { x: 1, y: 1 } },
      updatedAt: '2026-11-20T00:00:00.000Z',
    })
    expect(await store.keptPlaces(['zorbulon', 'quibble'])).toEqual({ zorbulon: { x: 5, y: 6 } })
  })
})

describe('PUT /v1/layout/<portal>/kept/place', () => {
  // The example declares a kept size here, as the GitHub portal does; its stand-in declares none.
  const wide = {
    ...examplePlugin,
    manifest: { ...examplePlugin.manifest, kept: { width: 760, height: 860 } },
  }
  const app = () => testApp({ plugins: [wide], standIns: standIns(2, new Set(['example'])) })
  type App = Awaited<ReturnType<typeof app>>
  const place = (t: App, portal: string, body: unknown, method = 'PUT') =>
    t.call(method, `/v1/layout/${portal}/kept/place`, { token: t.admin, body })
  const layout = async (t: App) =>
    (
      (await (await t.call('GET', '/v1/layout', { token: t.admin })).json()) as {
        scene: { kept: unknown }
      }
    ).scene.kept

  it('saves, answers in GET /v1/layout with the sizes, announces, and clears', async () => {
    const t = await app()
    const seen: unknown[] = []
    t.bus.subscribe([SCENE_CHANGED.topic], (e) => seen.push(e.payload))
    await t.call('PUT', '/v1/layout/example/kept', { token: t.admin, body: { kept: true } })
    await t.call('PUT', '/v1/layout/example-02/kept', { token: t.admin, body: { kept: true } })
    expect(await layout(t)).toEqual({
      ids: ['example', 'example-02'],
      places: {},
      sizes: { example: { width: 760, height: 860 } },
    })
    const before = seen.length
    const res = await place(t, 'example', { place: { x: 120, y: 48 } })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ places: { example: { x: 120, y: 48 } } })
    expect(seen.length).toBe(before + 1)
    expect(await layout(t)).toMatchObject({ places: { example: { x: 120, y: 48 } } })
    // PATCH too, as the hub's client sends it; null forgets the place.
    expect((await place(t, 'example', { place: null }, 'PATCH')).status).toBe(200)
    expect(await layout(t)).toMatchObject({ places: {} })
  })

  it('refuses a portal not kept, an unknown one and a bad body, and a let-go forgets it', async () => {
    const t = await app()
    const notKept = await place(t, 'example', { place: { x: 1, y: 1 } })
    expect(notKept.status).toBe(409)
    expect(await notKept.json()).toMatchObject({ error: 'not_kept' })
    const unknown = await place(t, 'zorbulon', { place: { x: 1, y: 1 } })
    expect(unknown.status).toBe(404)
    expect(await unknown.json()).toMatchObject({ error: 'unknown_portal' })
    await t.call('PUT', '/v1/layout/example/kept', { token: t.admin, body: { kept: true } })
    for (const body of [
      { place: { x: 1.5, y: 0 } },
      { place: { x: 0, y: 20_001 } },
      { x: 1, y: 1 },
    ]) {
      expect((await place(t, 'example', body)).status, JSON.stringify(body)).toBe(400)
    }
    const widget = t.tokens.createEphemeral('window:example', ['plugin:example'])
    const asWidget = await t.call('PUT', '/v1/layout/example/kept/place', {
      token: widget.token,
      body: { place: { x: 1, y: 1 } },
    })
    expect(asWidget.status).toBe(403)
    expect((await place(t, 'example', { place: { x: 1, y: 1 } })).status).toBe(200)
    await t.call('PUT', '/v1/layout/example/kept', { token: t.admin, body: { kept: false } })
    await t.call('PUT', '/v1/layout/example/kept', { token: t.admin, body: { kept: true } })
    expect(await layout(t)).toMatchObject({ ids: ['example'], places: {} })
  })
})
