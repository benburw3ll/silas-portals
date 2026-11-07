import { afterEach, describe, expect, it } from 'vitest'
import { startCore } from '../src/core.ts'
import { openDatabase } from '../src/db/client.ts'
import { DEFAULT_DOCK, EDGE, type Monitor } from '../src/layout/settings.ts'
import { LayoutStore } from '../src/layout/store.ts'
import { NoMonitorsError, tidy, type TidyInput, type TidyPlace } from '../src/layout/tidy.ts'
import { tidyLayout } from '../src/ops/layout.ts'
import { resolvePaths } from '../src/paths.ts'
import { examplePlugin, tempHome, testApp, testConfig } from './helpers.ts'

const main: Monitor = { key: 'mon-a', primary: true, work: { w: 1000, h: 600 }, scale: 1 }
const side: Monitor = { key: 'mon-b', primary: false, work: { w: 800, h: 500 }, scale: 1.5 }

const input = (over: Partial<TidyInput> = {}): TidyInput => ({
  dock: DEFAULT_DOCK,
  monitors: { setup: 'setup-1', monitors: [main, side] },
  sizes: {},
  clusters: {},
  order: [],
  widgets: [],
  ...over,
})

interface Rect {
  x: number
  y: number
  w: number
  h: number
}
const rects = (places: TidyPlace[], sizes: TidyInput['sizes']): Rect[] =>
  places.map((p) => ({ x: p.x, y: p.y, w: sizes[p.widget]?.w ?? 0, h: sizes[p.widget]?.h ?? 0 }))
const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

describe('tidy', () => {
  it('stacks a mixed set with no overlaps, inside the work area, a second column on overflow', () => {
    const sizes = {
      zorb: { w: 300, h: 200 },
      yolt: { w: 260, h: 150 },
      quib: { w: 320, h: 180 },
      frel: { w: 240, h: 120 },
      gwin: { w: 280, h: 220 },
    }
    for (const edge of ['left', 'right'] as const) {
      const r = tidy(
        input({ dock: { ...DEFAULT_DOCK, edge, gap: 6 }, sizes, widgets: Object.keys(sizes) }),
      )
      expect(r.skipped).toEqual([])
      expect(r.places).toHaveLength(5)
      const all = rects(r.places, sizes)
      for (const a of all) {
        expect(a.x).toBeGreaterThanOrEqual(EDGE)
        expect(a.y).toBeGreaterThanOrEqual(EDGE)
        expect(a.x + a.w).toBeLessThanOrEqual(main.work.w - EDGE)
        expect(a.y + a.h).toBeLessThanOrEqual(main.work.h - EDGE)
        for (const b of all) if (a !== b) expect(overlaps(a, b)).toBe(false)
      }
      // 600 tall: three fit in the first column, the rest start a second one at the top.
      // By name (all body): frel, gwin, quib fill 600; yolt and zorb go inward by quib's 320 + 6.
      expect(r.places.filter((p) => p.y === EDGE).map((p) => p.widget)).toEqual(['frel', 'yolt'])
      const yolt = r.places.find((p) => p.widget === 'yolt')
      expect(yolt?.x).toBe(edge === 'left' ? EDGE + 326 : 1000 - EDGE - 326 - 260)
    }
  })

  it('leaves a widget too big for the work area where it is, and goes on with the column', () => {
    const sizes = { frel: { w: 100, h: 100 }, gwin: { w: 100, h: 1900 }, quib: { w: 100, h: 100 } }
    const r = tidy(input({ sizes, widgets: Object.keys(sizes) }))
    expect(r.skipped).toEqual(['gwin'])
    expect(r.places.map((p) => [p.widget, p.y])).toEqual([
      ['frel', EDGE],
      ['quib', EDGE + 100],
    ])
  })

  it('puts the right edge flush and the left at the margin, each next one under with the gap', () => {
    const sizes = { zorb: { w: 300, h: 100 }, yolt: { w: 200, h: 100 } }
    const right = tidy(
      input({ dock: { ...DEFAULT_DOCK, gap: 4 }, sizes, widgets: ['zorb', 'yolt'] }),
    )
    expect(right.places).toEqual([
      { widget: 'yolt', x: 1000 - EDGE - 200, y: EDGE },
      { widget: 'zorb', x: 1000 - EDGE - 300, y: EDGE + 104 },
    ])
    const left = tidy(input({ dock: { ...DEFAULT_DOCK, edge: 'left' }, sizes, widgets: ['zorb'] }))
    expect(left.places).toEqual([{ widget: 'zorb', x: EDGE, y: EDGE }])
  })

  it('orders by cluster, then the last tidy, then name', () => {
    const size = { w: 100, h: 40 }
    const widgets = ['zorb', 'usage', 'hue', 'yolt', 'quib', 'ring']
    const sizes = Object.fromEntries(widgets.map((w) => [w, size]))
    const r = tidy(input({ sizes, widgets, clusters: { quib: 'mind' }, order: ['zorb', 'ring'] }))
    // home: ring (last order), hue; body: zorb (last order), yolt; mind: quib, usage.
    expect(r.places.map((p) => p.widget)).toEqual(['ring', 'hue', 'zorb', 'yolt', 'quib', 'usage'])
  })

  it('docks on the chosen monitor, falls back to the primary, and skips a widget with no size', () => {
    const sizes = { zorb: { w: 100, h: 100 } }
    const chosen = tidy(
      input({ dock: { ...DEFAULT_DOCK, monitor: 'mon-b' }, sizes, widgets: ['zorb', 'yolt'] }),
    )
    expect(chosen).toMatchObject({ setup: 'setup-1', monitor: 'mon-b', skipped: ['yolt'] })
    expect(chosen.places[0]?.x).toBe(800 - EDGE - 100)
    const gone = tidy(
      input({ dock: { ...DEFAULT_DOCK, monitor: 'mon-gone' }, sizes, widgets: ['zorb'] }),
    )
    expect(gone.monitor).toBe('mon-a')
  })

  it('says clearly when no monitors were reported', () => {
    expect(() => tidy(input({ monitors: null }))).toThrow(NoMonitorsError)
  })
})

describe('LayoutStore settings', () => {
  it('reads defaults, round-trips each setting, and keeps the dock across setups', async () => {
    const t = await testApp()
    const s = t.layout
    expect(await s.dock()).toEqual(DEFAULT_DOCK)
    expect(await s.monitors()).toBeNull()
    expect(await s.sizes()).toEqual({})
    expect(await s.order()).toEqual([])

    await s.setDock({ monitor: 'mon-b', edge: 'left', gap: 12 })
    await s.setMonitors({ setup: 'setup-1', monitors: [main, side] })
    await s.setMonitors({ setup: 'setup-2', monitors: [main] })
    expect(await s.dock()).toEqual({ monitor: 'mon-b', edge: 'left', gap: 12 })
    expect(await s.monitors()).toMatchObject({ setup: 'setup-2', monitors: [main] })

    await Promise.all([s.setSize('zorb', { w: 50, h: 60 }), s.setSize('yolt', { w: 70, h: 80 })])
    expect(await s.sizes()).toEqual({ zorb: { w: 50, h: 60 }, yolt: { w: 70, h: 80 } })

    await s.setCluster('zorb', 'mind')
    expect((await s.list()).map((w) => [w.widget, w.cluster])).toEqual([
      ['yolt', 'body'],
      ['zorb', 'mind'],
    ])
    await s.savePosition('hue', { setup: 'setup-2', monitor: 'mon-a', x: 1, y: 1 })
    expect((await s.list()).find((w) => w.widget === 'hue')?.cluster).toBe('home')

    await expect(s.setDock({ monitor: 'primary', edge: 'top', gap: 0 })).rejects.toThrow()
    await expect(s.setSize('zorb', { w: 5000, h: 60 })).rejects.toThrow()
    expect(await s.sizes()).toEqual({ zorb: { w: 50, h: 60 }, yolt: { w: 70, h: 80 } })
  })

  it('drops a stale entry alone, keeping the other clusters', async () => {
    const t = await testApp()
    await t.layout.setCluster('zorb', 'mind')
    await t.layout.setCluster('yolt', 'home')
    t.db.sqlite
      .prepare("UPDATE settings SET value = json_set(value, '$.quib', 'attic') WHERE key = ?")
      .run('clusters')
    await t.layout.setCluster('frel', 'mind')
    expect(await t.layout.clusters()).toEqual({ zorb: 'mind', yolt: 'home', frel: 'mind' })
  })

  it('tidies a subset into the order without losing the rest of the last order', async () => {
    const t = await testApp()
    await t.layout.setMonitors({ setup: 'setup-1', monitors: [main] })
    for (const w of ['frel', 'yolt', 'zorb']) await t.layout.setSize(w, { w: 100, h: 50 })
    await t.layout.tidy()
    expect(await t.layout.order()).toEqual(['frel', 'yolt', 'zorb'])
    await t.layout.tidy(['zorb'])
    expect(await t.layout.order()).toEqual(['zorb', 'frel', 'yolt'])
  })
})

describe('/v1/layout settings and tidy', () => {
  it('is admin only: a plugin token gets 403 on every new route', async () => {
    const t = await testApp()
    const widget = t.tokens.createEphemeral('window:example', ['plugin:example'])
    const calls: [string, string, unknown][] = [
      ['PUT', '/v1/layout/dock', DEFAULT_DOCK],
      ['PUT', '/v1/layout/monitors', { setup: 's', monitors: [main] }],
      ['PUT', '/v1/layout/example/size', { w: 100, h: 100 }],
      ['PUT', '/v1/layout/example/cluster', { cluster: 'home' }],
      ['POST', '/v1/layout/tidy', {}],
    ]
    for (const [method, path, body] of calls) {
      expect((await t.call(method, path, { token: widget.token, body })).status).toBe(403)
    }
  })

  it('refuses a bad gap, a monitor out of bounds and too many monitors', async () => {
    const t = await testApp()
    const bad: [string, unknown][] = [
      ['/v1/layout/dock', { monitor: 'primary', edge: 'right', gap: 65 }],
      ['/v1/layout/dock', { monitor: 'primary', edge: 'right', gap: 2.5 }],
      ['/v1/layout/monitors', { setup: 's', monitors: [{ ...main, work: { w: 0, h: 600 } }] }],
      ['/v1/layout/monitors', { setup: 's', monitors: Array.from({ length: 17 }, () => main) }],
      ['/v1/layout/zorb/size', { w: 39, h: 100 }],
      ['/v1/layout/zorb/cluster', { cluster: 'kitchen' }],
    ]
    for (const [path, body] of bad) {
      expect((await t.call('PUT', path, { token: t.admin, body })).status).toBe(400)
    }
    expect(await t.layout.dock()).toEqual(DEFAULT_DOCK)
    expect(await t.layout.monitors()).toBeNull()
  })

  it('takes PATCH for the dock and a cluster too (the hub’s client), admin only, moving nothing', async () => {
    const t = await testApp()
    await t.layout.savePosition('zorb', { setup: 'setup-1', monitor: 'mon-a', x: 40, y: 50 })
    const widget = t.tokens.createEphemeral('window:example', ['plugin:example'])
    const refused = await t.call('PATCH', '/v1/layout/dock', {
      token: widget.token,
      body: DEFAULT_DOCK,
    })
    expect(refused.status).toBe(403)
    const patched = await t.call('PATCH', '/v1/layout/dock', {
      token: t.admin,
      body: { monitor: 'mon-a', edge: 'left', gap: 4 },
    })
    expect(await patched.json()).toEqual({ dock: { monitor: 'mon-a', edge: 'left', gap: 4 } })
    const moved = await t.call('PATCH', '/v1/layout/zorb/cluster', {
      token: t.admin,
      body: { cluster: 'home' },
    })
    expect(await moved.json()).toEqual({ cluster: 'home' })
    expect(await t.layout.positions('zorb')).toEqual([
      expect.objectContaining({ setup: 'setup-1', x: 40, y: 50 }),
    ])
  })

  it('answers 409 before a monitor report, then tidies, saves the places and keeps a lock', async () => {
    const t = await testApp()
    const post = () => t.call('POST', '/v1/layout/tidy', { token: t.admin, body: {} })
    expect(await (await post()).json()).toEqual({ error: 'no_monitors' })
    await t.call('PUT', '/v1/layout/monitors', {
      token: t.admin,
      body: { setup: 'setup-1', monitors: [main] },
    })
    for (const w of ['zorb', 'yolt']) {
      await t.call('PUT', `/v1/layout/${w}/size`, { token: t.admin, body: { w: 200, h: 100 } })
    }
    await t.layout.setLocked('zorb', false)
    await t.layout.setLocked('yolt', true)
    const res = await post()
    expect(res.status).toBe(200)
    const body = (await res.json()) as { setup: string; places: TidyPlace[] }
    expect(body).toMatchObject({ setup: 'setup-1', monitor: 'mon-a', skipped: [] })
    const list = await t.layout.list()
    expect(list.map((w) => [w.widget, w.locked])).toEqual([
      ['yolt', true],
      ['zorb', false],
    ])
    for (const w of list) {
      const place = body.places.find((p) => p.widget === w.widget)
      expect(w.positions).toEqual([
        expect.objectContaining({ setup: 'setup-1', monitor: 'mon-a', x: place?.x, y: place?.y }),
      ])
    }
    expect(await t.layout.order()).toEqual(['yolt', 'zorb'])
    const got = (await (await t.call('GET', '/v1/layout', { token: t.admin })).json()) as object
    expect(got).toMatchObject({ dock: DEFAULT_DOCK, monitors: { setup: 'setup-1' } })
  })
})

describe('cli layout tidy', () => {
  let cleanup: (() => Promise<void>) | undefined
  afterEach(async () => {
    await cleanup?.()
    cleanup = undefined
  })

  it('says no monitors on a fresh home, then tidies the reported widgets', async () => {
    const home = await tempHome()
    cleanup = home.cleanup
    const config = testConfig(home.home)
    const core = await startCore(config, { stdout: false, plugins: [examplePlugin] })
    await core.stop('test')
    await expect(tidyLayout(config)).rejects.toThrow(NoMonitorsError)

    const db = openDatabase(resolvePaths(config.home).db)
    try {
      const store = new LayoutStore(db)
      await store.setMonitors({ setup: 'setup-1', monitors: [main] })
      await store.setSize('zorb', { w: 200, h: 100 })
      await store.setSize('yolt', { w: 200, h: 100 })
    } finally {
      db.close()
    }
    const r = await tidyLayout(config)
    expect(r.places.map((p) => p.widget)).toEqual(['yolt', 'zorb'])
    expect(r.places[1]).toEqual({ widget: 'zorb', x: 1000 - EDGE - 200, y: EDGE + 100 })
  })
})
