// Core-only actions (ADR-0036 decision 6): an internal action answers every caller but core's
// own code exactly as an unknown action, before its input is read, and is never listed, a tool
// or automatable. Synthetic plugins and values only.
import { defineAction, defineManifest, definePlugin, implement, SDK_API_VERSION } from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { refusedAction } from '../src/automations/checks.ts'
import { startCore } from '../src/core.ts'
import { EventBus } from '../src/events/bus.ts'
import { freshCause } from '../src/events/cause.ts'
import type { AuditRow, CallAudit } from '../src/plugins/audit.ts'
import { PluginHost, type Caller } from '../src/plugins/host.ts'
import { PluginRegistry } from '../src/plugins/registry.ts'
import {
  fakeAi,
  MemoryLedger,
  randomToken,
  silentLogger,
  tempHome,
  testApp,
  testConfig,
  testProfile,
} from './helpers.ts'

const manifest = (id: string, uses: string[] = []) =>
  defineManifest({
    id,
    name: id,
    version: '0.1.0',
    description: 'test',
    apiVersion: SDK_API_VERSION,
    uses,
  })

const fed: number[] = []

/** zorb has an internal write (which tries blip's write too) and a plain one. */
const zorb = definePlugin({
  manifest: manifest('zorb', ['blip.save']),
  actions: [
    implement(
      defineAction({
        name: 'zorb.feed',
        description: 'test',
        input: z.object({ n: z.number() }).strict(),
        output: z.object({ fed: z.number(), relayed: z.string(), ai: z.string() }),
        mutates: true,
        internal: true,
      }),
      async ({ n }, ctx) => {
        fed.push(n)
        // Core's own call has no owner behind it, so a write it starts waits for an OK.
        const relayed = await ctx.call('blip.save', {}).then(
          () => 'ran',
          (err: unknown) => (err as { code?: string }).code ?? 'threw',
        )
        // A sense's context gets no AI (ADR-0036 decision 1).
        const ai = await ctx.ai
          .ask({ maxTokens: 5, messages: [{ role: 'user', content: 'hi' }] })
          .then(
            () => 'ran',
            (err: unknown) => (err as { code?: string }).code ?? 'threw',
          )
        return { fed: n, relayed, ai }
      },
    ),
    implement(
      defineAction({
        name: 'zorb.plain',
        description: 'test',
        input: z.object({}),
        output: z.object({}),
        mutates: true,
      }),
      () => ({}),
    ),
  ],
})

/** blip names the internal action in its uses, which `pnpm check` refuses; core refuses too. */
const blip = definePlugin({
  manifest: manifest('blip', ['zorb.feed']),
  actions: [
    implement(
      defineAction({
        name: 'blip.relay',
        description: 'test',
        input: z.object({}),
        output: z.object({}),
        tool: false,
      }),
      async (_input, ctx) => {
        await ctx.call('zorb.feed', { n: 1 })
        return {}
      },
    ),
    implement(
      defineAction({
        name: 'blip.save',
        description: 'test',
        input: z.object({}),
        output: z.object({}),
        mutates: true,
      }),
      () => ({}),
    ),
  ],
})

function setup() {
  const rows: AuditRow[] = []
  const audit = {
    record: (row: AuditRow) => {
      rows.push(row)
      return Promise.resolve()
    },
  } as unknown as CallAudit
  const { ai } = fakeAi({ ledger: new MemoryLedger() })
  const host = new PluginHost(new PluginRegistry([zorb, blip]), {
    bus: new EventBus(silentLogger()),
    log: silentLogger(),
    ai,
    profile: () => testProfile(),
    audit,
  })
  return { host, rows }
}

/** An input that notes being read, so a refusal can be shown to come before it. */
function watchedInput(): { input: object; read: () => boolean } {
  let touched = false
  const input = {
    get n() {
      touched = true
      return 3
    },
  }
  return { input, read: () => touched }
}

const unknown = { ok: false, status: 404, error: 'unknown_action' }

describe('defineAction({ internal })', () => {
  it('is never a tool or automatable, and refuses being declared one', () => {
    const c = defineAction({
      name: 'zorb.x',
      description: 'test',
      input: z.object({}),
      output: z.object({}),
      internal: true,
    })
    expect([c.internal, c.tool, c.automatable]).toEqual([true, false, false])
    const plain = defineAction({
      name: 'zorb.y',
      description: 'test',
      input: z.object({}),
      output: z.object({}),
    })
    expect(plain.internal).toBe(false)
    const both = { name: 'zorb.z', description: 'test', input: z.object({}), output: z.object({}) }
    expect(() => defineAction({ ...both, internal: true, tool: true })).toThrow(/internal/)
    expect(() => defineAction({ ...both, internal: true, automatable: true })).toThrow(/internal/)
  })
})

describe('PluginHost.call() and an internal action', () => {
  it('answers every caller but core as an unknown action, before reading the input', async () => {
    const { host } = setup()
    const callers: (Caller | undefined)[] = [
      undefined,
      { kind: 'http', id: 'widget' },
      { kind: 'http', id: 'bar' },
      { kind: 'assistant', id: 'loop' },
      { kind: 'telegram', id: 'terminal' },
      { kind: 'plugin', id: 'blip' },
      { kind: 'automation', id: 'zorb.auto' },
      { kind: 'nudge', id: 'zorb.ready' },
    ]
    for (const caller of callers) {
      const { input, read } = watchedInput()
      const opts = caller === undefined ? {} : { caller }
      const outcome = await host.call('zorb.feed', input, opts)
      expect(outcome).toEqual(unknown)
      // The same answer, word for word, as a name nothing declares.
      expect(outcome).toEqual(await host.call('zorb.nothing', input, opts))
      expect(read()).toBe(false)
    }
    expect(fed).toEqual([])
  })

  it("runs for core's own call, in a chain no owner started and with no AI", async () => {
    const { host } = setup()
    const { input, read } = watchedInput()
    const core: Caller = { kind: 'core', id: 'shell' }
    const ran = { ok: true, output: { fed: 3, relayed: 'needs_ok', ai: 'no_ai' } }
    expect(await host.call('zorb.feed', input, { caller: core })).toEqual(ran)
    expect(read()).toBe(true)
    // Even when the owner's own chain brought it (a Telegram message, say).
    expect(
      await host.call('zorb.feed', input, { caller: core, cause: freshCause('command') }),
    ).toEqual(ran)
    expect(fed).toEqual([3, 3])
    fed.length = 0
  })

  it('takes the core kind to internal actions only', async () => {
    const { host } = setup()
    const { input, read } = watchedInput()
    expect(
      await host.call('zorb.plain', input, { caller: { kind: 'core', id: 'shell' } }),
    ).toMatchObject({
      ok: false,
      status: 409,
      error: 'not_allowed',
    })
    expect(read()).toBe(false)
  })

  it("refuses another portal's ctx.call as unknown, and audits it as one", async () => {
    const { host, rows } = setup()
    expect(await host.call('blip.relay', {})).toMatchObject({
      ok: false,
      status: 404,
      error: 'unknown_action',
    })
    expect(rows).toMatchObject([
      { callerKind: 'plugin', callerId: 'blip', action: 'zorb.feed', outcome: 'unknown_action' },
    ])
    expect(fed).toEqual([])
  })

  it('is never listed, offered or automatable', async () => {
    const { host } = setup()
    expect(host.actions().map((a) => a.contract.name)).toEqual([
      'zorb.plain',
      'blip.relay',
      'blip.save',
    ])
    expect(host.action('zorb.feed')).toBeUndefined()
    expect(await host.mayFor('zorb.feed')).toBe('never')
    // An automation naming it is told what one naming nothing is told.
    const action = host.registry.action('zorb.feed')
    expect(action).toBeDefined()
    expect(refusedAction(action, 'zorb.feed')).toBe(refusedAction(undefined, 'zorb.feed'))
  })

  it('gets the dry run a name nothing declares gets', async () => {
    const t = await testApp({ plugins: [zorb, blip], automations: true })
    const engine = t.automations
    if (engine === undefined) throw new Error('no engine')
    // An automation's dry run (the admin's, which asks) tells an internal name what it tells a
    // name nothing declares.
    const dry = async (call: string) => {
      const spec = { trigger: { at: '07:00' }, actions: [{ call, input: { n: 1 } }] }
      const run = JSON.stringify(await engine.dryRun({ ask: true, spec }))
      expect(run).toContain('runs here')
      return run.replaceAll(call, '<name>')
    }
    expect(await dry('zorb.feed')).toBe(await dry('zorb.nothing'))
    expect(fed).toEqual([])
  })
})

describe('/v1/actions and an internal action', () => {
  it("lists it to no token, and answers its own portal's token as for an unknown name", async () => {
    const home = await tempHome()
    const admin = randomToken()
    const core = await startCore(testConfig(home.home, { bootstrapToken: admin }), {
      stdout: false,
      plugins: [zorb, blip],
    })
    const widget = randomToken()
    core.tokens.addEphemeral(widget, 'widget', ['plugin:zorb'])
    const api = async (path: string, token: string, body?: object) => {
      const res = await fetch(`http://127.0.0.1:${String(core.port)}/v1${path}`, {
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
      })
      return { status: res.status, body: await res.json() }
    }
    try {
      for (const token of [admin, widget]) {
        const listed = (await api('/actions', token)).body as { actions: { name: string }[] }
        expect(listed.actions.map((a) => a.name)).not.toContain('zorb.feed')
        const feed = await api('/actions/zorb.feed', token, { n: 1 })
        expect(feed).toEqual({ status: 404, body: { error: 'unknown_action' } })
        expect(feed).toEqual(await api('/actions/zorb.nothing', token, { n: 1 }))
      }
      const catalog = (await api('/catalog', admin)).body as {
        portals: { id: string; actions: { name: string }[] }[]
      }
      const names = catalog.portals.flatMap((p) => p.actions.map((a) => a.name))
      expect(names).toContain('zorb.plain')
      expect(names).not.toContain('zorb.feed')
      expect(fed).toEqual([])
    } finally {
      await core.stop('test done')
      await home.cleanup()
    }
  })
})
