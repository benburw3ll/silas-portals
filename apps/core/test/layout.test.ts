import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openDatabase, type Db } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { LAYOUT, SCENE } from '../src/auth/scopes.ts'
import { startCore } from '../src/core.ts'
import { settings } from '../src/db/schema/core.ts'
import { SCENE_CHANGED } from '../src/events/core-events.ts'
import { clusterOf, DEFAULT_SCENE } from '../src/layout/settings.ts'
import { LayoutError, LayoutStore, setScenePart } from '../src/layout/store.ts'
import { setScene, showScene } from '../src/ops/layout.ts'
import { tempHome, testApp, testConfig } from './helpers.ts'

async function freshStore(): Promise<{ db: Db; store: LayoutStore }> {
  const db = openDatabase(':memory:')
  await migrate(db.sqlite, [CORE_MIGRATIONS])
  return { db, store: new LayoutStore(db) }
}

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

/** Every layout row, to prove a read or a refusal left them. */
async function allRows(db: Db): Promise<unknown> {
  const rows = await db.orm.select().from(settings)
  return {
    settings: rows.filter((r) => r.owner === 'layout').sort((a, b) => a.key.localeCompare(b.key)),
  }
}

/**
 * Rows like those widget windows left before ADR-0039 (#294, #295), all synthetic: the fossils
 * migration deletes them from a real home, and a read or a refusal still never touches them.
 */
async function writeWindowsRows(db: Db): Promise<void> {
  await writeRow(db, 'dock', { monitor: 'primary', edge: 'left', gap: 4 })
  await writeRow(db, 'sizes', { usage: { w: 100, h: 50 } })
  await writeRow(db, 'order', ['zorbulon', 'example'])
  await writeRow(db, 'compact', { default: 'off', widgets: { usage: 'on' } })
}

// --- The desktop scene (#387, ADR-0030), the scene and the console only (ADR-0039).

describe('LayoutStore scene', () => {
  it('reads the recorded defaults on a home that has never seen the scene', async () => {
    const { store } = await freshStore()
    expect(await store.scene([])).toEqual({
      mode: 'scene',
      gate: {
        monitor: 'primary',
        corner: 'bottom-left',
        style: 'console',
        doorScale: 1,
        idleSize: 620,
        entryScale: 1.11,
      },
      belt: { limit: 12, order: [] },
      slots: { count: 0, views: [] },
      focus: { open: 'click' },
      kept: { ids: [] },
    })
    expect(DEFAULT_SCENE).toMatchObject({ mode: 'scene', gate: { style: 'console' } })
  })

  it.each(['door', 'classic'])(
    'reads a home saved in windows mode, the %s, its sizes and a belt of 3 as the scene and the console, every row unchanged',
    async (style) => {
      const { db, store } = await freshStore()
      await writeRow(db, 'scene.mode', 'windows')
      await writeRow(db, 'scene.gate', { style, doorScale: 0.9, idleSize: 700, entryScale: 1.3 })
      await writeRow(db, 'scene.belt', { limit: 3, order: ['weight', 'usage'] })
      await writeWindowsRows(db)
      const before = await allRows(db)
      expect(await store.scene(['usage', 'zorbulon', 'hue', 'example', 'weight'])).toMatchObject({
        mode: 'scene',
        gate: DEFAULT_SCENE.gate,
        // The saved order first, then the rest in the default order, cluster (hue is home) then name:
        // never the last tidy's order (zorbulon before example), never cut to the saved limit.
        belt: { limit: 12, order: ['weight', 'usage', 'hue', 'example', 'zorbulon'] },
      })
      expect(await allRows(db)).toEqual(before)
    },
  )

  it('reads a junk row from an older build as its default, field by field', async () => {
    const { db, store } = await freshStore()
    await writeRow(db, 'scene.mode', { mode: 'tiles' })
    await writeRow(db, 'scene.gate', { monitor: 42, style: 'round', idleSize: 'big' })
    await writeRow(db, 'scene.belt', 'junk')
    await writeRow(db, 'scene.slots', {
      count: 2,
      views: [{ portal: 'Bad Id' }, { portal: 'example', view: 'v1' }, null],
    })
    await writeRow(db, 'scene.focus', [1, 2])
    expect(await store.scene(['example'])).toEqual({
      mode: 'scene',
      gate: DEFAULT_SCENE.gate,
      belt: { limit: 12, order: ['example'] },
      slots: { count: 1, views: [{ portal: 'example', view: 'v1' }] },
      focus: { open: 'click' },
      kept: { ids: [] },
    })
  })

  it.each([
    ['gate', { style: 'console' }],
    ['gate', { style: 'door' }],
    ['gate', { doorScale: 1 }],
    ['gate', { idleSize: 640 }],
    ['gate', { entryScale: 1.2 }],
    ['gate', { corner: 'bottom-left' }],
    ['gate', { monitor: 'Zorbulon Display 1' }],
    ['gate', { monitor: 'mon-zz' }],
    ['belt', { limit: 3 }],
    ['belt', { limit: 12, order: ['example'] }],
    ['belt', {}],
    ['belt', { order: ['example', 'example'] }],
    ['belt', { order: ['Not_A_Portal'] }],
    ['slots', { count: -1 }],
    ['slots', { count: 13 }],
    [
      'slots',
      [
        { portal: 'example', view: 'a' },
        { portal: 'example', view: 'b' },
      ],
    ],
    ['slots', { count: 1, views: [{ portal: 'example', view: 'a view with spaces' }] }],
    ['focus', { open: 'double-click' }],
  ] as const)('refuses %s %j and saves nothing', async (part, body) => {
    const { db, store } = await freshStore()
    await store.setMonitors(SYNTHETIC_REPORT)
    await writeRow(db, 'scene.gate', { monitor: 'primary', style: 'door', doorScale: 0.9 })
    await writeRow(db, 'scene.belt', { limit: 3, order: null })
    const before = await allRows(db)
    await expect(setScenePart(store, part, body)).rejects.toBeInstanceOf(LayoutError)
    expect(await allRows(db)).toEqual(before)
  })

  it('saves the monitor and the order, keeping what else the rows hold, unread', async () => {
    const { db, store } = await freshStore()
    await store.setMonitors(SYNTHETIC_REPORT)
    await writeRow(db, 'scene.gate', { monitor: 'primary', style: 'classic', idleSize: 700 })
    await writeRow(db, 'scene.belt', { limit: 3, order: null })
    expect(await store.setGate({ monitor: 'mon-a1' })).toEqual({
      ...DEFAULT_SCENE.gate,
      monitor: 'mon-a1',
    })
    expect(await store.setBelt({ order: ['usage', 'hue'] })).toEqual({
      limit: 12,
      order: ['usage', 'hue'],
    })
    const rows = (await allRows(db)) as { settings: { key: string; value: unknown }[] }
    const row = (key: string) => rows.settings.find((r) => r.key === key)?.value
    expect(row('scene.gate')).toEqual({ monitor: 'mon-a1', style: 'classic', idleSize: 700 })
    expect(row('scene.belt')).toEqual({ limit: 3, order: ['usage', 'hue'] })
    expect((await store.scene(['hue', 'usage', 'weight'])).belt.order).toEqual([
      'usage',
      'hue',
      'weight',
    ])
    expect(await store.setBelt({ order: null })).toEqual({ limit: 12, order: null })
    expect((await store.scene(['hue', 'usage', 'weight'])).belt.order).toEqual([
      'hue',
      'weight',
      'usage',
    ])
  })
})

describe('/v1/layout', () => {
  it('answers every key it carried, the old settings fixed, reading none of widget windows’ rows', async () => {
    const t = await testApp()
    await writeWindowsRows(t.db)
    await writeRow(t.db, 'scene.mode', 'windows')
    await writeRow(t.db, 'scene.gate', { monitor: 'primary', style: 'door', doorScale: 0.9 })
    const res = await t.call('GET', '/v1/layout', { token: t.admin })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      widgets: [{ widget: 'example', locked: true, cluster: 'body', positions: [] }],
      dock: { monitor: 'primary', edge: 'right', gap: 0 },
      monitors: null,
      defaultClusters: expect.objectContaining({ hue: 'home', usage: 'mind' }) as object,
      compact: { default: 'on', widgets: {} },
      scene: {
        mode: 'scene',
        gate: DEFAULT_SCENE.gate,
        belt: { limit: 12, order: ['example'] },
        slots: { count: 0, views: [] },
        focus: { open: 'click' },
        // ADR-0046: the kept bodies' saved places and their manifests' sizes, none here.
        kept: { ids: [], places: {}, sizes: {} },
        cards: [],
      },
      // ADR-0069: the example's declared sizes, the compact width flat.
      portalSizes: { example: { compact: 340, wide: { width: 656, height: 760 }, tile: 1 } },
      hotkeys: { bar: 'Super+Shift+Space', finding: 'Super+Shift+F' },
      hotkeyStatus: { bar: null, toggle: null, finding: null, updatedAt: null },
    })
  })

  it('answers 404 to widget windows’ routes and the mode, and 400 to a style or a size, saving nothing', async () => {
    const t = await testApp()
    const seen: unknown[] = []
    t.bus.subscribe([SCENE_CHANGED.topic], (e) => seen.push(e.payload))
    const before = await allRows(t.db)
    const gone: [string, string, unknown][] = [
      ['PATCH', '/v1/layout/scene/mode', { mode: 'windows' }],
      ['POST', '/v1/layout/tidy', {}],
      ['PUT', '/v1/layout/example/position', { setup: 's', monitor: 'm', x: 0, y: 0 }],
      ['PUT', '/v1/layout/example/lock', { locked: false }],
      ['PUT', '/v1/layout/example/size', { w: 100, h: 100 }],
      ['PUT', '/v1/layout/dock', { monitor: 'primary', edge: 'left', gap: 0 }],
      ['PATCH', '/v1/layout/dock', { monitor: 'primary', edge: 'left', gap: 0 }],
      ['PUT', '/v1/layout/compact', { default: 'off' }],
      ['PATCH', '/v1/layout/compact', { default: 'off' }],
      ['GET', '/v1/layout/example/compact', undefined],
      ['PUT', '/v1/layout/example/compact', { compact: 'off' }],
      ['PATCH', '/v1/layout/example/compact', { compact: 'off' }],
    ]
    for (const [method, path, body] of gone) {
      const res = await t.call(method, path, { token: t.admin, body })
      expect(res.status, `${method} ${path}`).toBe(404)
    }
    const patch = (part: string, body: unknown) =>
      t.call('PATCH', `/v1/layout/scene/${part}`, { token: t.admin, body })
    for (const body of [
      { style: 'console' },
      { style: 'door' },
      { doorScale: 1 },
      { idleSize: 640 },
    ]) {
      expect((await patch('gate', body)).status, JSON.stringify(body)).toBe(400)
    }
    expect((await patch('belt', { limit: 3 })).status).toBe(400)
    expect(await allRows(t.db)).toEqual(before)
    expect(seen).toEqual([])
  })

  it('answers the scene, layout, hotkeys, monitors, kept and cluster routes as before, with the same scopes', async () => {
    const t = await testApp()
    const seen: unknown[] = []
    t.bus.subscribe([SCENE_CHANGED.topic], (e) => seen.push(e.payload))
    const scene = t.tokens.createEphemeral('window:scene', [SCENE]).token
    const widget = t.tokens.createEphemeral('window:example', ['plugin:example']).token
    // A paired screen's `layout` (#75) reaches all but the hub shell's own state.
    const screen = t.tokens.createEphemeral('window:hub', [LAYOUT]).token
    const hubShell = [
      'PATCH /v1/layout/hotkeys',
      'PUT /v1/layout/hotkeys/status',
      'PUT /v1/layout/monitors',
    ]
    const answers: Record<string, unknown> = {}
    const routes: [string, string, unknown][] = [
      ['GET', '/v1/layout/scene', undefined],
      ['GET', '/v1/layout', undefined],
      ['PATCH', '/v1/layout/scene/gate', { monitor: 'primary' }],
      ['PATCH', '/v1/layout/scene/belt', { order: ['example'] }],
      ['PATCH', '/v1/layout/scene/slots', [{ portal: 'example', view: 'today' }]],
      ['PATCH', '/v1/layout/scene/focus', { open: 'hover' }],
      ['PATCH', '/v1/layout/hotkeys', { bar: 'Ctrl+Alt+K' }],
      ['PUT', '/v1/layout/hotkeys/status', { bar: 'ok', toggle: 'ok' }],
      ['PUT', '/v1/layout/monitors', SYNTHETIC_REPORT],
      ['PUT', '/v1/layout/example/kept', { kept: true }],
      ['PATCH', '/v1/layout/example/kept', { kept: false }],
      ['PUT', '/v1/layout/example/cluster', { cluster: 'home' }],
      ['PATCH', '/v1/layout/example/cluster', { cluster: 'mind' }],
    ]
    for (const [method, path, body] of routes) {
      const key = `${method} ${path}`
      // The scene's token reads its scene and nothing else; a widget's reaches none; none is 401.
      expect((await t.call(method, path, { body })).status, key).toBe(401)
      expect((await t.call(method, path, { token: widget, body })).status, key).toBe(403)
      const asScene = (await t.call(method, path, { token: scene, body })).status
      expect(asScene, key).toBe(key === 'GET /v1/layout/scene' ? 200 : 403)
      const asScreen = (await t.call(method, path, { token: screen, body })).status
      expect(asScreen, key).toBe(hubShell.includes(key) ? 403 : 200)
      const res = await t.call(method, path, { token: t.admin, body })
      expect(res.status, key).toBe(200)
      answers[key] = await res.json()
    }
    // The gate and the order answer whole, the old sizes and limit fixed, as the hub parses them.
    expect(answers).toMatchObject({
      'PATCH /v1/layout/scene/gate': { gate: DEFAULT_SCENE.gate },
      'PATCH /v1/layout/scene/belt': { belt: { limit: 12, order: ['example'] } },
    })
    // Each change went out as the retained event (the gate and the order changed nothing).
    expect(seen.at(-1)).toMatchObject({ slots: { count: 1 }, focus: { open: 'hover' } })
    expect((await t.layout.clusters()).example).toBe('mind')
  })

  it('says why a cluster change is refused: a bad portal id is an issue too', async () => {
    const t = await testApp()
    const res = await t.call('PUT', '/v1/layout/Not_A_Portal/cluster', {
      token: t.admin,
      body: { cluster: 'home' },
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: string; issues: unknown[] }
    expect(body.error).toBe('invalid_request')
    expect(body.issues.length).toBeGreaterThan(0)
  })

  it('refuses a cluster for an id that is no portal with a widget, "scene" too, saving nothing', async () => {
    const t = await testApp()
    for (const id of ['zorbulon', 'scene']) {
      const res = await t.call('PUT', `/v1/layout/${id}/cluster`, {
        token: t.admin,
        body: { cluster: 'home' },
      })
      expect(res.status, id).toBe(404)
      expect(((await res.json()) as { error: string }).error, id).toBe('unknown_portal')
    }
    expect(await t.layout.clusters()).toEqual({})
    const ok = await t.call('PUT', '/v1/layout/example/cluster', {
      token: t.admin,
      body: { cluster: 'home' },
    })
    expect(ok.status).toBe(200)
  })
})

describe('/v1/layout/scene', () => {
  it('names the slots that hold a card, for the shell, never storing it (ADR-0032)', async () => {
    const t = await testApp()
    const cards = async () =>
      (
        (await (await t.call('GET', '/v1/layout', { token: t.admin })).json()) as {
          scene: { cards: boolean[] }
        }
      ).scene.cards
    // Nothing is at a glance until the owner picks it.
    expect(await cards()).toEqual([])
    const views = [
      { portal: 'example', view: 'tally' },
      { portal: 'zorbulon', view: 'tally' },
    ]
    const save = (body: unknown) =>
      t.call('PATCH', '/v1/layout/scene/slots', { token: t.admin, body })
    expect((await save(views)).status).toBe(200)
    // A portal this core doesn't run is no tile, so it never opens a window.
    expect(await cards()).toEqual([true])
    // The stored setting keeps its shape; the scene's own read has no `cards`.
    const scene = (await (await t.call('GET', '/v1/layout/scene', { token: t.admin })).json()) as {
      scene: Record<string, unknown>
    }
    expect(scene.scene.cards).toBeUndefined()
    expect(scene.scene.slots).toEqual({ count: 1, views: [views[0]] })
    // A line is not a card.
    expect((await save([{ portal: 'example', view: 'today' }])).status).toBe(200)
    expect(await cards()).toEqual([false])
  })
})

describe('the scene on a dev home', () => {
  it('keeps publishing the scene while a scene.mode row changes under a running core, never asking for a restart', async () => {
    const home = await tempHome()
    try {
      const config = testConfig(home.home, { devPlugins: true })
      const restarts: string[] = []
      const core = await startCore(config, {
        stdout: false,
        onRestart: (reason) => restarts.push(reason),
        switchWatch: { everyMs: 20, settleMs: 10_000 },
      })
      const published = () => core.bus.retainedFor([SCENE_CHANGED.topic])[0]?.payload
      try {
        await expect.poll(published).toMatchObject({ mode: 'scene', focus: { open: 'click' } })
        const first = published()
        // What an older build's hub or `cli layout mode` wrote: ten looks at the scene later, it
        // reads the same, so the published scene stands as it was and nothing restarts core.
        await writeRow(core.db, 'scene.mode', 'windows')
        await writeRow(core.db, 'scene.gate', { monitor: 'primary', style: 'classic' })
        await new Promise((resolve) => setTimeout(resolve, 200))
        expect(published()).toEqual(first)
        expect(restarts).toEqual([])
        // A part that still counts goes out, with the mode and the style as they read.
        await writeRow(core.db, 'scene.focus', { open: 'hover' })
        await expect.poll(published).toMatchObject({
          mode: 'scene',
          gate: { style: 'console' },
          focus: { open: 'hover' },
        })
        expect(restarts).toEqual([])
      } finally {
        await core.stop('test')
      }
      expect((await showScene(config)).mode).toBe('scene')
      await expect(setScene(config, 'gate', { style: 'classic' })).rejects.toThrow('Layout setting')
    } finally {
      await home.cleanup()
    }
  })
})

describe('cli layout', () => {
  it('has no mode, tidy or cluster, in its commands, its help or its list', async () => {
    const home = await tempHome()
    try {
      const cli = join(import.meta.dirname, '..', 'src', 'cli.ts')
      const env = { ...process.env, SILAS_HOME: home.home, SILAS_KEY_PROVIDER: 'file' }
      const runCli = async (args: string[]) => {
        const run = spawn(process.execPath, [cli, ...args], {
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        let out = ''
        run.stdout.on('data', (d: Buffer) => (out += d.toString()))
        run.stderr.on('data', (d: Buffer) => (out += d.toString()))
        const code = await new Promise<number | null>((resolve) => run.once('exit', resolve))
        return { code, out }
      }
      for (const args of [
        ['layout', 'mode', 'windows'],
        ['layout', 'tidy'],
      ]) {
        const { code, out } = await runCli(args)
        // An unknown command: the help, and exit code 2.
        expect(code, out).toBe(2)
        expect(out).toContain('layout scene set <part> <json>')
        expect(out).toContain('layout list                          Each portal with a widget.')
        expect(out).not.toMatch(/layout (mode|tidy)/)
        expect(out).not.toMatch(/style|idleSize|doorScale/)
        expect(out).not.toMatch(/cluster/i)
      }
      // `layout list` (#953): one portal id a line, with no cluster column.
      const { code, out } = await runCli(['layout', 'list'])
      expect(code, out).toBe(0)
      expect(out).not.toMatch(/cluster/i)
      for (const line of out.trim().split(/\r?\n/)) expect(line).toMatch(/^[a-z0-9-]+$/)
    } finally {
      await home.cleanup()
    }
  }, 30_000)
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

  it('gives the scene the bar keys and their report, and publishes the scene when either changes', async () => {
    const t = await testApp()
    const scene = t.tokens.createEphemeral('window:scene', [SCENE]).token
    const read = async () =>
      (
        (await (await t.call('GET', '/v1/layout/scene', { token: scene })).json()) as {
          bar: unknown
        }
      ).bar
    expect(await read()).toEqual({ keys: 'Super+Shift+Space', state: null })
    const seen: unknown[] = []
    t.bus.subscribe([SCENE_CHANGED.topic], (e) => seen.push(e.payload))
    const report = (bar: string) =>
      t.call('PUT', '/v1/layout/hotkeys/status', { token: t.admin, body: { bar, toggle: 'ok' } })
    await report('taken')
    expect(await read()).toEqual({ keys: 'Super+Shift+Space', state: 'taken' })
    expect(seen).toHaveLength(1)
    // The same report again, as at every shell start: nothing to read again.
    await report('taken')
    expect(seen).toHaveLength(1)
    await t.call('PATCH', '/v1/layout/hotkeys', { token: t.admin, body: { bar: 'Ctrl+Alt+K' } })
    expect(await read()).toEqual({ keys: 'Ctrl+Alt+K', state: null })
    expect(seen).toHaveLength(2)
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

describe('the portals’ default groups', () => {
  it('puts each shipped portal under its own heading, the owner’s choice first, an unknown one under body', () => {
    const groups = (ids: string[]) => ids.map((id) => clusterOf(id, {}))
    expect(new Set(groups(['hue', 'ring', 'echo', 'presence', 'red-light']))).toEqual(
      new Set(['home']),
    )
    expect(new Set(groups(['meal', 'weight', 'whoop', 'physique', 'quit-that']))).toEqual(
      new Set(['body']),
    )
    expect(new Set(groups(['deals', 'github', 'people', 'photos', 'todo']))).toEqual(
      new Set(['mind']),
    )
    expect(clusterOf('presence', { presence: 'body' })).toBe('body')
    expect(clusterOf('zorb-jar', {})).toBe('body')
  })
})
