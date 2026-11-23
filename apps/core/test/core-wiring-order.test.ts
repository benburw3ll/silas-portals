// The order core starts and stops in (#1154): its log lines, and the steps around them that write
// to the database, the bus or the network, on one timeline. Wiring moved between files must leave
// both starts and both stops below exactly as they are. Invented portals and values only.
import {
  defineAction,
  defineEvent,
  defineListener,
  defineManifest,
  definePlugin,
  implement,
  SDK_API_VERSION,
} from '@silas/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { AssistantStore } from '../src/assistant/store.ts'
import { TokenRegistry } from '../src/auth/tokens.ts'
import { AutomationEngine } from '../src/automations/engine.ts'
import { startCore } from '../src/core.ts'
import { Delivery } from '../src/events/delivery.ts'
import { Scheduler } from '../src/jobs/scheduler.ts'
import { LogRotation } from '../src/log.ts'
import { MasterStore } from '../src/masters/masters.ts'
import { NudgeEngine } from '../src/nudges/engine.ts'
import { switchPlugins } from '../src/ops/plugins.ts'
import { PluginHost } from '../src/plugins/host.ts'
import { PortalSwitches } from '../src/plugins/switches.ts'
import { ProfileStore } from '../src/profile/store.ts'
import { ProposalService } from '../src/proposals/service.ts'
import { SecretStore } from '../src/secrets/store.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { TelegramService } from '../src/telegram/service.ts'
import { examplePlugin, randomToken, tempHome, testConfig } from './helpers.ts'

/** A portal that ships off: the one below listens to its event and uses its action. */
const zorbulon = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Zorbulon',
    version: '0.1.0',
    description: 'A test portal that stays off.',
    apiVersion: SDK_API_VERSION,
    offByDefault: true,
  }),
  events: [
    defineEvent({
      topic: 'zorbulon.flipped',
      description: 'A test value flipped.',
      payload: z.object({ n: z.number() }),
    }),
  ],
  actions: [
    implement(
      defineAction({
        name: 'zorbulon.flip',
        description: 'Flips a test value.',
        input: z.object({}),
        output: z.object({ flipped: z.boolean() }),
      }),
      () => Promise.resolve({ flipped: true }),
    ),
  ],
})

/** A portal with a listener and a service, under an id core lets listen. */
const echo = definePlugin({
  manifest: defineManifest({
    id: 'echo',
    name: 'Example Portal',
    version: '0.1.0',
    description: 'A test portal with a listener and a service.',
    apiVersion: SDK_API_VERSION,
    listens: ['zorbulon.flipped'],
    uses: ['zorbulon.flip'],
  }),
  status: () => ({ state: 'ready' }),
  listeners: [
    defineListener({
      topic: 'zorbulon.flipped',
      description: 'Does nothing with it.',
      run: () => undefined,
    }),
  ],
  service: { start: () => ({ stop: () => undefined }) },
})

const plugins = [examplePlugin, echo, zorbulon]

/** Repeated once for each job or listener: one entry on the timeline however many there are. */
const REPEATED = new Set(['step: scheduler.add', 'step: delivery.subscribe'])

/** A brand-new home: the example portal is off (dev-only), and the service waits for its switch. */
const FIRST_START = [
  'log: dev-only settings allowed on the real data home by SILAS_DEV=1',
  'step: switches.list',
  'log: database migrated',
  'step: ProfileStore.open',
  'log: owner profile',
  'step: logs.run',
  'step: AssistantStore.open',
  'step: MasterStore.open',
  'step: SecretStore.open',
  'log: secrets unlocked',
  'step: TokenRegistry.open',
  'log: AI ready',
  'step: proposals.sweep',
  'step: scheduler.add',
  'log: plugins loaded',
  'step: delivery.subscribe',
  'step: nudges.start',
  'step: automations.start',
  'log: listens to an off portal',
  'log: uses an off portal',
  'log: SILAS_SYNTHETIC_PORTALS needs the example portal on (SILAS_DEV_PLUGINS=1): none listed',
  'log: build',
  'step: scheduler.start',
  'step: telegram.start',
  'log: core listening',
  'step: plugins.startServices',
  "log: portal service waits for the home's own switch",
]

/** The same home with the example portal switched on: its tables are new, so core backs up first. */
const SECOND_START = [
  'log: dev-only settings allowed on the real data home by SILAS_DEV=1',
  'step: switches.list',
  'log: backed up the database before migrating',
  'log: database migrated',
  'step: ProfileStore.open',
  'log: owner profile',
  'step: logs.run',
  'step: AssistantStore.open',
  'step: MasterStore.open',
  'step: SecretStore.open',
  'log: secrets unlocked',
  'step: TokenRegistry.open',
  'log: AI ready',
  'step: proposals.sweep',
  'step: scheduler.add',
  'log: plugins loaded',
  'step: delivery.subscribe',
  'step: nudges.start',
  'step: automations.start',
  'log: listens to an off portal',
  'log: uses an off portal',
  'log: synthetic stand-in portals listed',
  'log: build',
  'step: scheduler.start',
  'step: telegram.start',
  'log: core listening',
  'step: plugins.startServices',
  'log: portal service started',
]

const STOP = [
  'log: core stopping',
  'step: automations.stop',
  'step: nudges.stop',
  'step: delivery.stop',
  'step: plugins.stopServices',
  'step: telegram.stop',
  'step: scheduler.stop',
  'step: plugins.stop',
  'step: db.close',
]

/** Lines a job or a late answer may add are no part of the order: only these are compared. */
const KNOWN = new Set([...FIRST_START, ...SECOND_START, ...STOP])

let home: string
let cleanup: () => Promise<void>
let timeline: string[]
beforeEach(async () => {
  ;({ home, cleanup } = await tempHome())
  timeline = []
})
afterEach(async () => {
  vi.restoreAllMocks()
  await cleanup()
})

/** Puts `name` on the timeline each time `target[method]` is called, then calls it. */
function step<T extends object>(target: T, method: keyof T & string, name: string): void {
  const real = target[method] as (...args: unknown[]) => unknown
  vi.spyOn(target, method as never).mockImplementation(function (
    this: unknown,
    ...args: unknown[]
  ) {
    timeline.push(`step: ${name}`)
    return real.apply(this, args)
  } as never)
}

/** What the timeline gained since `from`: the known entries, a run of a repeated one as one. */
function since(from: number): string[] {
  return timeline
    .slice(from)
    .filter((entry) => KNOWN.has(entry))
    .filter((entry, i, all) => !(REPEATED.has(entry) && all[i - 1] === entry))
}

describe("core's start and stop order", () => {
  it('starts and stops a synthetic home in the same order as before the wiring moved', async () => {
    // Core's own log lines, as they are written: stdout gets each one at once, in order.
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      for (const line of typeof chunk === 'string' ? chunk.split('\n') : []) {
        if (!line.startsWith('{')) continue
        timeline.push(`log: ${String((JSON.parse(line) as { msg?: unknown }).msg)}`)
      }
      return true
    })
    step(PortalSwitches.prototype, 'list', 'switches.list')
    step(ProfileStore, 'open', 'ProfileStore.open')
    step(LogRotation.prototype, 'run', 'logs.run')
    step(AssistantStore, 'open', 'AssistantStore.open')
    step(MasterStore, 'open', 'MasterStore.open')
    step(SecretStore, 'open', 'SecretStore.open')
    step(TokenRegistry, 'open', 'TokenRegistry.open')
    step(ProposalService.prototype, 'sweep', 'proposals.sweep')
    step(Scheduler.prototype, 'add', 'scheduler.add')
    step(Delivery.prototype, 'subscribe', 'delivery.subscribe')
    step(NudgeEngine.prototype, 'start', 'nudges.start')
    step(AutomationEngine.prototype, 'start', 'automations.start')
    step(Scheduler.prototype, 'start', 'scheduler.start')
    step(TelegramService.prototype, 'start', 'telegram.start')
    step(PluginHost.prototype, 'startServices', 'plugins.startServices')
    step(AutomationEngine.prototype, 'stop', 'automations.stop')
    step(NudgeEngine.prototype, 'stop', 'nudges.stop')
    step(Delivery.prototype, 'stop', 'delivery.stop')
    step(PluginHost.prototype, 'stopServices', 'plugins.stopServices')
    step(TelegramService.prototype, 'stop', 'telegram.stop')
    step(Scheduler.prototype, 'stop', 'scheduler.stop')
    step(PluginHost.prototype, 'stop', 'plugins.stop')

    const config = testConfig(home, {
      logLevel: 'info',
      bootstrapToken: randomToken(),
      devOverrides: ['SILAS_KEY_PROVIDER'],
      syntheticPortals: 1,
    })
    const run = async () => {
      const core = await startCore(config, {
        stdout: true,
        plugins,
        telegramClient: new FakeTelegramClient(),
        backSettleMs: 20,
      })
      await Promise.all([core.back, core.menu, core.servicesStarted])
      step(core.db, 'close', 'db.close')
      return core
    }

    const first = await run()
    expect(since(0)).toEqual(FIRST_START)
    let from = timeline.length
    await first.stop('first start')
    expect(since(from)).toEqual(STOP)

    // The home's own switch: the example portal's migrations wait for it, and so does the service.
    await switchPlugins(config, ['example', 'echo'], true, plugins)
    from = timeline.length
    const second = await run()
    expect(since(from)).toEqual(SECOND_START)
    from = timeline.length
    await second.stop('test done')
    expect(since(from)).toEqual(STOP)
  })
})
