import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startCore } from '../src/core.ts'
import { EventBus } from '../src/events/bus.ts'
import { LegacyBridge } from '../src/legacy/bridge.ts'
import { PluginHost } from '../src/plugins/host.ts'
import { PluginRegistry } from '../src/plugins/registry.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import {
  fakeAi,
  randomToken,
  silentLogger,
  tempHome,
  testApp,
  testConfig,
  testProfile,
} from './helpers.ts'
import { DEFS, fakeHub, type FakeHub } from './fake-hub.ts'

let root: string
let cleanup: () => Promise<void>
let hub: FakeHub
let scrubber: Scrubber
let bridge: LegacyBridge

beforeEach(async () => {
  ;({ home: root, cleanup } = await tempHome())
  const token = randomToken()
  await mkdir(join(root, 'secrets'))
  await writeFile(
    join(root, 'secrets', 'hub-tokens.json'),
    JSON.stringify({ tray: randomToken(), cli: token }),
  )
  hub = await fakeHub(token)
  scrubber = new Scrubber()
  bridge = new LegacyBridge({ legacyRoot: root, hubUrl: hub.url, log: silentLogger(), scrubber })
})
afterEach(async () => {
  await hub.close()
  await cleanup()
})

const hostFor = (b: LegacyBridge) =>
  new PluginHost(new PluginRegistry([]), {
    bus: new EventBus(silentLogger()),
    log: silentLogger(),
    ai: fakeAi().ai,
    profile: () => testProfile(),
    extraActions: [b],
  })

describe('LegacyBridge', () => {
  it('offers each usable v0.1 action as legacy.<name>, with its own input schema', async () => {
    expect(await bridge.refresh()).toBe(true)
    expect(bridge.actions.map((a) => a.contract.name)).toEqual([
      'legacy.hue_set',
      'legacy.get_status',
      'legacy.meal_check',
    ])
    const hueSet = bridge.action('legacy.hue_set')?.contract
    expect(hueSet).toMatchObject({
      description: 'Turn a light on or off.',
      mutates: true,
      tool: true,
    })
    expect(hueSet?.input.safeParse({ target: 'desk', power: 'on' }).success).toBe(true)
    expect(hueSet?.input.safeParse({ target: 'desk', power: 'dim' }).success).toBe(false)
    // No schema at all: any object goes through, as v0.1 allowed.
    expect(
      bridge.action('legacy.meal_check')?.contract.input.safeParse({ item: 'x' }).success,
    ).toBe(true)
  })

  it('forwards a call with core’s token and returns v0.1’s result', async () => {
    await bridge.refresh()
    hub.answers.hue_set = { ok: true, target: 'desk', on: true }
    const outcome = await hostFor(bridge).call('legacy.hue_set', { target: 'desk', power: 'on' })
    expect(outcome).toEqual({ ok: true, output: { ok: true, target: 'desk', on: true } })
    expect(hub.calls).toEqual([
      {
        path: '/api/actions/hue_set',
        auth: `Bearer ${hub.token}`,
        body: { target: 'desk', power: 'on' },
      },
    ])
    // The token is masked in anything core logs.
    expect(scrubber.scrubText(`token ${hub.token}`)).not.toContain(hub.token)
  })

  it('checks input before forwarding, and reports v0.1 failures with their message', async () => {
    await bridge.refresh()
    const host = hostFor(bridge)
    expect(await host.call('legacy.hue_set', { power: 'on' })).toMatchObject({
      ok: false,
      status: 400,
      error: 'invalid_input',
    })
    expect(hub.calls).toEqual([])

    hub.answers.hue_set = { ok: false, error: 'The Hue bridge is offline.' }
    expect(await host.call('legacy.hue_set', { target: 'desk' })).toEqual({
      ok: false,
      status: 422,
      error: 'legacy_error',
      message: 'The Hue bridge is offline.',
    })
  })

  it('says why when the hub is down or refuses core, and keeps the last list', async () => {
    await bridge.refresh()
    const host = hostFor(bridge)

    hub.token = randomToken()
    expect(await host.call('legacy.get_status', {})).toMatchObject({
      status: 503,
      error: 'legacy_unavailable',
      message: 'The v0.1 hub refused core’s token.',
    })

    await hub.close()
    expect(await bridge.refresh()).toBe(false)
    expect(bridge.actions).toHaveLength(3)
    expect(await host.call('legacy.get_status', {})).toMatchObject({
      status: 503,
      message: 'The v0.1 hub is not answering.',
    })

    await rm(join(root, 'secrets', 'hub-tokens.json'))
    expect(await host.call('legacy.get_status', {})).toMatchObject({
      status: 503,
      message: 'Core can’t read the v0.1 hub’s token.',
    })
  })

  it('stops waiting when the caller goes away', async () => {
    await bridge.refresh()
    const caller = new AbortController()
    const pending = hostFor(bridge).call('legacy.get_status', {}, { signal: caller.signal })
    await new Promise((resolve) => setTimeout(resolve, 20))
    caller.abort(new Error('caller went away'))
    expect(await pending).toMatchObject({ ok: false, status: 503, error: 'aborted' })
  })

  it('leaves out v0.1 actions that a cut-over plugin replaced', async () => {
    hub.defs = [...DEFS, { name: 'ai_usage', description: 'AI spend against the caps.' }]
    await bridge.refresh()
    expect(bridge.action('legacy.ai_usage')).toBeUndefined()
    expect(bridge.actions).toHaveLength(3)
  })

  it('also leaves out the v0.1 actions of plugins in write mode (ADR-0012)', async () => {
    const first = DEFS[0]?.name ?? ''
    const hiding = new LegacyBridge({
      legacyRoot: root,
      hubUrl: hub.url,
      log: silentLogger(),
      scrubber,
      hidden: new Set([first]),
    })
    await hiding.refresh()
    expect(hiding.action(`legacy.${first}`)).toBeUndefined()
    // Three of the hub's defs are usable (see the first test); one of those is hidden.
    expect(hiding.actions).toHaveLength(2)
  })

  it('drops actions v0.1 no longer has, on the next refresh', async () => {
    await bridge.refresh()
    hub.defs = DEFS.slice(1, 2)
    await bridge.refresh()
    expect(bridge.actions.map((a) => a.contract.name)).toEqual(['legacy.get_status'])
  })

  it('reads v0.1’s tool groups with its actions, and keeps the last copy', async () => {
    expect(bridge.groups()).toBeNull()
    await bridge.refresh()
    expect(bridge.groups()?.map((g) => [g.key, g.tools.map((t) => t.name)])).toEqual([
      ['hue', ['hue_set']],
      ['meal', ['meal_check']],
      ['programs', ['get_status']],
      ['bot', ['bot_rules']],
    ])
    expect(bridge.groups()?.[0]).toEqual({
      key: 'hue',
      name: 'Hue',
      about: 'smart lights',
      tools: [{ name: 'hue_set', label: 'Turn lights on/off' }],
    })
    hub.bot = undefined
    expect(await bridge.refresh()).toBe(true)
    expect(bridge.groups()).toHaveLength(4)
  })
})

describe('legacy actions over HTTP', () => {
  it('lists and runs them for admins, and keeps them from plugin tokens', async () => {
    await bridge.refresh()
    hub.answers.get_status = { widgets: 3 }
    const t = await testApp({ extraActions: [bridge] })
    const widget = (await t.tokens.create('widget:example', ['plugin:example'])).token

    const list = async (token: string) =>
      (
        (await (await t.call('GET', '/v1/actions', { token })).json()) as {
          actions: { name: string }[]
        }
      ).actions.map((a) => a.name)
    expect(await list(t.admin)).toContain('legacy.get_status')
    expect((await list(widget)).filter((n) => n.startsWith('legacy.'))).toEqual([])

    const res = await t.call('POST', '/v1/actions/legacy.get_status', { token: t.admin, body: {} })
    expect(await res.json()).toEqual({ output: { widgets: 3 } })
    const denied = await t.call('POST', '/v1/actions/legacy.get_status', { token: widget })
    expect(denied.status).toBe(403)
  })

  it('works in a running core, which refreshes the list at start and every 5 minutes', async () => {
    hub.answers.get_status = { widgets: 3 }
    const { home, cleanup: cleanHome } = await tempHome()
    const token = randomToken()
    const core = await startCore(
      testConfig(home, { legacyRoot: root, legacyHubUrl: hub.url, bootstrapToken: token }),
      { stdout: false },
    )
    try {
      await core.bridge?.refresh()
      const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
      const base = `http://127.0.0.1:${String(core.port)}/v1`
      const res = await fetch(`${base}/actions/legacy.get_status`, {
        method: 'POST',
        headers,
        body: '{}',
      })
      expect(await res.json()).toEqual({ output: { widgets: 3 } })
      const { jobs } = (await (await fetch(`${base}/jobs`, { headers })).json()) as {
        jobs: { name: string; schedule: string }[]
      }
      expect(jobs.find((j) => j.name === 'core.legacyActions')?.schedule).toBe('*/5 * * * *')
    } finally {
      await core.stop('test done')
      await cleanHome()
    }
  })
})
