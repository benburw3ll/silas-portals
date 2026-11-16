// A portal's service (ADR-0034): core starts it once the portal loaded, only when the home's own
// switch turned the portal on, with a job's cause and no AI; a start that throws leaves the portal
// failing and core running; core's stop awaits the service's stop, two seconds at most, before
// the database closes. Invented ids and values only.
import {
  ActionError,
  defineAction,
  defineManifest,
  definePlugin,
  defineMaster,
  SDK_API_VERSION,
  type PluginContext,
  type PluginDef,
  type PortalService,
} from '@silas/sdk'
import pino from 'pino'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { startCore, type RunningCore } from '../src/core.ts'
import { EventBus } from '../src/events/bus.ts'
import { PluginHost, SERVICE_BROKEN_CAUSE } from '../src/plugins/host.ts'
import { PluginRegistry } from '../src/plugins/registry.ts'
import { checkStatus, PortalStatuses } from '../src/plugins/status.ts'
import { switchPlugins } from '../src/ops/plugins.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { fakeAi, randomToken, silentLogger, tempHome, testConfig, testProfile } from './helpers.ts'

const flip = defineAction({
  name: 'zorbulon.flip',
  description: 'Flips a test value for the service tests, a write that waits for the owner.',
  input: z.object({}),
  output: z.object({ flipped: z.boolean() }),
  mutates: true,
})

const peek = defineAction({
  name: 'zorbulon.peek',
  description: 'Asks for AI for the service tests, and says whether core refused it.',
  input: z.object({}),
  output: z.object({ refused: z.boolean() }),
})

/** Another portal with a write that ships `may: ask`, and a read that asks for AI. */
const zorbulon = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Zorbulon',
    version: '0.1.0',
    description: 'A test portal with a write.',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({ may: { 'zorbulon.flip': 'ask' } }),
  }),
  actions: [
    { contract: flip, run: () => Promise.resolve({ flipped: true }) },
    {
      contract: peek,
      run: (_input, ctx) =>
        ctx.ai.ask({ prompt: 'Zorbulon?' } as never).then(
          () => ({ refused: false }),
          (err: unknown) => ({ refused: (err as { code?: unknown }).code === 'no_ai' }),
        ),
    },
  ],
})

/** A portal with this service, under an id SERVICE_PORTALS allows unless told otherwise. */
const portal = (service: PortalService, id = 'echo', devOnly = false): PluginDef =>
  definePlugin({
    manifest: defineManifest({
      id,
      name: 'Example Portal',
      version: '0.1.0',
      description: 'A test portal with a service.',
      apiVersion: SDK_API_VERSION,
      devOnly,
      ...(id === 'echo' ? { uses: ['zorbulon.flip', 'zorbulon.peek'] } : {}),
    }),
    status: () => ({ state: 'ready' }),
    service,
  })

/** Lines the logger wrote, parsed. */
function capture() {
  const lines: Record<string, unknown>[] = []
  const log = pino(
    { level: 'debug' },
    { write: (s: string) => lines.push(JSON.parse(s) as Record<string, unknown>) },
  )
  return { log, lines }
}

const hostOf = (plugin: PluginDef, log = silentLogger()) =>
  new PluginHost(new PluginRegistry([plugin, zorbulon]), {
    bus: new EventBus(log),
    log,
    ai: fakeAi().ai,
    profile: () => testProfile(),
  })

describe('PluginHost services', () => {
  it("starts a service with a job's cause: an ask write answers needs_ok, and AI is refused", async () => {
    let seen: PluginContext | undefined
    const host = hostOf(
      portal({
        start: (ctx) => {
          seen = ctx
          return { stop: () => undefined }
        },
      }),
    )
    await host.startServices(new Set(['echo']))
    expect(seen).toBeDefined()
    await expect(seen?.call('zorbulon.flip', {})).rejects.toMatchObject({ code: 'needs_ok' })
    await expect(seen?.ai.ask({ prompt: 'Zorbulon?' } as never)).rejects.toMatchObject({
      code: 'no_ai',
    })
    // Nor one call down: the read it calls gets no AI either.
    expect(await seen?.call('zorbulon.peek', {})).toEqual({ refused: true })
    expect(await host.call('zorbulon.peek', {})).toEqual({ ok: true, output: { refused: false } })
    expect(host.serviceStatus('echo')).toBeNull()
    await host.stopServices()
  })

  it("waits for the home's own switch, and never starts a portal that isn't on SERVICE_PORTALS", async () => {
    let starts = 0
    const service: PortalService = {
      start: () => {
        starts++
        return { stop: () => undefined }
      },
    }
    const waiting = hostOf(portal(service))
    await waiting.startServices(new Set())
    expect(waiting.serviceStatus('echo')).toMatchObject({ state: 'needs-setup' })

    const other = hostOf(portal(service, 'example-portal'))
    await other.startServices(new Set(['example-portal']))
    expect(other.serviceStatus('example-portal')).toEqual({
      state: 'failing',
      cause: SERVICE_BROKEN_CAUSE,
    })
    expect(starts).toBe(0)
  })

  it("logs a start that throws with the plugin's id and the error's name, and reports failing", async () => {
    const { log, lines } = capture()
    const broken = new Error('Zorbulon secret detail')
    broken.name = 'ZorbulonError'
    const host = hostOf(portal({ start: () => Promise.reject(broken) }), log)
    await host.startServices(new Set(['echo']))
    const [plugin] = host.registry.plugins
    if (plugin === undefined) throw new Error('the portal is missing')
    expect(await checkStatus(host, plugin, log)).toEqual({
      status: { state: 'failing', cause: SERVICE_BROKEN_CAUSE },
      late: false,
    })
    const line = lines.find((l) => l.msg === 'portal service did not start')
    expect(line).toMatchObject({ plugin: 'echo', error: 'ZorbulonError' })
    expect(JSON.stringify(lines)).not.toContain('Zorbulon secret detail')

    const told = hostOf(
      portal({
        start: () => {
          throw new ActionError('port_in_use', 'Port 5540 is in use.', 409)
        },
      }),
    )
    await told.startServices(new Set(['echo']))
    expect(told.serviceStatus('echo')).toEqual({ state: 'failing', cause: 'Port 5540 is in use.' })
  })

  it('shows a start that failed at once, not a cached state from before', async () => {
    let fail: (err: Error) => void = () => undefined
    const host = hostOf(
      portal({
        start: () =>
          new Promise((_resolve, reject) => {
            fail = reject
          }),
      }),
    )
    const statuses = new PortalStatuses({ host, log: silentLogger() })
    const started = host.startServices(new Set(['echo']))
    expect((await statuses.all()).get('echo')).toEqual({ state: 'ready' })
    fail(new Error('boom'))
    await started
    expect((await statuses.all()).get('echo')).toEqual({
      state: 'failing',
      cause: SERVICE_BROKEN_CAUSE,
    })
  })

  it('stops within its limit, and still stops a start that returns after the limit', async () => {
    const stopped: string[] = []
    let release: () => void = () => undefined
    const late = new Promise<void>((resolve) => {
      release = resolve
    })
    const host = hostOf(
      portal({
        start: async (_ctx, signal) => {
          await late
          expect(signal.aborted).toBe(true)
          return { stop: () => void stopped.push('late') }
        },
      }),
    )
    const started = host.startServices(new Set(['echo']))
    const t0 = Date.now()
    await host.stopServices(100)
    expect(Date.now() - t0).toBeLessThan(1_000)
    expect(stopped).toEqual([])
    release()
    await started
    await new Promise((r) => setTimeout(r, 10))
    expect(stopped).toEqual(['late'])

    const hanging = hostOf(
      portal({ start: () => ({ stop: () => new Promise<void>(() => undefined) }) }),
    )
    await hanging.startServices(new Set(['echo']))
    const t1 = Date.now()
    await hanging.stopServices(100)
    expect(Date.now() - t1).toBeLessThan(1_000)
  })
})

describe('core and portal services', () => {
  let homes: { home: string; cleanup: () => Promise<void> }[] = []
  let running: RunningCore[] = []
  beforeEach(() => {
    homes = []
    running = []
  })
  afterEach(async () => {
    for (const core of running) await core.stop('test done')
    for (const h of homes) await h.cleanup()
  })

  async function start(services: PluginDef[], on: boolean, devPlugins = false) {
    const h = await tempHome()
    homes.push(h)
    const config = testConfig(h.home, { bootstrapToken: randomToken(), devPlugins })
    const plugins = [...services, zorbulon]
    const run = () =>
      startCore(config, { stdout: false, plugins, telegramClient: new FakeTelegramClient() })
    if (on) {
      // A first start makes the database; then the home's own switch turns the portal on.
      await (await run()).stop('first start')
      await switchPlugins(config, ['echo'], true, plugins)
    }
    const core = await run()
    running.push(core)
    await core.servicesStarted
    return core
  }

  it("awaits the service's stop before the database closes, so its last write lands", async () => {
    const events: string[] = []
    const plugin = portal({
      start: (ctx) => {
        events.push('start')
        return {
          stop: async () => {
            await new Promise((r) => setTimeout(r, 50))
            await ctx.secrets.set('state', 'example-state')
            events.push('saved')
          },
        }
      },
    })
    const core = await start([plugin], true)
    expect(events).toEqual(['start'])
    await core.stop('test')
    running = []
    expect(events).toEqual(['start', 'saved'])
  })

  it('starts nothing for a portal SILAS_DEV_PLUGINS alone turned on, nor for an off one', async () => {
    let starts = 0
    const service: PortalService = {
      start: () => {
        starts++
        return { stop: () => undefined }
      },
    }
    const dev = await start([portal(service, 'echo', true)], false, true)
    expect(dev.plugins.registry.plugins.map((p) => p.manifest.id)).toContain('echo')
    expect(dev.plugins.serviceStatus('echo')).toMatchObject({ state: 'needs-setup' })
    await start([portal(service, 'echo', true)], false)
    expect(starts).toBe(0)
  })

  it('keeps running when a start throws, and the portal reports failing', async () => {
    const core = await start([portal({ start: () => Promise.reject(new Error('boom')) })], true)
    expect(core.plugins.serviceStatus('echo')).toEqual({
      state: 'failing',
      cause: SERVICE_BROKEN_CAUSE,
    })
    expect(await core.plugins.call('zorbulon.flip', {})).toEqual({
      ok: true,
      output: { flipped: true },
    })
  })
})
