// Portals calling other portals' actions (ADR-0026, #157): ctx.call, the audit, the `no_ai` rule
// down a chain, the depth limit and a widget token's `uses`. Synthetic plugins and values only.
import {
  ActionError,
  defineAction,
  defineManifest,
  defineMaster,
  definePlugin,
  implement,
  SDK_API_VERSION,
  type PluginContext,
} from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { startCore } from '../src/core.ts'
import { EventBus } from '../src/events/bus.ts'
import { freshCause } from '../src/events/cause.ts'
import type { AuditRow, CallAudit } from '../src/plugins/audit.ts'
import { NOT_A_NAME, PluginHost } from '../src/plugins/host.ts'
import { PluginRegistry } from '../src/plugins/registry.ts'
import {
  fakeAi,
  MemoryLedger,
  randomToken,
  silentLogger,
  tempHome,
  testConfig,
  testProfile,
} from './helpers.ts'

const manifest = (id: string, uses: string[]) =>
  defineManifest({
    id,
    name: id,
    version: '0.1.0',
    description: 'test',
    apiVersion: SDK_API_VERSION,
    uses,
    master: defineMaster({}),
  })

const question = { maxTokens: 50, messages: [{ role: 'user' as const, content: 'hi' }] }
const Any = z.object({}).loose()

/** alpha relays a call to any name; beta has a write, a read (aliased), a refusal and more. */
const alpha = definePlugin({
  manifest: manifest('alpha', ['beta.save', 'beta.look', 'beta.refuse', 'beta.bounce']),
  actions: [
    implement(
      defineAction({
        name: 'alpha.relay',
        description: 'test',
        input: z.object({ name: z.string(), input: z.record(z.string(), z.unknown()) }),
        output: z.object({ out: z.unknown() }),
        tool: false,
      }),
      async ({ name, input }, ctx) => ({ out: await ctx.call(name, input) }),
    ),
  ],
})

const beta = definePlugin({
  manifest: manifest('beta', ['alpha.relay', 'gamma.think']),
  actions: [
    implement(
      defineAction({
        name: 'beta.save',
        description: 'test',
        input: z.object({ n: z.number() }),
        output: z.object({ total: z.number() }),
        mutates: true,
      }),
      ({ n }) => ({ total: n + 1 }),
    ),
    implement(
      defineAction({
        name: 'beta.peek',
        description: 'test',
        input: Any,
        output: z.object({ seen: z.boolean() }),
        aliases: ['beta.look'],
      }),
      () => ({ seen: true }),
    ),
    implement(
      defineAction({ name: 'beta.refuse', description: 'test', input: Any, output: Any }),
      () => {
        throw new ActionError('no_room', 'Nothing fits.', 422)
      },
    ),
    implement(
      defineAction({ name: 'beta.other', description: 'test', input: Any, output: Any }),
      () => ({}),
    ),
    // Calls back into alpha, so alpha.relay → beta.bounce → alpha.relay → … never ends by itself.
    implement(
      defineAction({ name: 'beta.bounce', description: 'test', input: Any, output: Any }),
      async (_input, ctx) => {
        await ctx.call('alpha.relay', { name: 'beta.bounce', input: {} })
        return {}
      },
    ),
    // Reaches the AI through a third portal.
    implement(
      defineAction({
        name: 'beta.chain',
        description: 'test',
        input: Any,
        output: z.object({ text: z.string() }),
      }),
      async (_input, ctx) => ({
        text: (await ctx.call('gamma.think', {}, { output: z.object({ text: z.string() }) })).text,
      }),
    ),
  ],
})

const gamma = definePlugin({
  manifest: manifest('gamma', []),
  actions: [
    implement(
      defineAction({
        name: 'gamma.think',
        description: 'test',
        input: Any,
        output: z.object({ text: z.string() }),
      }),
      async (_input, ctx: PluginContext) => ({ text: (await ctx.ai.ask(question)).text }),
    ),
  ],
})

/** delta ships a write at Never (the owner-only pattern); epsilon's widget uses it (#565). */
const delta = definePlugin({
  manifest: defineManifest({
    id: 'delta',
    name: 'delta',
    version: '0.1.0',
    description: 'test',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({ may: { 'delta.lock': 'never' } }),
  }),
  actions: [
    implement(
      defineAction({
        name: 'delta.lock',
        description: 'test',
        input: Any,
        output: Any,
        mutates: true,
        tool: false,
        automatable: false,
      }),
      () => ({}),
    ),
  ],
})
const epsilon = definePlugin({ manifest: manifest('epsilon', ['delta.lock']), actions: [] })

function setup(opts: { auditFails?: boolean } = {}) {
  const rows: AuditRow[] = []
  const audit = {
    record: (row: AuditRow) => {
      if (opts.auditFails === true) return Promise.reject(new Error('disk full'))
      rows.push(row)
      return Promise.resolve()
    },
  } as unknown as CallAudit
  const ledger = new MemoryLedger()
  const { ai, fake } = fakeAi({ ledger, respond: () => ({ text: 'synthetic thought' }) })
  const host = new PluginHost(new PluginRegistry([alpha, beta, gamma]), {
    bus: new EventBus(silentLogger()),
    log: silentLogger(),
    ai,
    profile: () => testProfile(),
    audit,
  })
  return { host, rows, fake, ledger }
}

const relay = (name: string, input: Record<string, unknown>) => ({ name, input })

describe('ctx.call (#157)', () => {
  it('checks a declared call both ways and audits it without its input or output', async () => {
    const { host, rows } = setup()
    expect(await host.call('alpha.relay', relay('beta.save', { n: 41 }))).toEqual({
      ok: true,
      output: { out: { total: 42 } },
    })
    // The input is checked against the target's contract, in the target's words.
    expect(await host.call('alpha.relay', relay('beta.save', { n: 'x' }))).toMatchObject({
      ok: false,
      error: 'invalid_input',
    })
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ callerKind: 'plugin', callerId: 'alpha', action: 'beta.save' })
    expect(rows.map((r) => [r.outcome, r.depth])).toEqual([
      ['ok', 1],
      ['invalid_input', 1],
    ])
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(
      ['action', 'at', 'callerId', 'callerKind', 'causeId', 'depth', 'ms', 'outcome'].sort(),
    )
    const values: unknown[] = rows.flatMap((r) => Object.values(r) as unknown[])
    expect(values.filter((v) => v === 41 || v === 42)).toEqual([])
    expect(JSON.stringify(rows)).not.toMatch(/"n"|total/)
    // A read that ran isn't audited (ADR-0026); by its alias it reaches the same action.
    expect(await host.call('alpha.relay', relay('beta.look', {}))).toMatchObject({ ok: true })
    expect(rows).toHaveLength(2)
  })

  it("throws for a name not in uses, and passes on a target's ActionError with its code", async () => {
    const { host, rows } = setup()
    const ctx = host.context('alpha', new AbortController().signal)
    await expect(ctx.call('beta.other', {})).rejects.toThrow(/add it to the manifest's "uses"/)
    await expect(ctx.call('alpha.relay', {})).rejects.toThrow(/uses/)
    // Each refusal leaves a row (ADR-0026), and a name built from words keeps none of them.
    await expect(ctx.call('synthetic words, not a name', {})).rejects.toThrow(/uses/)
    expect(rows.map((r) => [r.callerKind, r.callerId, r.action, r.outcome, r.depth])).toEqual([
      ['plugin', 'alpha', 'beta.other', 'not_in_uses', 1],
      ['plugin', 'alpha', 'alpha.relay', 'not_in_uses', 1],
      ['plugin', 'alpha', NOT_A_NAME, 'not_in_uses', 1],
    ])
    expect(JSON.stringify(rows)).not.toContain('synthetic words')
    await expect(ctx.call('beta.refuse', {})).rejects.toMatchObject({
      code: 'no_room',
      status: 422,
    })
    expect(await host.call('alpha.relay', relay('beta.refuse', {}))).toMatchObject({
      ok: false,
      status: 422,
      error: 'no_room',
    })
  })

  it('refuses a write down a job chain, and stops a loop at the depth limit', async () => {
    const { host, rows } = setup()
    const job = host.context('alpha', new AbortController().signal, undefined, freshCause('job'))
    await expect(job.call('beta.save', { n: 1 })).rejects.toMatchObject({ code: 'needs_ok' })
    expect(await host.call('alpha.relay', relay('beta.bounce', {}))).toMatchObject({
      ok: false,
      error: 'loop',
    })
    expect(rows.find((r) => r.outcome === 'loop')).toMatchObject({ depth: 6 })
  })

  it('gives an automation-caused call no AI, even through a second call', async () => {
    const { host, fake, ledger } = setup()
    const automation = { caller: { kind: 'automation' as const, id: 'auto-test' } }
    for (const name of ['gamma.think', 'beta.chain']) {
      expect(await host.call(name, {}, automation)).toMatchObject({ ok: false, error: 'no_ai' })
    }
    expect(fake.requests).toEqual([])
    expect(ledger.entries).toEqual([])
    // The same chain from a widget may use AI, charged to the portal that spends it.
    expect(await host.call('beta.chain', {})).toEqual({
      ok: true,
      output: { text: 'synthetic thought' },
    })
    expect(ledger.entries.map((e) => e.source)).toEqual(['core:gamma'])
  })

  it('still answers the call when the audit write fails', async () => {
    const { host } = setup({ auditFails: true })
    expect(await host.call('alpha.relay', relay('beta.save', { n: 1 }))).toEqual({
      ok: true,
      output: { out: { total: 2 } },
    })
  })
})

describe('/v1/actions and /v1/audit with uses (#157)', () => {
  it("lets plugin:<id> call and list its uses, nothing more; the audit is admin's", async () => {
    const home = await tempHome()
    const admin = randomToken()
    const core = await startCore(testConfig(home.home, { bootstrapToken: admin }), {
      stdout: false,
      plugins: [alpha, beta, gamma],
    })
    const widget = randomToken()
    core.tokens.addEphemeral(widget, 'widget', ['plugin:alpha'])
    const api = (path: string, token: string, body?: object) =>
      fetch(`http://127.0.0.1:${String(core.port)}/v1${path}`, {
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
      })
    try {
      const listed = (await (await api('/actions', widget)).json()) as {
        actions: { name: string }[]
      }
      expect(listed.actions.map((a) => a.name).sort()).toEqual([
        'alpha.relay',
        'beta.bounce',
        'beta.peek',
        'beta.refuse',
        'beta.save',
      ])
      expect((await api('/actions/beta.look', widget, {})).status).toBe(200)
      expect((await api('/actions/beta.peek', widget, {})).status).toBe(200)
      for (const denied of ['beta.other', 'beta.chain', 'gamma.think']) {
        expect((await api(`/actions/${denied}`, widget, {})).status).toBe(403)
      }
      expect((await api('/audit', widget)).status).toBe(403)
      await api('/actions/alpha.relay', widget, relay('beta.save', { n: 1 }))
      const audit = (await (await api('/audit?limit=5', admin)).json()) as { rows: AuditRow[] }
      expect(audit.rows).toMatchObject([{ action: 'beta.save', outcome: 'ok', callerId: 'alpha' }])
    } finally {
      await core.stop('test done')
      await home.cleanup()
    }
  })

  it("refuses a used action the owner set to Never, and leaves a portal's own widget be (#565)", async () => {
    const home = await tempHome()
    const admin = randomToken()
    const core = await startCore(testConfig(home.home, { bootstrapToken: admin }), {
      stdout: false,
      plugins: [alpha, beta, gamma, delta, epsilon],
    })
    const alphaWidget = randomToken()
    const betaWidget = randomToken()
    const epsilonWidget = randomToken()
    const deltaWidget = randomToken()
    core.tokens.addEphemeral(alphaWidget, 'widget', ['plugin:alpha'])
    core.tokens.addEphemeral(betaWidget, 'widget', ['plugin:beta'])
    core.tokens.addEphemeral(epsilonWidget, 'widget', ['plugin:epsilon'])
    core.tokens.addEphemeral(deltaWidget, 'widget', ['plugin:delta'])
    const api = (path: string, token: string, body: object, method = 'POST') =>
      fetch(`http://127.0.0.1:${String(core.port)}/v1${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    const setMay = async (may: string) => {
      const res = await api('/masters/beta', admin, { may: { 'beta.save': may } }, 'PATCH')
      expect(res.status).toBe(200)
    }
    try {
      await setMay('never')
      const refused = await api('/actions/beta.save', alphaWidget, { n: 1 })
      expect(refused.status).toBe(409)
      expect(await refused.json()).toMatchObject({ error: 'not_allowed' })
      // The owner's own portal widget is the owner's hub: its own Never action still runs.
      expect((await api('/actions/beta.save', betaWidget, { n: 1 })).status).toBe(200)
      await setMay('ask')
      expect((await api('/actions/beta.save', alphaWidget, { n: 1 })).status).toBe(200)
      await setMay('auto')
      expect((await api('/actions/beta.save', alphaWidget, { n: 1 })).status).toBe(200)
      // A shipped Never (an owner-only action) holds for another portal's widget too.
      const shipped = await api('/actions/delta.lock', epsilonWidget, {})
      expect(shipped.status).toBe(409)
      expect(await shipped.json()).toMatchObject({ error: 'not_allowed' })
      expect((await api('/actions/delta.lock', deltaWidget, {})).status).toBe(200)
    } finally {
      await core.stop('test done')
      await home.cleanup()
    }
  })
})
