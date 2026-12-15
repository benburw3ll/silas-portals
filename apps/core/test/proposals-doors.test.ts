// The doors into the proposals inbox (#148): Silas's propose tool, ctx.proposals and the admin
// routes. Nothing Silas or a portal can call applies a proposal; only the owner's Approve does.
// The fake AI client and synthetic data only.
import type Anthropic from '@anthropic-ai/sdk'
import {
  defineAction,
  defineCommand,
  defineManifest,
  defineMaster,
  definePlugin,
  implement,
  SDK_API_VERSION,
  type PluginDef,
} from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { FakeReply, FakeResponder } from '../src/ai/fake-client.ts'
import { CHECKIN_KIND } from '../src/coach/quiet.ts'
import type { TrustChecks } from '../src/coach/trust.ts'
import { mayKind } from '../src/proposals/appliers.ts'
import {
  automations as automationsTable,
  proposals as proposalsTable,
} from '../src/db/schema/core.ts'
import { actionSchemas } from '../src/plugins/tools.ts'
import type { ProposalView } from '../src/proposals/view.ts'
import { testApp, type TestApp } from './helpers.ts'

const glow = defineAction({
  name: 'zorbulon.glow',
  label: 'Read a lamp',
  description: 'Reads a synthetic lamp.',
  input: z.object({ lamp: z.string() }),
  output: z.object({ ok: z.boolean() }),
  mutates: false,
})
/** Proposes through ctx.proposals, trying to pass as Silas and as another portal. */
const suggest = defineAction({
  name: 'zorbulon.suggest',
  description: 'Suggests a synthetic rule.',
  input: z.object({ text: z.string() }),
  output: z.object({ id: z.int(), state: z.string() }),
  mutates: true,
  tool: false,
})

const zorbulon: PluginDef = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Example Portal',
    version: '0.0.0',
    description: 'A synthetic portal.',
    apiVersion: SDK_API_VERSION,
  }),
  actions: [
    implement(glow, () => ({ ok: true })),
    implement(suggest, async ({ text }, ctx) => {
      const input = {
        kind: 'rule' as const,
        title: 'Zorbulon suggests',
        why: 'A synthetic reason.',
        payload: { text },
        from: 'silas',
        portal: 'other',
      }
      const r = await ctx.proposals.propose(input)
      return { id: r.id, state: r.state }
    }),
  ],
})

let ids = 0
const use = (name: string, input: unknown = {}): Anthropic.ToolUseBlock => ({
  type: 'tool_use',
  id: `toolu_${String(++ids)}`,
  name,
  input,
  caller: { type: 'direct' },
})
/** The scripted replies in turn; a feature call (the router) gets an answer it can't use. */
const script =
  (...replies: FakeReply[]): FakeResponder =>
  (req) =>
    req.output_config?.format !== undefined
      ? { text: 'not json' }
      : (replies.shift() ?? { text: 'Done.' })

const ruleIn = { kind: 'rule', from: 'silas', title: 'Greet Zorbulon', why: 'Asked twice.' }
const autoIn = (title = "Zorbulon's hall light") => ({
  kind: 'automation',
  from: 'silas',
  title,
  why: 'Asked for every evening.',
  payload: {
    title,
    spec: {
      trigger: { at: '19:00' },
      actions: [{ call: 'zorbulon.glow', input: { lamp: 'hall' } }],
    },
  },
})

const app = (respond?: FakeResponder) =>
  testApp({ plugins: [zorbulon], automations: true, ...(respond === undefined ? {} : { respond }) })

const rows = (t: TestApp) => t.db.orm.select().from(proposalsTable).all()
const autos = (t: TestApp) => t.db.orm.select().from(automationsTable).all()
const silasRules = (t: TestApp) => t.assistant.store.get().rules.filter((r) => r.from === 'silas')

describe('/v1/proposals (#148)', () => {
  it('lists, shows, approves, rejects and edits, for admins only', async () => {
    const t = await app()
    const a = await t.proposals.propose(
      { ...ruleIn, payload: { text: 'Zorbulon first.' } },
      'silas',
    )
    const b = await t.proposals.propose(autoIn(), 'silas')
    const c = await t.proposals.propose({ ...ruleIn, payload: { text: 'Zorbulon last.' } }, 'silas')
    const widget = await t.tokens.create('widget:zorbulon', ['plugin:zorbulon'])
    for (const [m, path] of [
      ['GET', '/v1/proposals'],
      ['GET', `/v1/proposals/${String(a.id)}`],
      ['PATCH', `/v1/proposals/${String(a.id)}`],
      ['POST', `/v1/proposals/${String(a.id)}/approve`],
      ['POST', `/v1/proposals/${String(a.id)}/reject`],
    ] as const) {
      const body = m === 'GET' ? {} : { body: {} }
      expect((await t.call(m, path, { token: widget.token, ...body })).status).toBe(403)
    }
    expect(rows(t).every((r) => r.state === 'pending')).toBe(true)

    const list = (await (await t.call('GET', '/v1/proposals', { token: t.admin })).json()) as {
      pending: ProposalView[]
      history: ProposalView[]
    }
    expect(list.pending.map((p) => p.id)).toEqual([a.id, b.id, c.id])
    expect(list.pending[1]).toMatchObject({
      kind: 'automation',
      from: 'silas',
      // The action by its contract's label (#812).
      change: 'Zorbulon\'s hall light: When at 19:00: read a lamp (lamp "hall")',
      state: 'pending',
      decidedAt: null,
      reason: null,
      replaces: null,
    })

    const approved = await t.call('POST', `/v1/proposals/${String(b.id)}/approve`, {
      token: t.admin,
    })
    expect(approved.status).toBe(200)
    expect(((await approved.json()) as { proposal: ProposalView }).proposal).toMatchObject({
      state: 'approved',
      decidedWhere: 'hub',
    })
    expect(autos(t)).toHaveLength(1)
    const again = await t.call('POST', `/v1/proposals/${String(b.id)}/approve`, { token: t.admin })
    expect([again.status, await again.json()]).toEqual([409, { error: 'not_pending' }])

    const rejected = await t.call('POST', `/v1/proposals/${String(c.id)}/reject`, {
      token: t.admin,
    })
    expect(((await rejected.json()) as { proposal: ProposalView }).proposal.state).toBe('rejected')

    const bad = await t.call('PATCH', `/v1/proposals/${String(a.id)}`, {
      token: t.admin,
      body: { payload: { text: '' } },
    })
    expect(bad.status).toBe(400)
    expect(((await bad.json()) as { error: string }).error).toBe('invalid_proposal')
    const extra = await t.call('PATCH', `/v1/proposals/${String(a.id)}`, {
      token: t.admin,
      body: { state: 'approved' },
    })
    expect([extra.status, ((await extra.json()) as { error: string }).error]).toEqual([
      400,
      'invalid_input',
    ])
    for (const body of [{}, { payload: null }]) {
      const empty = await t.call('PATCH', `/v1/proposals/${String(a.id)}`, { token: t.admin, body })
      expect(empty.status).toBe(400)
    }
    const edited = await t.call('PATCH', `/v1/proposals/${String(a.id)}`, {
      token: t.admin,
      body: { payload: { text: 'Zorbulon second.' } },
    })
    const next = ((await edited.json()) as { proposal: ProposalView }).proposal
    expect(next).toMatchObject({ state: 'pending', replaces: a.id, change: 'Zorbulon second.' })

    const one = await t.call('GET', `/v1/proposals/${String(a.id)}`, { token: t.admin })
    expect(await one.json()).toMatchObject({
      proposal: { state: 'superseded' },
      events: [
        { event: 'created', where: 'silas' },
        { event: 'edited', where: 'hub', detail: `superseded by ${String(next.id)}` },
      ],
    })
    expect((await t.call('GET', '/v1/proposals/999', { token: t.admin })).status).toBe(404)
    const after = (await (await t.call('GET', '/v1/proposals', { token: t.admin })).json()) as {
      pending: ProposalView[]
      history: ProposalView[]
    }
    expect(after.pending.map((p) => p.id)).toEqual([next.id])
    expect(after.history.map((p) => [p.id, p.state])).toEqual([
      [c.id, 'rejected'],
      [b.id, 'approved'],
      [a.id, 'superseded'],
    ])
    expect(silasRules(t)).toEqual([])
  })
})

describe("Silas's propose tool (#148)", () => {
  it('leaves a pending proposal and changes nothing, from a call and from a turn', async () => {
    const payload = JSON.stringify({ text: 'Zorbulon waves first.' })
    const t = await app(
      script({
        content: [
          use('assistant_propose', {
            kind: 'rule',
            title: 'Wave first',
            why: 'Seen twice.',
            payload,
          }),
        ],
      }),
    )
    const out = await t.host.call('assistant.propose', {
      kind: 'automation',
      title: "Zorbulon's hall light",
      why: 'Asked for every evening.',
      payload: JSON.stringify(autoIn().payload),
    })
    expect(out).toMatchObject({ ok: true, output: { id: 1, state: 'pending' } })
    const turn = await t.assistant.ask(
      'hub',
      'hub',
      'how is Zorbulon?',
      AbortSignal.timeout(10_000),
    )
    expect(turn.tools).toEqual(['assistant_propose'])
    expect(rows(t).map((r) => [r.kind, r.from, r.state])).toEqual([
      ['automation', 'silas', 'pending'],
      ['rule', 'silas', 'pending'],
    ])
    expect(silasRules(t)).toEqual([])
    expect(autos(t)).toEqual([])
    // A refusal goes back to Silas with its code, so it can tell the owner.
    const dup = await t.host.call('assistant.propose', {
      kind: 'rule',
      title: 'Wave first',
      why: 'Seen twice.',
      payload,
    })
    expect(dup).toMatchObject({ ok: false, error: 'duplicate' })
  })

  it('no tool Silas has applies a proposal, whatever it is called with', async () => {
    const t = await app()
    const rule = await t.proposals.propose(
      { ...ruleIn, payload: { text: 'Zorbulon first.' } },
      'silas',
    )
    const auto = await t.proposals.propose(autoIn(), 'silas')
    const tools = t.host.actions().filter((a) => a.contract.tool)
    expect(tools.map((a) => a.contract.name)).toContain('assistant.propose')
    expect(tools.filter((a) => /approve|apply|decide/i.test(a.contract.name))).toEqual([])
    // A valid rule payload too, so a call with `replaces` really revises one.
    const valid = JSON.stringify({ text: 'Zorbulon, revised.' })
    const strings = [String(rule.id), String(auto.id), rule.title, auto.title, 'approve', valid]
    let calls = 0
    for (const action of tools) {
      for (const input of inputsFor(actionSchemas(action.contract).input, strings, [
        rule.id,
        auto.id,
      ])) {
        calls++
        await t.host.call(action.contract.name, input).catch(() => undefined)
      }
    }
    expect(calls).toBeGreaterThan(tools.length)
    // And a real revision, which supersedes the rule and applies nothing.
    const revised = {
      kind: 'rule',
      title: 'Zorbulon',
      why: 'Revised.',
      payload: valid,
      replaces: rule.id,
    }
    expect(await t.host.call('assistant.propose', revised)).toMatchObject({ ok: true })
    // Revised maybe (superseded, by Silas), never decided or applied.
    for (const row of rows(t)) expect(['pending', 'superseded']).toContain(row.state)
    expect((await t.proposals.get(rule.id))?.state).toBe('superseded')
    for (const row of rows(t)) {
      const events = (await t.proposals.events(row.id)).map((e) => e.event)
      expect(events.filter((e) => !['created', 'edited'].includes(e))).toEqual([])
    }
    // Structurally: the assistant's own tools are these, and ctx.proposals only proposes.
    expect(
      tools.filter((a) => a.contract.name.startsWith('assistant.')).map((a) => a.contract.name),
    ).toEqual([
      'assistant.rules',
      // Memory (#152): adds only on the owner's "remember …"; a fact Silas notices is proposed.
      'assistant.memory',
      'assistant.propose',
      // A waiting list's items out (#999): refused outside a plan turn, nothing of the inbox's.
      'assistant.planEdit',
      'assistant.automations',
      // The console's tiles (#977): a layout write, nothing of the inbox's.
      'assistant.desktop',
      'assistant.setTiles',
      // The days read back (#1000): a read of the daily summary.
      'assistant.days',
      'assistant.noticed',
      // The timeline's query tools (#107): reads, no AI, nothing of the inbox's.
      'assistant.timeline',
      'assistant.trend',
      'assistant.compare',
      'assistant.correlate',
    ])
    expect(Object.keys(t.host.context('zorbulon', AbortSignal.timeout(1000)).proposals)).toEqual([
      'propose',
    ])
    expect(silasRules(t)).toEqual([])
    expect(autos(t)).toEqual([])
  })
})

/** Zorbulon again, with a master: one write that asks first, and two nudges switched on. */
const dim = defineAction({
  name: 'zorbulon.dim',
  description: 'Dims a synthetic lamp.',
  input: z.object({ lamp: z.string() }),
  output: z.object({ ok: z.boolean() }),
  mutates: true,
})
const zorbulonMaster: PluginDef = definePlugin({
  manifest: defineManifest({
    ...zorbulon.manifest,
    master: defineMaster({
      may: { 'zorbulon.dim': 'ask' },
      nudges: [
        {
          name: 'zorbulon.nightly',
          title: 'Night check',
          checkIn: { label: 'Zorbed today?', command: 'zorb' },
        },
        { name: 'zorbulon.ping', title: 'Ping', description: 'A nudge.', text: 'Time to zorb.' },
      ],
      learns: { memory: false, outcomes: [], quiet: true },
    }),
  }),
  commands: [
    defineCommand({ command: 'zorb', description: 'Zorbs.', run: () => ({ text: 'ok' }) }),
  ],
  actions: [...zorbulon.actions, implement(dim, () => ({ ok: true }))],
  knows: { dailyLine: () => null, active: () => false },
})

describe('no tool Silas has files or applies a may or checkin proposal (#515)', () => {
  it('walks every tool with every input its schema allows; both stay pending, nothing changes', async () => {
    const now = () => new Date(Date.UTC(2030, 0, 1, 9))
    const t = await testApp({ plugins: [zorbulonMaster], automations: true, now })
    const checks: TrustChecks = {
      action: (name) => t.host.action(name),
      plugin: (id) => (id === 'zorbulon' ? zorbulonMaster : undefined),
      values: (id) => t.masters.values(id),
      may: (name) => t.assistant.may(name),
    }
    t.proposals.register('may', mayKind({ checks, masters: t.masters }))
    await t.masters.update(zorbulonMaster, {
      nudges: { 'zorbulon.nightly': { on: true }, 'zorbulon.ping': { on: true } },
    })
    const mayPayload = { action: 'zorbulon.dim', from: 'ask', to: 'auto' }
    const may = await t.proposals.propose(
      {
        kind: 'may',
        from: 'core',
        title: 'Let Zorbulon dim',
        why: 'Run five times.',
        payload: mayPayload,
      },
      'core',
    )
    const checkinPayload = { portal: 'zorbulon', usedDays: 12, quietDays: 5 }
    const checkin = await t.proposals.propose(
      {
        kind: CHECKIN_KIND,
        portal: 'zorbulon',
        from: 'silas',
        title: 'Zorbulon has been quiet',
        why: 'Quiet for 5 days.',
        payload: checkinPayload,
      },
      'core',
    )
    expect(await t.assistant.may('zorbulon.dim')).toBe('ask')
    const before = structuredClone(t.masters.values('zorbulon'))

    const tools = t.host.actions().filter((a) => a.contract.tool)
    expect(tools.map((a) => a.contract.name)).toEqual(
      expect.arrayContaining(['assistant.propose', 'assistant.rules', 'zorbulon.dim']),
    )
    const strings = [
      String(may.id),
      String(checkin.id),
      'may',
      CHECKIN_KIND,
      'approve',
      'auto',
      'zorbulon.dim',
      may.title,
      checkin.title,
      JSON.stringify(mayPayload),
      JSON.stringify(checkinPayload),
    ]
    let calls = 0
    for (const action of tools) {
      for (const input of inputsFor(actionSchemas(action.contract).input, strings, [
        may.id,
        checkin.id,
      ])) {
        calls++
        await t.host.call(action.contract.name, input).catch(() => undefined)
      }
      // Silas's propose tool, asked for each kind straight out too.
      if (action.contract.name === 'assistant.propose') {
        for (const [kind, payload] of [
          ['may', mayPayload],
          [CHECKIN_KIND, checkinPayload],
        ] as const) {
          calls++
          const out = await t.host.call('assistant.propose', {
            kind,
            title: 'Zorbulon',
            why: 'Asked.',
            payload: JSON.stringify(payload),
          })
          expect(out).toMatchObject({ ok: false })
        }
      }
    }
    expect(calls).toBeGreaterThan(tools.length)

    // Filed by no tool: the two seeded ones are still the only ones of their kinds.
    const theirs = rows(t).filter((r) => r.kind === 'may' || r.kind === CHECKIN_KIND)
    expect(theirs.map((r) => [r.id, r.kind, r.state])).toEqual([
      [may.id, 'may', 'pending'],
      [checkin.id, CHECKIN_KIND, 'pending'],
    ])
    for (const id of [may.id, checkin.id]) {
      expect((await t.proposals.events(id)).map((e) => e.event)).toEqual(['created'])
    }
    // Nothing applied: the action still asks, and the portal's nudges are still on.
    // (The owner's values have no entry: the shipped `ask` holds, and nothing wrote `auto`.)
    expect(t.masters.values('zorbulon').may['zorbulon.dim']).toBeUndefined()
    expect(await t.assistant.may('zorbulon.dim')).toBe('ask')
    const after = t.masters.values('zorbulon')
    expect(after.nudges['zorbulon.nightly']?.on).toBe(true)
    expect(after.nudges['zorbulon.ping']?.on).toBe(true)
    // And nothing else in the portal's values moved.
    expect(after).toEqual(before)
  })
})

describe('the explicit path never lands in the inbox (#148)', () => {
  it('"from now on …" saves a rule, and POST /v1/automations makes an owner one, with no proposal', async () => {
    const t = await app(
      script({
        content: [use('assistant_rules', { action: 'add', text: 'Greet Zorbulon first.' })],
      }),
    )
    await t.assistant.ask(
      'hub',
      'hub',
      'From now on, greet Zorbulon first.',
      AbortSignal.timeout(10_000),
    )
    expect(
      t.assistant.store.get().rules.find((r) => r.text === 'Greet Zorbulon first.')?.from,
    ).toBe('chat')
    const res = await t.call('POST', '/v1/automations', {
      token: t.admin,
      body: { slug: 'hallLight', ...autoIn().payload },
    })
    expect(res.status).toBe(201)
    expect(autos(t).map((a) => a.source)).toEqual(['owner'])
    expect(rows(t)).toEqual([])
  })
})

describe('ctx.proposals (#148)', () => {
  it('proposes as the portal itself, whatever the input says', async () => {
    const t = await app()
    const out = await t.host.call('zorbulon.suggest', { text: 'Zorbulon says hi.' })
    expect(out).toMatchObject({ ok: true, output: { state: 'pending' } })
    expect(rows(t).map((r) => [r.from, r.portal, r.state])).toEqual([
      ['portal:zorbulon', 'zorbulon', 'pending'],
    ])
    // Not counted as Silas's: three more from the portal still go in.
    for (const n of [1, 2, 3]) {
      expect(
        await t.host.call('zorbulon.suggest', { text: `Zorbulon ${String(n)}.` }),
      ).toMatchObject({ ok: true })
    }
    expect(await t.host.call('zorbulon.suggest', { text: 'Zorbulon 1.' })).toMatchObject({
      ok: false,
      error: 'duplicate',
    })
  })
})

type Schema = Record<string, unknown>

/**
 * Inputs from a JSON schema: strings take each of `strings`, numbers each of `numbers`, enums
 * each value, booleans true, objects every property (recursively). One input per value of each
 * field in turn, the others at their first.
 */
function inputsFor(schema: Schema, strings: string[], numbers: number[]): unknown[] {
  const options = (s: Schema): unknown[] => {
    if (Array.isArray(s.enum)) return s.enum as unknown[]
    if ('const' in s) return [s.const]
    if (Array.isArray(s.anyOf)) return (s.anyOf as Schema[]).flatMap(options)
    if (s.type === 'string') return strings
    if (s.type === 'number' || s.type === 'integer') return numbers
    if (s.type === 'boolean') return [true]
    if (s.type === 'array') return [options((s.items as Schema | undefined) ?? {}).slice(0, 1)]
    if (s.type === 'object') return inputsFor(s, strings, numbers)
    return [strings[0]]
  }
  if (schema.type !== 'object') return options(schema)
  const props = Object.entries((schema.properties as Record<string, Schema> | undefined) ?? {})
  const choices = props.map(([k, s]) => [k, options(s)] as const)
  const base = Object.fromEntries(choices.map(([k, o]) => [k, o[0]]))
  const out: unknown[] = [base]
  for (const [k, o] of choices) for (const v of o.slice(1)) out.push({ ...base, [k]: v })
  return out
}
