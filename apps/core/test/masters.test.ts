// Portal masters (ADR-0025): the checks, `may` at run time, the cached prefix and the limits.
// Synthetic portals and a fake AI only.
import type Anthropic from '@anthropic-ai/sdk'
import {
  defineAction,
  defineManifest,
  defineMaster,
  definePlugin,
  implement,
  masterProblems,
  type PortalMaster,
} from '@silas/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { masterPresenceProblems } from '../../../scripts/lib/check-plugins.ts'
import type { FakeReply } from '../src/ai/fake-client.ts'
import { pino } from 'pino'
import { HELD_KIND, heldHandler } from '../src/confirm/held.ts'
import type { Logger } from '../src/log.ts'
import { startCore } from '../src/core.ts'
import { CORE_ACTION_CONTRACTS } from '../src/masters/core-actions.ts'
import { MASTERS_CHARS, MasterStore, todayPart } from '../src/masters/masters.ts'
import { setMaster, showMaster } from '../src/ops/masters.ts'
import { tempHome, testApp, testConfig } from './helpers.ts'

let ran: string[] = []

const portal = (id: string, master: PortalMaster | undefined, line: string | null = null) =>
  definePlugin({
    manifest: defineManifest({
      id,
      name: id.charAt(0).toUpperCase() + id.slice(1),
      version: '0.1.0',
      description: `The ${id} portal for the tests.`,
      apiVersion: 1,
      ...(master === undefined ? {} : { master }),
    }),
    actions: [
      implement(
        defineAction({
          name: `${id}.status`,
          description: `The state of the ${id} portal.`,
          input: z.object({}),
          output: z.object({ ok: z.boolean() }),
        }),
        () => ({ ok: true }),
      ),
      implement(
        defineAction({
          name: `${id}.set`,
          description: `Changes the ${id} portal.`,
          input: z.object({}),
          output: z.object({ ok: z.boolean() }),
          mutates: true,
        }),
        () => {
          ran.push(`${id}.set`)
          return { ok: true }
        },
      ),
    ],
    knows: { dailyLine: () => line },
  })

const WANTS = z.object({
  steps: z.int().min(1).nullable().default(null).describe('Steps a day'),
})

let ids = 0
const call = (name: string): FakeReply => ({
  content: [
    { type: 'tool_use', id: `t${String(++ids)}`, name, input: {}, caller: { type: 'direct' } },
  ],
})

async function setup(plugins: ReturnType<typeof portal>[], script: FakeReply[] = []) {
  const app = await testApp({ plugins, respond: () => script.shift() ?? { text: 'Done.' } })
  const turns = () => app.fakeAi.requests.filter((p) => p.output_config?.format === undefined)
  const toolsOf = (p: Anthropic.MessageCreateParamsNonStreaming | undefined) =>
    (p?.tools ?? []).map((t) => (t as Anthropic.Tool).name)
  return { app, turns, toolsOf }
}

afterEach(() => {
  ran = []
  vi.useRealTimers()
})

describe('portal master checks', () => {
  it('check-plugins refuses a portal with no master or no daily line; devOnly is exempt', () => {
    expect(masterPresenceProblems({ manifest: { id: 'x' }, knows: null })).toHaveLength(2)
    expect(masterPresenceProblems({ manifest: { id: 'x', devOnly: true }, knows: null })).toEqual(
      [],
    )
    const ok = portal('lights', defineMaster({}))
    expect(masterPresenceProblems(ok)).toEqual([])
  })

  it('refuses a write shipped as auto, a foreign action, and wants with a goal or no describe', () => {
    const problems = masterProblems(
      'lights',
      {
        may: { 'lights.set': 'auto', 'other.set': 'ask' },
        wants: z.object({ n: z.number().default(3), m: z.boolean().default(false) }),
        nudges: [{ name: 'evening', title: 'Evening', checkIn: { label: 'Go', command: 'nope' } }],
      },
      { actions: [{ name: 'lights.set', mutates: true }], commands: [] },
    )
    expect(problems.join('\n')).toMatch(/ships the write "lights.set" as auto/)
    expect(problems.join('\n')).toMatch(/"other.set", not one of its actions/)
    expect(problems.join('\n')).toMatch(/want "n" must default to no goal/)
    expect(problems.join('\n')).toMatch(/want "m" needs a .describe/)
    expect(problems.join('\n')).toMatch(/nudge "evening" must start with "lights."/)
  })
})

describe('may at run time', () => {
  it('never offers or runs a never action, and a stored tool switch-off reads as never', async () => {
    const lights = portal('lights', defineMaster({ may: { 'lights.set': 'never' } }))
    const meals = portal('meals', defineMaster({}))
    const { app, turns, toolsOf } = await setup(
      [lights, meals],
      [call('lights_set'), { text: 'Could not.' }],
    )
    await app.assistant.store.update({ tools: { 'meals.set': false } })
    await app.assistant.ask('hub', 'c', 'lights and meals', AbortSignal.timeout(10_000))
    const tools = toolsOf(turns()[0])
    expect(tools).toContain('lights_status')
    expect(tools).not.toContain('lights_set')
    expect(tools).not.toContain('meals_set')
    // Asked for anyway, core refuses it.
    expect(ran).toEqual([])
    expect(JSON.stringify(turns()[1]?.messages)).toMatch(/doesn't let you use this tool/)
    expect(await app.assistant.may('meals.set')).toBe('never')
    // The owner's `may` in the masters card replaces the stored switch-off.
    const r = await app.call('PATCH', '/v1/masters/meals', {
      token: app.admin,
      body: { may: { 'meals.set': 'ask' } },
    })
    expect(r.status).toBe(200)
    expect(app.assistant.store.get().tools).toEqual({})
    expect(await app.assistant.may('meals.set')).toBe('ask')
  })

  it('runs an ask write in the owner’s message, holds it in a turn Silas starts', async () => {
    const lights = portal('lights', defineMaster({}))
    const script = [call('lights_set'), { text: 'Done.' }, call('lights_set'), { text: 'Held.' }]
    const { app } = await setup([lights], script)
    await app.assistant.ask('hub', 'c', 'lights on', AbortSignal.timeout(10_000))
    expect(ran).toEqual(['lights.set'])
    const started = await app.assistant.ask('hub', 'c', 'lights on', AbortSignal.timeout(10_000), {
      started: true,
    })
    expect(ran).toEqual(['lights.set'])
    expect(started.held?.map((h) => h.action)).toEqual(['lights.set'])
    // Only the owner makes it auto; then it runs.
    const r = await app.call('PATCH', '/v1/masters/lights', {
      token: app.admin,
      body: { may: { 'lights.set': 'auto' } },
    })
    expect(r.status).toBe(200)
    expect(await app.assistant.may('lights.set')).toBe('auto')
  })
})

describe('the owner’s side', () => {
  it('refuses a held call set to never when Run is pressed', async () => {
    const call = vi.fn()
    const run = heldHandler({
      host: { call },
      may: () => Promise.resolve('never'),
      log: pino({ level: 'silent' }),
    })
    const payload = { calls: [{ action: 'lights.set', label: 'Lights', input: {} }] }
    const text = await run(payload, 'run', { signal: AbortSignal.timeout(1_000) } as never)
    expect(text).toMatch(/not run, the owner set it to Never/)
    expect(call).not.toHaveBeenCalled()
    expect(HELD_KIND).toBe('held')
  })

  it("shows core's own actions by their contracts' labels, and a read as a read (#1492)", () => {
    const lights = definePlugin({
      manifest: defineManifest({
        id: 'hue',
        name: 'Glowbulbs',
        version: '0.1.0',
        description: 'An invented lights portal on the core-action pairs.',
        apiVersion: 1,
        uses: ['automations.ownFor', 'automations.saveOwn'],
        master: defineMaster({}),
      }),
      knows: { dailyLine: () => null },
    })
    const rows = new MasterStore(null).view(lights, new Set(), CORE_ACTION_CONTRACTS).may
    // Their `may` is still core's own default.
    expect(rows).toEqual([
      { action: 'automations.ownFor', label: 'List the light rules', mutates: false, may: 'auto' },
      { action: 'automations.saveOwn', label: 'Save a light rule', mutates: true, may: 'auto' },
    ])
  })

  it('lets only admins read or change the masters', async () => {
    const { app } = await setup([portal('lights', defineMaster({}))])
    const widget = (await app.tokens.create('widget:lights', ['plugin:lights'])).token
    expect((await app.call('GET', '/v1/masters', { token: widget })).status).toBe(403)
    const body = { may: { 'lights.set': 'auto' } }
    expect((await app.call('PATCH', '/v1/masters/lights', { token: widget, body })).status).toBe(
      403,
    )
    expect(await app.assistant.may('lights.set')).toBe('ask')
  })

  it('lets a portal’s own window set that portal’s wants, and nothing else (ADR-0053)', async () => {
    const master = defineMaster({
      wants: z.object({
        goal: z.int().min(1).max(9).nullable().default(null).describe('Zorbulons a day'),
      }),
    })
    const { app } = await setup([portal('lights', master), portal('locks', master)])
    const widget = (await app.tokens.create('widget:lights', ['plugin:lights'])).token
    const want = { wants: { goal: 5 } }
    const saved = await app.call('PATCH', '/v1/masters/lights', { token: widget, body: want })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toEqual({ wants: [expect.objectContaining({ value: 5 })] })
    // Another portal's wants, or this one's `may` alongside: refused, nothing written.
    for (const [path, body] of [
      ['/v1/masters/locks', want],
      ['/v1/masters/lights', { ...want, may: { 'lights.status': 'auto' } }],
    ] as const) {
      expect((await app.call('PATCH', path, { token: widget, body })).status).toBe(403)
    }
    expect(app.masters.values('locks').wants).toEqual({})
  })

  it('leaves out a late or failing hook, logging its plugin id only', async () => {
    const warn = vi.fn()
    const log = { warn } as unknown as Logger
    const failing = definePlugin({
      manifest: defineManifest({
        id: 'failing',
        name: 'Failing',
        version: '0.1.0',
        description: 'Fails.',
        apiVersion: 1,
        master: defineMaster({}),
      }),
      knows: {
        dailyLine: () => {
          throw new Error('private detail')
        },
      },
    })
    const late = definePlugin({
      manifest: { ...failing.manifest, id: 'late', name: 'Late' },
      knows: { dailyLine: () => new Promise<string>(() => undefined) },
    })
    const fine = portal('fine', defineMaster({}), 'All good.')
    const text = await todayPart(
      { host: { context: () => ({}) as never }, log, masters: new MasterStore(null) },
      [failing, late, fine],
      '2030-03-04',
    )
    expect(text).toBe('[Today in these portals:]\n- Fine: All good.')
    const logged: unknown[] = warn.mock.calls.map((args: unknown[]) => args[0])
    expect(logged).toHaveLength(2)
    expect(logged[0]).toEqual({ plugin: 'failing', err: 'Error' })
    expect(logged[1]).toMatchObject({ plugin: 'late' })
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private detail/)
  })
})

describe('masters in the prompt', () => {
  it('keeps tools and system prompt byte-identical; the daily line goes in the user turn', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2030-03-04T10:00:00Z'))
    const lights = portal('lights', defineMaster({ wants: WANTS }), 'Two rooms on.')
    const { app, turns } = await setup([lights])
    await app.call('PATCH', '/v1/masters/lights', {
      token: app.admin,
      body: { wants: { steps: 9 } },
    })
    await app.assistant.ask('hub', 'a', 'lights?', AbortSignal.timeout(10_000))
    vi.setSystemTime(new Date('2030-03-04T15:00:00Z'))
    await app.assistant.ask('hub', 'b', 'the lights again', AbortSignal.timeout(10_000))
    const sent = turns()
    expect(sent).toHaveLength(2)
    const prefix = (p: Anthropic.MessageCreateParamsNonStreaming) =>
      JSON.stringify({ tools: p.tools, system: p.system })
    const [first, second] = sent.map(prefix)
    expect(first).toBe(second)
    expect(first).toMatch(/Steps a day: 9/)
    expect(first).toMatch(/lights_set/)
    expect(first).not.toMatch(/Two rooms on|2030/)
    expect(JSON.stringify(sent[0]?.messages)).toMatch(/Lights: Two rooms on\./)
  })

  it('keeps all masters within the per-turn limit when every portal is loaded', async () => {
    const big = (id: string) =>
      portal(
        id,
        defineMaster({ knows: { catalog: Array.from({ length: 20 }, () => 'x'.repeat(110)) } }),
      )
    const plugins = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => `portal-${id}`).map(big)
    const { app } = await setup(plugins)
    const system = app.assistant.prompt().system
    const masters = system.slice(system.indexOf("What each portal's master holds"))
    expect(masters.length).toBeLessThan(MASTERS_CHARS + 200)
    expect(masters).toMatch(/Portal-f/)
  })
})

describe('an action a portal no longer ships (#588)', () => {
  let cleanup: (() => Promise<void>) | undefined
  afterEach(async () => {
    await cleanup?.()
    cleanup = undefined
  })

  it('boots healthy with a saved may level for it, which is ignored and blocks no change', async () => {
    const hint = defineAction({
      name: 'zorblight.hint',
      description: 'A write the portal shipped once and removed later.',
      input: z.object({}),
      output: z.object({ ok: z.boolean() }),
      mutates: true,
    })
    const now = portal('zorblight', defineMaster({}))
    const before = definePlugin({
      manifest: now.manifest,
      actions: [...now.actions, implement(hint, () => ({ ok: true }))],
      knows: { dailyLine: () => null },
    })
    const home = await tempHome()
    cleanup = home.cleanup
    const config = testConfig(home.home)
    await (await startCore(config, { stdout: false, plugins: [before] })).stop('test')
    const saved = await setMaster(config, 'zorblight', ['may.zorblight.hint=auto'], [before])
    expect(saved.may.find((m) => m.action === 'zorblight.hint')?.may).toBe('auto')

    const core = await startCore(config, { stdout: false, plugins: [now] })
    try {
      const health = await fetch(`http://127.0.0.1:${String(core.port)}/v1/health`)
      expect(health.status).toBe(200)
      expect(await health.json()).toMatchObject({ ok: true })
    } finally {
      await core.stop('test')
    }
    const view = await showMaster(config, 'zorblight', [now])
    expect(view.may.map((m) => m.action)).not.toContain('zorblight.hint')
    const changed = await setMaster(config, 'zorblight', ['may.zorblight.set=never'], [now])
    expect(changed.may.find((m) => m.action === 'zorblight.set')?.may).toBe('never')
  })
})

describe("a portal's own wants (#683)", () => {
  let cleanup: (() => Promise<void>) | undefined
  afterEach(async () => {
    await cleanup?.()
    cleanup = undefined
  })

  it('answers the owner’s values over "no goal", afresh, and never another portal’s', async () => {
    const steps = portal('zorbstep', defineMaster({ wants: WANTS }))
    const naps = portal(
      'zorbnap',
      defineMaster({
        wants: z.object({
          naps: z.int().min(0).nullable().default(null).describe('Naps a day'),
        }),
      }),
    )
    const bare = portal('zorbbare', defineMaster({}))
    const plugins = [steps, naps, bare]
    const home = await tempHome()
    cleanup = home.cleanup
    const config = testConfig(home.home)
    await (await startCore(config, { stdout: false, plugins })).stop('test')
    await setMaster(config, 'zorbnap', ['want.naps=2'], plugins)

    const core = await startCore(config, { stdout: false, plugins })
    try {
      const signal = new AbortController().signal
      const wants = (id: string) => core.plugins.context(id, signal).wants()
      expect(await wants('zorbstep')).toEqual({ steps: null })
      expect(await wants('zorbnap')).toEqual({ naps: 2 })
      expect(await wants('zorbbare')).toEqual({})

      // Changed while core runs, as the owner's command does: the next call has it.
      await setMaster(config, 'zorbstep', ['want.steps=9000'], plugins)
      expect(await wants('zorbstep')).toEqual({ steps: 9000 })
      expect(await wants('zorbnap')).toEqual({ naps: 2 })
    } finally {
      await core.stop('test')
    }
  })
})
