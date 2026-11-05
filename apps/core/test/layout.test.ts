import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openDatabase, type Db } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import {
  importLegacyLayout,
  LEGACY_MONITOR,
  LegacyLayoutError,
} from '../src/layout/import-legacy.ts'
import { LayoutStore, LEGACY_SETUP } from '../src/layout/store.ts'
import { CliError } from '../src/ops/database.ts'
import { importLayout } from '../src/ops/layout.ts'
import { tempHome, testApp, testConfig } from './helpers.ts'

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
      { widget: 'hue', locked: true, positions: [] },
      {
        widget: 'usage',
        locked: false,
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
          positions: [expect.objectContaining({ setup: 'a1b2c3', x: 12.5 })],
        },
      ],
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

describe('importLegacyLayout', () => {
  const cleanups: (() => Promise<void>)[] = []
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup()
  })
  async function folder(): Promise<string> {
    const { home, cleanup } = await tempHome()
    cleanups.push(cleanup)
    return home
  }
  async function legacyRoot(content: string): Promise<string> {
    const home = await folder()
    await mkdir(join(home, 'data'), { recursive: true })
    await writeFile(join(home, 'data', 'layout.json'), content)
    return home
  }

  const V01 = JSON.stringify({
    usage: { left: 2140, top: 12 },
    hue: { left: -800.5, top: 300 },
    locks: { usage: false, meal: true },
  })

  it('brings places and locks over as they are, under the legacy setup', async () => {
    const { store } = await freshStore()
    // v0.1's PowerShell wrote it with a byte order mark.
    const root = await legacyRoot(String.fromCharCode(0xfeff) + V01)
    const results = await importLegacyLayout(store, root, ['usage', 'hue', 'meal', 'ring'])
    expect(results).toEqual([
      { widget: 'usage', position: 'imported', lock: 'imported' },
      { widget: 'hue', position: 'imported', lock: 'none' },
      { widget: 'meal', position: 'none', lock: 'imported' },
      { widget: 'ring', position: 'none', lock: 'none' },
    ])
    expect(await store.positions('hue')).toEqual([
      {
        setup: LEGACY_SETUP,
        monitor: LEGACY_MONITOR,
        x: -800.5,
        y: 300,
        updatedAt: expect.any(String) as string,
      },
    ])
    expect(await store.lock('usage')).toBe(false)
    expect(await store.lock('meal')).toBe(true)
  })

  it('takes the meal widget’s place from its tracker, where v0.1 kept it', async () => {
    const { store } = await freshStore()
    const root = await legacyRoot(V01)
    await writeFile(
      join(root, 'data', 'meal-tracker.json'),
      String.fromCharCode(0xfeff) +
        JSON.stringify({ week: '2026-03-02', cur: 'Tue', left: 1210, top: 54.5 }),
    )
    expect(await importLegacyLayout(store, root, ['meal'])).toEqual([
      { widget: 'meal', position: 'imported', lock: 'imported' },
    ])
    expect((await store.positions('meal'))[0]).toMatchObject({ x: 1210, y: 54.5 })
    expect((await importLegacyLayout(store, root, ['meal']))[0]?.position).toBe('unchanged')
    // A tracker without a place (never moved) leaves none.
    await writeFile(
      join(root, 'data', 'meal-tracker.json'),
      JSON.stringify({ left: null, top: null }),
    )
    const { store: other } = await freshStore()
    expect((await importLegacyLayout(other, root, ['meal']))[0]?.position).toBe('none')
  })

  it('changes nothing the second time', async () => {
    const { store } = await freshStore()
    const root = await legacyRoot(V01)
    await importLegacyLayout(store, root, ['usage', 'hue'], at('2026-11-03T10:00:00Z'))
    const before = await store.list()
    const again = await importLegacyLayout(
      store,
      root,
      ['usage', 'hue'],
      at('2026-11-04T10:00:00Z'),
    )
    expect(again).toEqual([
      { widget: 'usage', position: 'unchanged', lock: 'kept' },
      { widget: 'hue', position: 'unchanged', lock: 'none' },
    ])
    expect(await store.list()).toEqual(before)
  })

  it('brings a moved v0.1 widget over again, but never overwrites a saved lock', async () => {
    const { store } = await freshStore()
    await importLegacyLayout(store, await legacyRoot(V01), ['usage'])
    await store.setLocked('usage', true)
    const moved = JSON.stringify({ usage: { left: 100, top: 100 }, locks: { usage: false } })
    const results = await importLegacyLayout(store, await legacyRoot(moved), ['usage'])
    expect(results).toEqual([{ widget: 'usage', position: 'imported', lock: 'kept' }])
    expect(await store.positions('usage')).toEqual([expect.objectContaining({ x: 100, y: 100 })])
    expect(await store.lock('usage')).toBe(true)
  })

  it('skips bad entries and ignores inherited names', async () => {
    const { store } = await freshStore()
    const root = await legacyRoot(
      JSON.stringify({ usage: { left: 'far', top: 1 }, hue: { left: 1, top: 2 }, locks: 'all' }),
    )
    const results = await importLegacyLayout(store, root, ['usage', 'hue', 'constructor'])
    expect(results.map((r) => [r.widget, r.position, r.lock])).toEqual([
      ['usage', 'none', 'none'],
      ['hue', 'imported', 'none'],
      ['constructor', 'none', 'none'],
    ])
  })

  it('says so when v0.1 has no layout file, or it isn’t JSON', async () => {
    const { store } = await freshStore()
    await expect(importLegacyLayout(store, await folder(), ['usage'])).rejects.toThrow(
      LegacyLayoutError,
    )
    await expect(importLegacyLayout(store, await legacyRoot('[1, 2'), ['usage'])).rejects.toThrow(
      /isn't a JSON object/,
    )
  })
})

describe('cli layout import-legacy', () => {
  it('needs the v0.1 checkout, widget ids and a database', async () => {
    const { home, cleanup } = await tempHome()
    try {
      await expect(importLayout(testConfig(home), ['usage'])).rejects.toThrow(/LEGACY_ROOT/)
      const config = testConfig(home, { legacyRoot: home })
      await expect(importLayout(config, [])).rejects.toThrow(/Name the widgets/)
      await expect(importLayout(config, ['Usage!'])).rejects.toThrow(/Not a widget id: Usage!/)
      await expect(importLayout(config, ['usage'])).rejects.toThrow(CliError)
    } finally {
      await cleanup()
    }
  })
})
