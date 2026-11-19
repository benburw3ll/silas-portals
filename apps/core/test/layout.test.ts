import { describe, expect, it } from 'vitest'
import { openDatabase, type Db } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { SCENE } from '../src/auth/scopes.ts'
import { startCore } from '../src/core.ts'
import { settings } from '../src/db/schema/core.ts'
import { SCENE_CHANGED } from '../src/events/core-events.ts'
import { DEFAULT_SCENE } from '../src/layout/settings.ts'
import { LayoutError, LayoutStore, setScenePart } from '../src/layout/store.ts'
import { setScene, showScene } from '../src/ops/layout.ts'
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
      scene: expect.objectContaining({ mode: 'windows' }) as object,
      hotkeys: { bar: 'Super+Shift+Space', finding: 'Super+Shift+F' },
      hotkeyStatus: { bar: null, toggle: null, finding: null, updatedAt: null },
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

// --- The desktop scene (#387, ADR-0030).

const SYNTHETIC_REPORT = {
  setup: 'setup-a1',
  monitors: [{ key: 'mon-a1', primary: true, work: { w: 1000, h: 800 }, scale: 1 }],
}

async function writeRow(db: Db, key: string, value: unknown): Promise<void> {
  const updatedAt = '2026-11-08T00:00:00.000Z'
  await db.orm
    .insert(settings)
    .values({ owner: 'layout', key, value, updatedAt })
    .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } })
}

describe('LayoutStore scene', () => {
  it('reads the recorded defaults on a home that has never seen the scene', async () => {
    const { store } = await freshStore()
    expect(await store.scene([])).toEqual({
      mode: 'windows',
      gate: DEFAULT_SCENE.gate,
      belt: { limit: 6, order: [] },
      slots: { count: 3, views: [null, null, null] },
      focus: { open: 'click' },
      kept: { ids: [] },
    })
  })

  it.each([
    ['gate', { idleSize: 399 }],
    ['gate', { idleSize: 901 }],
    ['gate', { idleSize: 620.5 }],
    ['gate', { entryScale: 0.99 }],
    ['gate', { entryScale: 1.51 }],
    ['gate', { corner: 'top-right' }],
    ['gate', { monitor: 'Zorbulon Display 1' }],
    ['gate', { monitor: 'mon-zz' }],
    ['gate', { idleSize: 640, extra: 1 }],
    ['gate', { doorScale: 1.3 }],
    ['gate', { doorScale: 0.75 }],
    ['gate', { style: 'round' }],
    ['belt', { limit: 0 }],
    ['belt', { limit: 13 }],
    ['belt', { order: ['example', 'example'] }],
    ['belt', { order: ['Not_A_Portal'] }],
    ['slots', { count: -1 }],
    ['slots', { count: 7 }],
    ['slots', { views: [null] }],
    ['slots', { count: 1, views: [{ portal: 'example', view: 'a view with spaces' }] }],
    ['focus', { open: 'double-click' }],
    ['mode', { mode: 'tiles' }],
  ] as const)('refuses %s %j and saves nothing', async (part, body) => {
    const { store } = await freshStore()
    await store.setMonitors(SYNTHETIC_REPORT)
    const before = await store.scene(['example'])
    await expect(setScenePart(store, part, body)).rejects.toBeInstanceOf(LayoutError)
    expect(await store.scene(['example'])).toEqual(before)
  })

  it('accepts every bound, and a monitor key from the last report', async () => {
    const { store } = await freshStore()
    await store.setMonitors(SYNTHETIC_REPORT)
    expect(await store.setGate({ idleSize: 400, entryScale: 1 })).toMatchObject({ idleSize: 400 })
    expect(await store.setGate({ idleSize: 900, entryScale: 1.5, monitor: 'mon-a1' })).toEqual({
      monitor: 'mon-a1',
      corner: 'bottom-left',
      style: 'door',
      doorScale: 1,
      idleSize: 900,
      entryScale: 1.5,
    })
    expect(await store.setGate({ doorScale: 0.8 })).toMatchObject({ doorScale: 0.8 })
    expect(await store.setGate({ doorScale: 1.2 })).toMatchObject({ doorScale: 1.2 })
    expect(await store.setBelt({ limit: 1 })).toEqual({ limit: 1, order: null })
    expect(await store.setBelt({ limit: 12 })).toEqual({ limit: 12, order: null })
    expect(await store.setSlots({ count: 0 })).toEqual({ count: 0, views: [] })
    expect((await store.setSlots({ count: 6 })).views).toHaveLength(6)
    expect(await store.setFocus({ open: 'hover' })).toEqual({ open: 'hover' })
    expect(await store.setMode('scene')).toBe('scene')
  })

  it('derives the belt from the clusters, then the last tidy, then by name, cut to the limit', async () => {
    const { store } = await freshStore()
    const portals = ['usage', 'zorbulon', 'hue', 'example', 'weight']
    // Clusters: hue home; example, weight, zorbulon body (the default); usage mind.
    expect((await store.scene(portals)).belt.order).toEqual([
      'hue',
      'example',
      'weight',
      'zorbulon',
      'usage',
    ])
    // A tidy that puts zorbulon first makes it lead the body cluster.
    await store.setMonitors(SYNTHETIC_REPORT)
    await store.setSize('zorbulon', { w: 100, h: 100 })
    await store.setSize('weight', { w: 100, h: 100 })
    await store.setCluster('weight', 'mind')
    await store.tidy(['zorbulon', 'weight'])
    await store.setCluster('weight', 'body')
    expect(await store.order()).toEqual(['zorbulon', 'weight'])
    expect((await store.scene(portals)).belt.order).toEqual([
      'hue',
      'zorbulon',
      'weight',
      'example',
      'usage',
    ])
    await store.setBelt({ limit: 2 })
    expect((await store.scene(portals)).belt).toEqual({ limit: 2, order: ['hue', 'zorbulon'] })
  })

  it('keeps a saved order whole, shows only the portals on, and brings orbs back with the limit', async () => {
    const { store } = await freshStore()
    await store.setBelt({ limit: 2, order: ['usage', 'zorbulon', 'hue', 'weight'] })
    // zorbulon is off here: it is skipped, never dropped from the saved row.
    expect((await store.scene(['usage', 'hue', 'weight'])).belt.order).toEqual(['usage', 'hue'])
    await store.setBelt({ limit: 12 })
    expect((await store.scene(['usage', 'hue', 'weight'])).belt.order).toEqual([
      'usage',
      'hue',
      'weight',
    ])
    expect((await store.scene(['usage', 'zorbulon', 'hue', 'weight'])).belt.order).toHaveLength(4)
    expect(await store.setBelt({ order: null })).toEqual({ limit: 12, order: null })
  })

  it('pads or cuts the slots with the count, and keeps a view whose portal is off', async () => {
    const { store } = await freshStore()
    const view = { portal: 'zorbulon', view: 'glow' }
    expect(await store.setSlots({ views: [view, null, null] })).toEqual({
      count: 3,
      views: [view, null, null],
    })
    expect(await store.setSlots({ count: 5 })).toEqual({
      count: 5,
      views: [view, null, null, null, null],
    })
    expect(await store.setSlots({ count: 1 })).toEqual({ count: 1, views: [view] })
    expect((await store.scene([])).slots).toEqual({ count: 1, views: [view] })
  })

  it('reads a junk row from an older build as its default, field by field', async () => {
    const { db, store } = await freshStore()
    await writeRow(db, 'scene.mode', { mode: 'scene' })
    await writeRow(db, 'scene.gate', { monitor: 42, idleSize: 640, entryScale: 'big' })
    await writeRow(db, 'scene.belt', 'junk')
    await writeRow(db, 'scene.slots', {
      count: 2,
      views: [{ portal: 'Bad Id' }, { portal: 'example', view: 'v1' }, null],
    })
    await writeRow(db, 'scene.focus', [1, 2])
    expect(await store.scene(['example'])).toEqual({
      mode: 'windows',
      gate: { ...DEFAULT_SCENE.gate, idleSize: 640 },
      belt: { limit: 6, order: ['example'] },
      slots: { count: 2, views: [null, { portal: 'example', view: 'v1' }] },
      focus: { open: 'click' },
      kept: { ids: [] },
    })
  })

  it('reads a gate row saved before the style as the door, its classic numbers kept (#593)', async () => {
    const { db, store } = await freshStore()
    await writeRow(db, 'scene.gate', {
      monitor: 'primary',
      corner: 'bottom-left',
      idleSize: 700,
      entryScale: 1.2,
    })
    expect((await store.scene([])).gate).toEqual({
      monitor: 'primary',
      corner: 'bottom-left',
      style: 'door',
      doorScale: 1,
      idleSize: 700,
      entryScale: 1.2,
    })
  })

  it('switches the style without touching the classic size, and back (#593)', async () => {
    const { store } = await freshStore()
    await store.setGate({ idleSize: 660, entryScale: 1.3 })
    expect(await store.setGate({ style: 'classic' })).toMatchObject({
      style: 'classic',
      doorScale: 1,
      idleSize: 660,
      entryScale: 1.3,
    })
    await store.setGate({ style: 'door', doorScale: 0.9 })
    expect((await store.scene([])).gate).toMatchObject({
      style: 'door',
      doorScale: 0.9,
      idleSize: 660,
      entryScale: 1.3,
    })
  })

  it('leaves places, locks, dock, clusters, compact and tidy as they are, in both modes', async () => {
    for (const mode of ['windows', 'scene'] as const) {
      const { store } = await freshStore()
      await store.setMode(mode)
      await store.savePosition(
        'usage',
        { setup: 's1', monitor: 'm1', x: 1, y: 2 },
        at('2026-11-03T10:00:00Z'),
      )
      await store.setLocked('usage', false)
      await store.setDock({ monitor: 'primary', edge: 'left', gap: 4 })
      await store.setCluster('usage', 'home')
      await store.setCompact('usage', 'off')
      await store.setMonitors(SYNTHETIC_REPORT)
      await store.setSize('usage', { w: 100, h: 50 })
      await store.setGate({ idleSize: 700 })
      await store.setBelt({ limit: 3, order: ['usage'] })
      expect(await store.list()).toEqual([
        {
          widget: 'usage',
          locked: false,
          cluster: 'home',
          positions: [
            { setup: 's1', monitor: 'm1', x: 1, y: 2, updatedAt: '2026-11-03T10:00:00.000Z' },
          ],
        },
      ])
      expect(await store.dock()).toEqual({ monitor: 'primary', edge: 'left', gap: 4 })
      expect(await store.compact()).toEqual({ default: 'on', widgets: { usage: 'off' } })
      expect((await store.tidy()).places).toEqual([{ widget: 'usage', x: 8, y: 8 }])
      expect((await store.scene(['usage'])).mode).toBe(mode)
    }
  })
})

describe('/v1/layout/scene', () => {
  it('lets the scene token read it, and only that', async () => {
    const t = await testApp()
    const scene = t.tokens.createEphemeral('window:scene', [SCENE])
    const widget = t.tokens.createEphemeral('window:example', ['plugin:example'])
    const read = await t.call('GET', '/v1/layout/scene', { token: scene.token })
    expect(read.status).toBe(200)
    expect(await read.json()).toEqual({
      scene: expect.objectContaining({ mode: 'windows' }) as object,
    })
    expect((await t.call('GET', '/v1/layout/scene', { token: widget.token })).status).toBe(403)
    expect((await t.call('GET', '/v1/layout/scene')).status).toBe(401)
    // The scene's token writes nothing and reads nothing else here.
    expect((await t.call('GET', '/v1/layout', { token: scene.token })).status).toBe(403)
    const compact = await t.call('GET', '/v1/layout/example/compact', { token: scene.token })
    expect(compact.status).toBe(403)
    const write = await t.call('PATCH', '/v1/layout/scene/gate', {
      token: scene.token,
      body: { idleSize: 640 },
    })
    expect(write.status).toBe(403)
    expect((await t.layout.scene([])).gate.idleSize).toBe(620)
  })

  it('saves a part for admin, publishes the retained event, and refuses a bad value', async () => {
    const t = await testApp()
    const seen: unknown[] = []
    t.bus.subscribe([SCENE_CHANGED.topic], (e) => seen.push(e.payload))
    const patch = (part: string, body: unknown) =>
      t.call('PATCH', `/v1/layout/scene/${part}`, { token: t.admin, body })
    const res = await patch('gate', { idleSize: 640 })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ gate: { ...DEFAULT_SCENE.gate, idleSize: 640 } })
    expect(seen).toEqual([
      expect.objectContaining({
        mode: 'windows',
        gate: expect.objectContaining({ idleSize: 640 }) as object,
        at: expect.any(String) as string,
      }),
    ])
    expect(t.bus.retainedFor([SCENE_CHANGED.topic])).toHaveLength(1)
    // The door's size (#593): answered and published like any other gate field.
    const door = await patch('gate', { doorScale: 0.9 })
    expect(await door.json()).toEqual({
      gate: { ...DEFAULT_SCENE.gate, idleSize: 640, doorScale: 0.9 },
    })
    expect(seen.at(-1)).toMatchObject({ gate: { style: 'door', doorScale: 0.9 } })
    expect((await patch('gate', { doorScale: 1.3 })).status).toBe(400)
    expect(seen).toHaveLength(2)
    // The console (#694): accepted, read back, its sizes kept; the default stays the door.
    expect(DEFAULT_SCENE.gate.style).toBe('door')
    expect((await patch('gate', { style: 'console' })).status).toBe(200)
    const scene = (await (await t.call('GET', '/v1/layout/scene', { token: t.admin })).json()) as {
      scene: { gate: unknown }
    }
    expect(scene.scene.gate).toEqual({
      ...DEFAULT_SCENE.gate,
      style: 'console',
      idleSize: 640,
      doorScale: 0.9,
    })
    expect((await patch('gate', { style: 'Zorbulon' })).status).toBe(400)
    expect(seen).toHaveLength(3)
    expect(await (await patch('mode', { mode: 'scene' })).json()).toEqual({ mode: 'scene' })
    expect(seen).toHaveLength(4)
    expect((await patch('belt', { limit: 99 })).status).toBe(400)
    expect((await patch('zorbulon', {})).status).toBe(404)
    expect(seen).toHaveLength(4)
    const all = await t.call('GET', '/v1/layout', { token: t.admin })
    expect(await all.json()).toMatchObject({
      scene: { mode: 'scene', belt: { order: ['example'] } },
    })
  })

  it('names the slots that hold a card, for the shell, never storing it (ADR-0032)', async () => {
    const t = await testApp()
    const cards = async () =>
      (
        (await (await t.call('GET', '/v1/layout', { token: t.admin })).json()) as {
          scene: { cards: boolean[] }
        }
      ).scene.cards
    // Nothing is a card until the owner picks one.
    expect(await cards()).toEqual([false, false, false])
    const views = [
      { portal: 'example', view: 'today' },
      { portal: 'example', view: 'tally' },
      { portal: 'zorbulon', view: 'tally' },
    ]
    const saved = await t.call('PATCH', '/v1/layout/scene/slots', {
      token: t.admin,
      body: { views },
    })
    expect(saved.status).toBe(200)
    // A line is not a card, and a portal this core doesn't run never opens a window.
    expect(await cards()).toEqual([false, true, false])
    // The stored setting keeps its shape; the scene's own read has no `cards`.
    const scene = (await (await t.call('GET', '/v1/layout/scene', { token: t.admin })).json()) as {
      scene: Record<string, unknown>
    }
    expect(scene.scene.cards).toBeUndefined()
    expect(scene.scene.slots).toEqual({ count: 3, views })
  })
})

describe('the scene on a dev home', () => {
  it('switches the mode from the CLI, restarts a running core, and survives a restart', async () => {
    const home = await tempHome()
    try {
      const config = testConfig(home.home, { devPlugins: true })
      const restarts: string[] = []
      const core = await startCore(config, {
        stdout: false,
        onRestart: (reason) => restarts.push(reason),
        switchWatch: { everyMs: 20, settleMs: 10_000 },
      })
      expect((await showScene(config)).mode).toBe('windows')
      await setScene(config, 'mode', { mode: 'scene' })
      await expect.poll(() => restarts, { timeout: 2_000 }).toEqual(['desktop mode switched'])
      await core.stop('test')
      // The core that starts next starts in scene mode, and does not restart again.
      const again = await startCore(config, {
        stdout: false,
        onRestart: (reason) => restarts.push(reason),
        switchWatch: { everyMs: 20, settleMs: 10_000 },
      })
      await new Promise((resolve) => setTimeout(resolve, 200))
      await again.stop('test')
      expect(restarts).toEqual(['desktop mode switched'])
      expect((await showScene(config)).mode).toBe('scene')
      await expect(setScene(config, 'gate', { idleSize: 2000 })).rejects.toThrow('Layout setting')
      expect((await showScene(config)).gate.idleSize).toBe(620)
      // `cli layout scene set gate '{"style":"classic"}'` (#593).
      await setScene(config, 'gate', { style: 'classic' })
      expect((await showScene(config)).gate).toMatchObject({ style: 'classic', idleSize: 620 })
    } finally {
      await home.cleanup()
    }
  })
})

describe('/v1/layout/hotkeys (#504)', () => {
  it('saves the bar keys, takes the shell report, and forgets the bar report on new keys', async () => {
    const t = await testApp()
    const read = async () =>
      (await (await t.call('GET', '/v1/layout', { token: t.admin })).json()) as {
        hotkeys: unknown
        hotkeyStatus: unknown
      }
    expect(await read()).toMatchObject({
      hotkeys: { bar: 'Super+Shift+Space' },
      hotkeyStatus: { bar: null, toggle: null, updatedAt: null },
    })
    const report = { bar: 'taken', toggle: 'ok' }
    const put = await t.call('PUT', '/v1/layout/hotkeys/status', { token: t.admin, body: report })
    expect(put.status).toBe(200)
    expect((await read()).hotkeyStatus).toMatchObject(report)

    for (const body of [{ bar: 'Win+Q' }, { bar: 'Shift+K' }, { bar: 'Super+Shift' }, { x: 1 }]) {
      const res = await t.call('PATCH', '/v1/layout/hotkeys', { token: t.admin, body })
      expect(res.status, JSON.stringify(body)).toBe(400)
    }
    const res = await t.call('PATCH', '/v1/layout/hotkeys', {
      token: t.admin,
      body: { bar: 'Ctrl+Alt+K' },
    })
    expect(await res.json()).toEqual({ hotkeys: { bar: 'Ctrl+Alt+K', finding: 'Super+Shift+F' } })
    expect(await read()).toMatchObject({
      hotkeys: { bar: 'Ctrl+Alt+K' },
      hotkeyStatus: { bar: null, toggle: 'ok' },
    })
    // Only admins: a widget's token, and the shell's report body is checked.
    const widget = (await t.tokens.create('example', ['plugin:example'])).token
    const body = { bar: 'ok', toggle: 'ok' }
    expect((await t.call('PUT', '/v1/layout/hotkeys/status', { token: widget, body })).status).toBe(
      403,
    )
    const bad = { bar: 'maybe', toggle: 'ok' }
    expect(
      (await t.call('PUT', '/v1/layout/hotkeys/status', { token: t.admin, body: bad })).status,
    ).toBe(400)
  })

  it('saves the finding box keys (#505), forgets only its report, and refuses the bar keys', async () => {
    const t = await testApp()
    const patch = async (body: unknown) =>
      await t.call('PATCH', '/v1/layout/hotkeys', { token: t.admin, body })
    const status = async () =>
      (
        (await (await t.call('GET', '/v1/layout', { token: t.admin })).json()) as {
          hotkeyStatus: unknown
        }
      ).hotkeyStatus
    // A shell from before the finding box reports no finding: it reads as unknown.
    const old = { bar: 'ok', toggle: 'ok' }
    expect(
      (await t.call('PUT', '/v1/layout/hotkeys/status', { token: t.admin, body: old })).status,
    ).toBe(200)
    expect(await status()).toMatchObject({ finding: null })
    const report = { bar: 'ok', toggle: 'ok', finding: 'taken' }
    await t.call('PUT', '/v1/layout/hotkeys/status', { token: t.admin, body: report })
    expect(await status()).toMatchObject(report)

    // The bar's keys however written, the widgets' own toggle, or no Super, Ctrl or Alt.
    for (const finding of ['super+shift+space', 'Shift+Super+Space', 'Super+Shift+W', 'Shift+F']) {
      expect((await patch({ finding })).status, finding).toBe(400)
    }
    expect((await patch({ bar: 'Ctrl+Alt+KeyF', finding: 'Control+Alt+F' })).status).toBe(400)
    expect((await patch({ bar: 'Shift+Super+KeyW' })).status).toBe(400)
    const res = await patch({ finding: 'Ctrl+Alt+F' })
    expect(await res.json()).toEqual({
      hotkeys: { bar: 'Super+Shift+Space', finding: 'Ctrl+Alt+F' },
    })
    expect(await status()).toMatchObject({ bar: 'ok', toggle: 'ok', finding: null })
  })
})
