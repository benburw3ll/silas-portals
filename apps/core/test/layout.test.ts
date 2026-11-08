import { describe, expect, it } from 'vitest'
import { openDatabase, type Db } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { LayoutStore } from '../src/layout/store.ts'
import { testApp } from './helpers.ts'

async function freshStore(): Promise<{ db: Db; store: LayoutStore }> {
  const db = openDatabase(':memory:')
  await migrate(db.sqlite, [CORE_MIGRATIONS])
  return { db, store: new LayoutStore(db) }
}

const at = (iso: string) => new Date(iso)

describe('LayoutStore', () => {
  it('starts empty, and a widget is locked until unlocked', async () => {
    const { store } = await freshStore()
    expect(await store.list()).toEqual([])
    await store.savePosition('usage', { setup: 's1', monitor: 'm1', x: 10, y: 20 })
    expect(await store.list()).toEqual([expect.objectContaining({ widget: 'usage', locked: true })])
    expect(await store.lock('usage')).toBeUndefined()
  })

  it('keeps one place per setup, newest first, and replaces a setup’s place', async () => {
    const { store } = await freshStore()
    await store.savePosition(
      'usage',
      { setup: 's1', monitor: 'm1', x: 1, y: 2 },
      at('2026-11-03T10:00:00Z'),
    )
    await store.savePosition(
      'usage',
      { setup: 's2', monitor: 'm2', x: 3, y: 4 },
      at('2026-11-03T11:00:00Z'),
    )
    await store.savePosition(
      'usage',
      { setup: 's1', monitor: 'm9', x: 5.5, y: -6 },
      at('2026-11-03T12:00:00Z'),
    )
    await store.setLocked('usage', false)
    await store.setLocked('hue', true)
    expect(await store.list()).toEqual([
      { widget: 'hue', locked: true, cluster: 'home', positions: [] },
      {
        widget: 'usage',
        locked: false,
        cluster: 'mind',
        positions: [
          { setup: 's1', monitor: 'm9', x: 5.5, y: -6, updatedAt: '2026-11-03T12:00:00.000Z' },
          { setup: 's2', monitor: 'm2', x: 3, y: 4, updatedAt: '2026-11-03T11:00:00.000Z' },
        ],
      },
    ])
  })
})

describe('/v1/layout', () => {
  it('is the shell’s alone: widget tokens get 403', async () => {
    const t = await testApp()
    const widget = t.tokens.createEphemeral('window:example', ['plugin:example'])
    expect((await t.call('GET', '/v1/layout', { token: widget.token })).status).toBe(403)
    const put = await t.call('PUT', '/v1/layout/example/lock', {
      token: widget.token,
      body: { locked: false },
    })
    expect(put.status).toBe(403)
    expect((await t.call('GET', '/v1/layout')).status).toBe(401)
  })

  it('saves places and locks, and lists them', async () => {
    const t = await testApp()
    const saved = await t.call('PUT', '/v1/layout/usage/position', {
      token: t.admin,
      body: { setup: 'a1b2c3', monitor: 'd4e5f6', x: 12.5, y: 40 },
    })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toEqual({
      position: {
        setup: 'a1b2c3',
        monitor: 'd4e5f6',
        x: 12.5,
        y: 40,
        updatedAt: expect.any(String) as string,
      },
    })
    const lock = await t.call('PUT', '/v1/layout/usage/lock', {
      token: t.admin,
      body: { locked: false },
    })
    expect(await lock.json()).toEqual({ locked: false })
    const list = await t.call('GET', '/v1/layout', { token: t.admin })
    expect(await list.json()).toEqual({
      widgets: [
        {
          widget: 'usage',
          locked: false,
          cluster: 'mind',
          positions: [expect.objectContaining({ setup: 'a1b2c3', x: 12.5 })],
        },
      ],
      dock: { monitor: 'primary', edge: 'right', gap: 0 },
      monitors: null,
      defaultClusters: expect.objectContaining({ hue: 'home', usage: 'mind' }) as object,
      compact: { default: 'on', widgets: {} },
    })
  })

  it.each([
    [
      'a bad widget id',
      '/v1/layout/Not_A_Plugin/position',
      { setup: 's', monitor: 'm', x: 0, y: 0 },
    ],
    ['a far-off number', '/v1/layout/usage/position', { setup: 's', monitor: 'm', x: 1e9, y: 0 }],
    [
      'a key with spaces',
      '/v1/layout/usage/position',
      { setup: 'my setup', monitor: 'm', x: 0, y: 0 },
    ],
    [
      'an unknown field',
      '/v1/layout/usage/position',
      { setup: 's', monitor: 'm', x: 0, y: 0, z: 1 },
    ],
    ['a missing field', '/v1/layout/usage/position', { setup: 's', x: 0, y: 0 }],
    ['a lock that isn’t true or false', '/v1/layout/usage/lock', { locked: 'yes' }],
  ])('refuses %s', async (_, path, body) => {
    const t = await testApp()
    const res = await t.call('PUT', path, { token: t.admin, body })
    expect(res.status).toBe(400)
    expect(await t.layout.list()).toEqual([])
  })
})
