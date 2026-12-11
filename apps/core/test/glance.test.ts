// The glance views (#388, ADR-0030): the free line, each shape of the example's, the scopes that
// may read them, and the cache that drops on "<id>.updated". Synthetic plugins and data only.
import {
  definePlugin,
  defineManifest,
  failing,
  SDK_API_VERSION,
  type PluginContext,
  type PortalStatus,
} from '@silas/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EXAMPLE_PICTURE } from '../../../plugins/example/server/glance.ts'
import { SCENE } from '../src/auth/scopes.ts'
import { EventBus } from '../src/events/bus.ts'
import { listenedTopics, topicScope } from '../src/http/routes/events.ts'
import { hasScope } from '../src/auth/scopes.ts'
import { GlanceService } from '../src/plugins/glance.ts'
import type { PluginHost } from '../src/plugins/host.ts'
import { examplePlugin, silentLogger, tempHome, testApp, type TestApp } from './helpers.ts'

/** A portal with a widget, a daily line and a state the test sets, but no glance hook. */
let zorbulonState: PortalStatus = { state: 'ready' }
let zorbulonLine: string | null = 'Zorbulon glowed twice.'
const zorbulon = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Zorbulon',
    version: '0.1.0',
    description: 'A synthetic portal for the glance tests.',
    apiVersion: SDK_API_VERSION,
    devOnly: true,
    noNamedEvents: 'Nothing happens here.',
    scene: { glyph: 'jar' },
  }),
  knows: { dailyLine: () => zorbulonLine },
  status: () => zorbulonState,
})

let brokenRuns = 0
/** A portal whose one view's hook throws with a message that must never reach a reader. */
const broken = definePlugin({
  manifest: defineManifest({
    id: 'broken-orb',
    name: 'Broken orb',
    version: '0.1.0',
    description: 'A synthetic portal whose glance hook fails.',
    apiVersion: SDK_API_VERSION,
    devOnly: true,
    noNamedEvents: 'Nothing happens here.',
    scene: { glyph: 'generic', glance: [{ id: 'graph', label: 'Graph', shape: 'graph' }] },
  }),
  status: () => ({ state: 'ready' }),
  glance: () => {
    brokenRuns++
    throw new Error('Zorbulon secret path C:/nowhere')
  },
})

let t: TestApp
let cleanup: () => Promise<void>
const token = async (scopes: string[]) => (await t.tokens.create('glance-test', scopes)).token
const get = async (path: string, tok: string) => await t.call('GET', path, { token: tok })

beforeEach(async () => {
  const home = await tempHome()
  cleanup = home.cleanup
  zorbulonState = { state: 'ready' }
  zorbulonLine = 'Zorbulon glowed twice.'
  t = await testApp({
    plugins: [examplePlugin, zorbulon, broken],
    widgets: new Set(['example', 'zorbulon']),
    blobsDir: `${home.home}/blobs`,
  })
})

afterEach(async () => {
  await cleanup()
})

describe('the free line view', () => {
  it("equals the portal's status and daily line, with its glyph", async () => {
    const tok = await token(['plugin:zorbulon'])
    expect(await (await get('/v1/portals/zorbulon/glance', tok)).json()).toEqual({
      portal: 'zorbulon',
      glyph: 'jar',
      glance: [{ id: 'line', label: 'At a glance', shape: 'line' }],
    })
    const line = (await (await get('/v1/portals/zorbulon/glance/line', tok)).json()) as Record<
      string,
      unknown
    >
    expect(line).toMatchObject({
      shape: 'line',
      portal: 'zorbulon',
      view: 'line',
      state: 'ready',
      class: null,
      payload: { value: 'Zorbulon glowed twice.', state: '', tone: 'neutral' },
    })
    expect(typeof line.updatedAt).toBe('string')
  })

  it('says the state words when the portal needs setup or fails, and "No data yet" without a line', async () => {
    const tok = await token(['plugin:zorbulon'])
    const payload = async () => {
      t.bus.publish('zorbulon.updated', {}, { retain: false })
      t.assistant.portals.forget()
      return (
        (await (await get('/v1/portals/zorbulon/glance/line', tok)).json()) as {
          payload: unknown
        }
      ).payload
    }
    zorbulonState = { state: 'needs-setup', step: 'Feed the Zorbulon.' }
    expect(await payload()).toEqual({ value: '--', state: 'Set up in the hub', tone: 'warn' })
    zorbulonState = failing('The Zorbulon sleeps.')
    expect(await payload()).toEqual({ value: '--', state: 'Not responding', tone: 'bad' })
    zorbulonState = { state: 'ready' }
    zorbulonLine = null
    expect(await payload()).toEqual({ value: '--', state: 'No data yet', tone: 'neutral' })
  })
})

describe("the example's four shapes", () => {
  it('answers each payload in its shape', async () => {
    const tok = await token(['plugin:example'])
    const view = async (id: string) =>
      (await (await get(`/v1/portals/example/glance/${id}`, tok)).json()) as {
        shape: string
        payload: Record<string, unknown>
      }
    expect(await view('today')).toMatchObject({
      shape: 'line',
      payload: { value: '0', state: 'notes today', tone: 'neutral' },
    })
    expect(await view('picture')).toMatchObject({
      shape: 'still',
      payload: { blob: null, caption: 'A Zorbulon, invented', state: 'Still' },
    })
    const week = await view('week')
    expect(week.shape).toBe('graph')
    expect(week.payload.points).toHaveLength(7)
    expect(week.payload).toMatchObject({ value: '0 notes', change: 'this week' })
    expect(await view('next')).toMatchObject({
      shape: 'due',
      payload: { title: 'Polish the Zorbulon', at: null, state: 'Due' },
    })
  })

  it("serves a still's image only once its payload names it, and refuses an unknown view", async () => {
    const tok = await token(['plugin:example'])
    expect((await get('/v1/portals/example/glance/picture/still', tok)).status).toBe(404)
    const ctx = t.host.context('example', new AbortController().signal)
    await ctx.blobs.put(EXAMPLE_PICTURE)
    // Cached without a blob until the portal says its data changed.
    t.bus.publish('example.updated', {}, { retain: false })
    const res = await get('/v1/portals/example/glance/picture/still', tok)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(EXAMPLE_PICTURE)
    // Only a still view has an image; a graph or an unknown view has none.
    expect((await get('/v1/portals/example/glance/week/still', tok)).status).toBe(404)
    expect((await get('/v1/portals/example/glance/zorbulon', tok)).status).toBe(404)
  })

  it('answers a card with its state and no payload, never asking the hook (ADR-0032)', async () => {
    const tok = await token(['plugin:example'])
    expect(await (await get('/v1/portals/example/glance/tally', tok)).json()).toMatchObject({
      shape: 'card',
      portal: 'example',
      view: 'tally',
      state: 'ready',
      payload: null,
    })
    expect((await get('/v1/portals/example/glance/tally/still', tok)).status).toBe(404)
  })

  it('answers a throwing hook as "Not responding", without its message', async () => {
    const tok = await token(['plugin:broken-orb'])
    const res = await get('/v1/portals/broken-orb/glance/graph', tok)
    const text = await res.text()
    expect(res.status).toBe(200)
    expect(JSON.parse(text)).toMatchObject({
      shape: 'line',
      state: 'ready',
      payload: { value: '--', state: 'Not responding', tone: 'bad' },
    })
    expect(text).not.toContain('Zorbulon secret')
    // Asked again only after GLANCE_RETRY_MS, not on every read.
    const runs = brokenRuns
    await get('/v1/portals/broken-orb/glance/graph', tok)
    expect(brokenRuns).toBe(runs)
  })
})

describe('who may read a glance', () => {
  it("refuses another plugin's token, and lets the scene and admin read every portal", async () => {
    const other = await token(['plugin:zorbulon'])
    for (const path of [
      '/v1/portals/example/glance',
      '/v1/portals/example/glance/today',
      '/v1/portals/example/glance/picture/still',
    ]) {
      const res = await get(path, other)
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: 'forbidden', scope: 'plugin:example' })
    }
    const scene = await token([SCENE])
    expect((await get('/v1/portals/example/glance/today', scene)).status).toBe(200)
    expect((await get('/v1/portals/zorbulon/glance/line', scene)).status).toBe(200)
    expect((await get('/v1/portals/example/glance/today', t.admin)).status).toBe(200)
  })

  it('gives the scene nothing else: no status, no action, every plugin entry with its scene', async () => {
    const scene = await token([SCENE])
    expect((await get('/v1/portals/status', scene)).status).toBe(403)
    const call = await t.call('POST', '/v1/actions/example.listNotes', {
      token: scene,
      body: {},
    })
    expect(call.status).toBe(403)
    const { plugins } = (await (await get('/v1/plugins', scene)).json()) as {
      plugins: { id: string; scene: { glyph: string } }[]
    }
    expect(plugins.map((p) => [p.id, p.scene.glyph])).toEqual([
      ['example', 'generic'],
      ['zorbulon', 'jar'],
      ['broken-orb', 'generic'],
    ])
    // A view's own empty line goes to the tile with it (#838).
    const example = (plugins as { id: string; scene: { glance?: object[] } }[])[0]
    expect(example?.scene.glance).toContainEqual(
      expect.objectContaining({ id: 'week', empty: 'Add a note to start the week' }),
    )
  })

  it('lets the scene hear core.glanceChanged, never a portal\'s "<id>.updated"', () => {
    const topics = listenedTopics([SCENE], t.host.registry)
    expect([...topics].sort()).toEqual(['core.glanceChanged', 'core.sceneChanged'])
    expect(hasScope([SCENE], topicScope('example.updated'))).toBe(false)
    expect(listenedTopics(['plugin:example'], t.host.registry).has('core.glanceChanged')).toBe(
      false,
    )
  })
})

describe('the cache', () => {
  it('keeps a payload until "<id>.updated" drops it, and retains core.glanceChanged', async () => {
    const tok = await token(['plugin:example'])
    const today = async () =>
      (
        (await (await get('/v1/portals/example/glance/today', tok)).json()) as {
          payload: { value: string }
        }
      ).payload.value
    expect(await today()).toBe('0')
    const added = await t.call('POST', '/v1/actions/example.addNote', {
      token: t.admin,
      body: { text: 'A Zorbulon note' },
    })
    expect(added.status).toBe(200)
    expect(await today()).toBe('0')
    t.bus.publish('example.updated', {}, { retain: false })
    expect(await today()).toBe('1')
    const retained = t.bus.retainedFor(['core.glanceChanged'])
    // One retained event for the topic: the last view's, with ids and a time only.
    expect(retained.map((e) => Object.keys(e.payload as object).sort())).toEqual([
      ['at', 'portal', 'view'],
    ])
    expect(retained[0]?.payload).toMatchObject({ portal: 'example', view: 'tally' })
  })

  it('answers a read made after "<id>.updated" from the new data, never a build begun before it', async () => {
    let value = 'before'
    let runs = 0
    let open: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    const orb = definePlugin({
      manifest: defineManifest({
        id: 'gated-orb',
        name: 'Gated orb',
        version: '0.1.0',
        description: 'A synthetic portal whose glance hook waits.',
        apiVersion: SDK_API_VERSION,
        devOnly: true,
        noNamedEvents: 'Nothing happens here.',
        scene: { glyph: 'generic', glance: [{ id: 'now', label: 'Now', shape: 'line' }] },
      }),
      glance: async () => {
        runs++
        const seen = value
        await gate
        return { value: seen, state: '', tone: 'neutral' }
      },
    })
    const bus = new EventBus(silentLogger())
    const glance = new GlanceService({
      host: {
        context: () => ({}) as PluginContext,
        registry: { plugins: [orb] },
      } as unknown as Pick<PluginHost, 'context' | 'registry'>,
      statuses: { all: () => Promise.resolve(new Map()) },
      widgets: new Set(['gated-orb']),
      bus,
      log: silentLogger(),
    })
    const valueOf = (a: Awaited<ReturnType<GlanceService['view']>>) =>
      (a?.payload as { value: string } | undefined)?.value
    const first = glance.view('gated-orb', 'now')
    await vi.waitFor(() => {
      expect(runs).toBe(1)
    })
    // The portal writes while that build runs, and says so.
    value = 'after'
    bus.publish('gated-orb.updated', {}, { retain: false })
    const second = glance.view('gated-orb', 'now')
    open()
    expect(valueOf(await first)).toBe('before')
    expect(valueOf(await second)).toBe('after')
    expect(runs).toBe(2)
    // Only the new build is kept.
    expect(valueOf(await glance.view('gated-orb', 'now'))).toBe('after')
    expect(runs).toBe(2)
  })
})
