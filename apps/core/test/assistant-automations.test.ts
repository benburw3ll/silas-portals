// Silas's automations tool (#292, #293): list, show and switch through the engine, with the hub's
// reasons; an action set to ask is named with its step; the catalog and a draft read without
// saving; save and remove change nothing before the owner's press, a question's Confirm or a
// plan's Save. No AI in the tool. Synthetic data only.
import type Anthropic from '@anthropic-ai/sdk'
import {
  AUTOMATION_KINDS,
  defineAction,
  defineAutomation,
  defineEvent,
  defineManifest,
  defineMaster,
  definePlugin,
  EventId,
  implement,
  SDK_API_VERSION,
  type PluginDef,
} from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { FakeReply } from '../src/ai/fake-client.ts'
import { automationsAction } from '../src/assistant/actions.ts'
import { AUTOMATIONS_ACTION, MAKE_AUTOMATION } from '../src/assistant/prompt.ts'
import { toolName } from '../src/plugins/tools.ts'
import {
  CATALOG_PORTAL_CHARS,
  CATALOG_RESULT_CHARS,
  catalogRead,
} from '../src/assistant/catalog-read.ts'
import type { Catalog } from '../src/catalog/service.ts'
import { aiUsage } from '../src/db/schema/core.ts'
import { testApp } from './helpers.ts'

const ding = defineEvent({
  topic: 'zorbulon.ding',
  description: 'Sent when the synthetic bell rings, with its id.',
  payload: z.object({ bell: EventId }),
  retain: false,
})
const paint = defineAction({
  name: 'zorbulon.paint',
  label: 'Paint a wall',
  description: 'Paints a synthetic wall.',
  input: z.object({ coats: z.number() }),
  output: z.object({ ok: z.boolean() }),
  mutates: true,
})
const bellPaint = defineAutomation({
  id: 'zorbulon.bellPaint',
  title: 'Bell paints a wall',
  description: 'Synthetic.',
  spec: {
    trigger: { event: 'zorbulon.ding' },
    conditions: [],
    actions: [{ call: 'zorbulon.paint', input: { coats: { param: 'coats' } } }],
    params: { coats: { type: 'number', label: 'Coats', min: 1, max: 5, required: true } },
    cooldownSeconds: 0,
  },
})
const zorbulon: PluginDef = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Example Portal',
    version: '0.0.0',
    description: 'A synthetic portal.',
    apiVersion: SDK_API_VERSION,
    // The write ships as ask; a test sets it to auto as the owner would.
    master: defineMaster({ may: { 'zorbulon.paint': 'ask' } }),
  }),
  events: [ding],
  actions: [implement(paint, () => ({ ok: true }))],
  automations: [bellPaint],
})

const clock = new Date('2026-03-20T12:00:00.000Z')

describe('assistant.automations (#292)', () => {
  it('lists, refuses what cannot run with the hub’s reason, switches, and names the may step', async () => {
    const t = await testApp({ plugins: [zorbulon], now: () => clock, automations: true })
    const run = (input: unknown) => t.host.call('assistant.automations', input)

    const listed = await run({ action: 'list' })
    expect(listed).toMatchObject({
      ok: true,
      output: {
        automations: [
          { id: 'zorbulon.bellPaint', title: 'Bell paints a wall', on: false, available: false },
        ],
      },
    })
    const n = (listed as { output: { automations: { n: number }[] } }).output.automations[0]?.n

    // The coats have no value: refused with the hub's words, and still off.
    expect(await run({ action: 'on', n })).toMatchObject({
      ok: false,
      error: 'refused',
      message: '"Coats" needs a value.',
    })

    // The owner sets the coats in the hub; then on works, and the write's `ask` is named.
    await t.automations?.edit('zorbulon.bellPaint', { params: { coats: 2 } })
    expect(await run({ action: 'on', n })).toMatchObject({
      ok: true,
      output: {
        automation: { on: true },
        needsOk: [
          {
            action: 'zorbulon.paint',
            may: 'ask',
            // One way (#1352): this automation's own switch, never the portal's Auto.
            step: expect.stringContaining(
              'switch on "Runs without asking" for this automation',
            ) as unknown,
          },
        ],
      },
    })
    // It stays unable to write: the engine's call meets `ask` and is refused.
    expect(await t.host.mayFor('zorbulon.paint')).toBe('ask')

    expect(await run({ action: 'show', n })).toMatchObject({
      ok: true,
      output: { automation: { values: { coats: 2 }, runs: [] } },
    })
    expect(await run({ action: 'off', n })).toMatchObject({
      ok: true,
      output: { automation: { on: false } },
    })
    expect(await run({ action: 'show', n: 99 })).toMatchObject({ ok: false, error: 'not_found' })

    // No AI anywhere in it.
    expect(await t.db.orm.select().from(aiUsage)).toEqual([])
  })

  it('has no action that makes or deletes one outright', () => {
    for (const action of ['create', 'edit', 'delete']) {
      expect(automationsAction.input.safeParse({ action, n: 1 }).success).toBe(false)
    }
  })
})

/** A spec the synthetic portal can run: its bell paints a wall, with the coats written in. */
const bellSpec = (coats: number, event = 'zorbulon.ding') =>
  JSON.stringify({
    trigger: { event },
    conditions: [],
    actions: [{ call: 'zorbulon.paint', input: { coats } }],
    params: {},
    cooldownSeconds: 0,
  })

interface Listed {
  n: number
  id: string
  title: string
  on: boolean
}

describe('assistant.automations: catalog, draft, save and remove (#293)', () => {
  const app = async () => {
    let at = clock
    const t = await testApp({ plugins: [zorbulon], now: () => at, automations: true })
    const run = (input: unknown) => t.host.call('assistant.automations', input)
    const list = async () =>
      ((await run({ action: 'list' })) as { output: { automations: Listed[] } }).output.automations
    /** Asks for a change and answers its question's id; nothing is saved by the asking. */
    const ask = async (input: unknown) => {
      const asked = await run(input)
      expect(asked).toMatchObject({
        ok: true,
        output: { pending: true, confirm: { kind: 'automation-change' } },
      })
      interface Asked {
        id: number
        title: string
        change: string
        detail: string
      }
      return (asked as { output: { confirm: Asked } }).output.confirm
    }
    const press = (id: number, button: string) =>
      t.confirms.pressFromHub(id, button, AbortSignal.timeout(5000))
    return {
      t,
      run,
      list,
      ask,
      press,
      later: (ms: number) => {
        at = new Date(at.getTime() + ms)
      },
    }
  }

  it('reads what a spec may name and drafts without saving', async () => {
    const { run, list } = await app()
    expect(await run({ action: 'catalog' })).toMatchObject({
      ok: true,
      output: {
        catalog: {
          kinds: { triggers: expect.any(Array) as unknown },
          portals: { zorbulon: { name: 'Example Portal', events: 1, actions: 1 } },
        },
      },
    })
    const one = await run({ action: 'catalog', portal: 'zorbulon' })
    expect(one).toMatchObject({
      ok: true,
      output: {
        catalog: {
          portal: 'zorbulon',
          events: [{ topic: 'zorbulon.ding', fields: ['bell'] }],
          actions: [{ name: 'zorbulon.paint', label: 'Paint a wall', may: 'ask' }],
        },
      },
    })
    expect(await run({ action: 'catalog', portal: 'nope' })).toMatchObject({
      ok: false,
      error: 'not_found',
    })

    // A topic no portal declares: the problem names its field, and nothing is saved.
    const bad = await run({ action: 'draft', spec: bellSpec(2, 'zorbulon.leftHome') })
    const problems = (bad as { output: { draft: { problems: string[] } } }).output.draft.problems
    expect(problems.join(' ')).toContain('trigger')
    expect(await run({ action: 'save', title: 'Never', spec: bellSpec(2, 'zorbulon.leftHome') }))
      // Refused before any question is asked.
      .toMatchObject({ ok: false, error: 'refused' })

    expect(await run({ action: 'draft', spec: bellSpec(2) })).toMatchObject({
      ok: true,
      output: {
        draft: {
          summary: expect.stringContaining('paint a wall') as unknown,
          needs: [{ action: 'zorbulon.paint', may: 'ask' }],
          problems: [],
        },
      },
    })
    expect(await list()).toHaveLength(1)
  })

  it('saves only on Confirm, off while a call needs the owner’s OK, and changes and removes the same way', async () => {
    const { t, run, list, ask, press, later } = await app()
    // Cancel, and a press after its ten minutes, save nothing.
    const first = await ask({ action: 'save', title: 'Bell paints twice', spec: bellSpec(2) })
    expect(first.title).toBe('New automation: Bell paints twice')
    // The question reads in words with every value in them, the call's input as it would run.
    expect(first.change.split('\n')).toEqual([
      'When: the synthetic bell rings',
      'Then: paint a wall: coats 2',
      // Its own limit, set other than the default.
      'Limits: no least time between runs',
    ])
    await press(first.id, 'cancel')
    const late = await ask({ action: 'save', title: 'Bell paints twice', spec: bellSpec(2) })
    later(11 * 60_000)
    await expect(press(late.id, 'confirm')).rejects.toMatchObject({ code: 'expired' })
    expect(await list()).toHaveLength(1)

    // Confirm saves it as the owner's own, switched off: its call is still `ask`.
    const asked = await ask({ action: 'save', title: 'Bell paints twice', spec: bellSpec(2) })
    const said = await press(asked.id, 'confirm')
    expect(said).toContain(
      'Saved, switched off: Bell paints twice. Switch on "Runs without asking"',
    )
    expect(said).not.toContain('zorbulon.paint')
    expect(said).toContain('Switch on "Runs without asking" for it on the hub')
    expect(said).not.toContain('masters set')
    const mine = (await list()).find((a) => a.title === 'Bell paints twice')
    expect(mine).toMatchObject({ id: 'core.chat1', on: false })
    expect(await t.automations?.get('core.chat1')).toMatchObject({ source: 'owner' })
    // `may` was not touched; once the owner sets it, switching on works.
    expect(await t.host.mayFor('zorbulon.paint')).toBe('ask')
    await t.masters.update(zorbulon, { may: { 'zorbulon.paint': 'auto' } })
    expect(await run({ action: 'on', n: mine?.n })).toMatchObject({
      ok: true,
      output: { automation: { on: true } },
    })

    // `replaces` changes it in place, and it keeps its switch.
    const change = await ask({
      action: 'save',
      title: 'Bell paints thrice',
      spec: bellSpec(3),
      replaces: mine?.n,
    })
    expect(await press(change.id, 'confirm')).toContain('It is on.')
    expect(await t.automations?.get('core.chat1')).toMatchObject({
      title: 'Bell paints thrice',
      on: true,
      spec: { actions: [{ call: 'zorbulon.paint', input: { coats: 3 } }] },
    })

    // One too long to show whole in a message is not asked at all.
    const wordy = JSON.stringify({
      trigger: { event: 'zorbulon.ding' },
      actions: Array.from({ length: 10 }, () => ({ alert: { text: 'zorbulon '.repeat(50) } })),
    })
    expect(await run({ action: 'save', title: 'Ten long alerts', spec: wordy })).toMatchObject({
      ok: false,
      error: 'too_long',
    })

    // A portal's default is never replaced or removed.
    const shipped = (await list()).find((a) => a.id === 'zorbulon.bellPaint')
    for (const input of [
      { action: 'save', title: 'Mine now', spec: bellSpec(1), replaces: shipped?.n },
      { action: 'remove', n: shipped?.n },
    ]) {
      expect(await run(input)).toMatchObject({ ok: false, error: 'refused' })
    }

    // A removal asks too; one changed since it was asked is left alone.
    const stale = await ask({ action: 'remove', n: mine?.n })
    await t.automations?.edit('core.chat1', { title: 'Renamed in the hub' })
    expect(await press(stale.id, 'confirm')).toContain('changed since')
    const gone = await ask({ action: 'remove', n: mine?.n })
    expect(await press(gone.id, 'confirm')).toContain('Removed: Renamed in the hub.')
    expect(await t.automations?.get('core.chat1')).toBeUndefined()

    // No AI anywhere in it.
    expect(await t.db.orm.select().from(aiUsage)).toEqual([])
  })
})

describe('catalogRead (#293)', () => {
  const action = (name: string, automatable = true) => ({
    name,
    label: null,
    description: 'An invented action with a long enough description to take some room.',
    input: {
      type: 'object',
      properties: Object.fromEntries(
        Array.from({ length: 12 }, (_, i) => [`field${String(i)}`, { type: 'string' }]),
      ),
      required: ['field0'],
    },
    mutates: true,
    tool: true,
    automatable,
    may: 'ask' as const,
  })
  const portal = (id: string, on: boolean, actions: number) => ({
    id,
    name: id.toUpperCase(),
    on,
    state: on ? ('ready' as const) : ('off' as const),
    events: [{ topic: `${id}.happened`, description: 'Invented.', payload: { type: 'object' } }],
    actions: Array.from({ length: actions }, (_, i) => action(`${id}.act${String(i)}`)),
    uses: [],
    listens: [],
    alerts: [],
    automations: [],
  })
  const catalog = {
    portals: [
      portal('big', true, 80),
      portal('dark', false, 2),
      ...Array.from({ length: 30 }, (_, i) => portal(`p${String(i)}`, true, 3)),
    ],
    coreEvents: [],
    automation: AUTOMATION_KINDS,
  } as unknown as Catalog

  it('leaves out a portal that is off and stays within its size, saying what it cut', () => {
    const all = catalogRead(catalog) as { portals: Record<string, unknown> | string[] }
    expect(JSON.stringify(all)).not.toContain('dark')
    expect(JSON.stringify(all).length).toBeLessThanOrEqual(CATALOG_RESULT_CHARS)
    expect(() => catalogRead(catalog, 'dark')).toThrow('No running portal')

    // One portal's read carries the kinds too (#1352), never cut, within its own limit.
    const big = catalogRead(catalog, 'big') as { kinds: unknown; actions: unknown[]; note?: string }
    expect(JSON.stringify(big).length).toBeLessThanOrEqual(CATALOG_PORTAL_CHARS)
    expect(big.kinds).toEqual(AUTOMATION_KINDS)
    expect(big.actions).toHaveLength(80)
    expect(big.note).toContain('Cut to fit')
    // A small portal keeps each action's whole input.
    expect(catalogRead(catalog, 'p1')).toMatchObject({
      actions: [{ name: 'p1.act0', input: { required: ['field0'] } }, {}, {}],
    })
  })

  it("lists a portal's checks apart, with their answer's fields, and one kept back by its name alone (ADR-0088)", () => {
    const check = (name: string) => ({
      ...action(name),
      label: 'The synthetic pet',
      mutates: false,
      may: 'auto' as const,
      check: { hungry: 'boolean', 'meals?': 'number', mood: '"calm" | "wild"' },
    })
    const pets = {
      ...portal('pets', true, 1),
      actions: [action('pets.act0'), check('pets.hungry'), check('pets.asleep')],
    }
    const withChecks = { ...catalog, portals: [pets] } as unknown as Catalog
    // With no portal: which portals have checks to ask.
    expect(catalogRead(withChecks)).toMatchObject({
      portals: { pets: { events: 1, actions: 1, checks: 2 } },
    })
    const kept = 'the owner keeps its kind of data from the AI'
    const read = catalogRead(withChecks, 'pets', {
      lists: {},
      left: {},
      keptChecks: { 'pets.asleep': kept },
    }) as { actions: { name: string }[]; checks: unknown[] }
    expect(read.actions.map((a) => a.name)).toEqual(['pets.act0'])
    expect(read.checks).toEqual([
      {
        name: 'pets.hungry',
        label: 'The synthetic pet',
        may: 'auto',
        description: expect.any(String) as unknown,
        input: expect.objectContaining({ required: ['field0'] }) as unknown,
        answer: { hungry: 'boolean', 'meals?': 'number', mood: '"calm" | "wild"' },
      },
      { name: 'pets.asleep', leftOut: kept },
    ])
  })
})

let ids = 0
const use = (input: unknown): Anthropic.ToolUseBlock => ({
  type: 'tool_use',
  id: `toolu_${String(++ids)}`,
  name: toolName(AUTOMATIONS_ACTION),
  input,
  caller: { type: 'direct' },
})
const save = { action: 'save', title: 'Bell paints twice', spec: bellSpec(2) }

describe('an automation asked for in a chat (#293)', () => {
  // The chat's clock, which a test moves to let a plan run out.
  let at = clock
  const chat = async (replies: FakeReply[]) =>
    await testApp({
      plugins: [zorbulon],
      now: () => at,
      automations: true,
      respond: () => replies.shift() ?? { text: 'Listed.' },
    })

  it('is one item of the desktop chat’s plan, and the plan’s Save makes it', async () => {
    const t = await chat([
      { content: [use(save)] },
      { text: 'It is on the list.' },
      { content: [use(save), use({ action: 'off', n: 1 })] },
      { text: 'Two are on the list.' },
      { content: [use(save)] },
      { text: 'It is on the list again.' },
      { content: [use(save)] },
      { text: 'It is on the list once more.' },
    ])
    at = clock
    const token = (await t.tokens.create('bar', ['commands'])).token
    interface Show {
      title?: string
      whole?: true
      lines: string[]
    }
    const post = async (path: string, body: unknown) =>
      (await (await t.call('POST', `/v1/commands/${path}`, { token, body })).json()) as {
        plan: { id: number; items: { n: number; show: Show }[] }
        results: { n: number; ok: boolean; message: string }[]
        error?: string
      }
    const { plan } = await post('plan', { text: 'When the bell rings, paint the wall twice.' })
    // Core's words for it, from the stored spec (#1351): headed by its title, its parts in words
    // with every value (two specs that differ only in a value read apart), no dry run for an
    // event trigger, and what it needs in the owner's words, with no command line.
    expect(plan.items).toMatchObject([{ n: 1, action: 'assistant.automations' }])
    const show = plan.items[0]?.show
    expect(show?.title).toBe('New automation: Bell paints twice')
    expect(show?.whole).toBe(true)
    const lines = show?.lines ?? []
    expect(lines.slice(0, 2)).toEqual([
      'When: the synthetic bell rings',
      'Then: paint a wall: coats 2',
    ])
    expect(lines.at(-1)).toBe(
      `Saved switched off until you switch on "Runs without asking" for it on the hub's Automations page.`,
    )
    expect(lines.join('\n')).not.toMatch(/Dry run|Next run|masters set|Needs:/)
    // Nothing is saved or asked before the Save.
    expect(await t.automations?.get('core.chat1')).toBeUndefined()
    expect(await t.confirms.pendingForHub()).toEqual([])

    // Cancel saves nothing.
    await post(`plan/${String(plan.id)}/cancel`, {})
    expect(await t.automations?.get('core.chat1')).toBeUndefined()

    // Left out of a Save that keeps another item, it is not made.
    const two = await post('plan', { text: 'Make it, and switch the first one off.' })
    expect(two.plan.items).toHaveLength(2)
    await post(`plan/${String(two.plan.id)}/run`, { keep: [2] })
    expect(await t.automations?.get('core.chat1')).toBeUndefined()

    // A Save pressed after the plan's 30 minutes makes nothing.
    const late = await post('plan', { text: 'When the bell rings, paint the wall twice.' })
    at = new Date(clock.getTime() + 31 * 60_000)
    const expired = await post(`plan/${String(late.plan.id)}/run`, { keep: [1] })
    expect(expired.error).toBe('expired')
    expect(await t.automations?.get('core.chat1')).toBeUndefined()

    // Save makes it, with no second question: off, since its call is still `ask`.
    const again = await post('plan', { text: 'When the bell rings, paint the wall twice.' })
    const { results } = await post(`plan/${String(again.plan.id)}/run`, { keep: [1] })
    expect(results).toMatchObject([{ n: 1, ok: true }])
    expect(results[0]?.message).toContain('Saved, switched off: ')
    expect(results[0]?.message).not.toContain('zorbulon.paint')
    expect(await t.automations?.get('core.chat1')).toMatchObject({ source: 'owner', on: false })
    expect(await t.confirms.pendingForHub()).toEqual([])
  })

  it('is refused in a turn Silas started, and its line leaves the prompt with the tool', async () => {
    const t = await chat([{ content: [use(save)] }, { text: 'Nothing to change.' }])
    const ask = (text: string, started: boolean) =>
      t.assistant.ask('telegram', '1', text, AbortSignal.timeout(5000), { started })
    const result = await ask('Morning brief.', true)
    expect(result.held).toBeUndefined()
    expect(result.confirms).toBeUndefined()
    expect(JSON.stringify(t.fakeAi.requests[1]?.messages)).toContain('never in a turn you started')
    expect(await t.automations?.get('core.chat1')).toBeUndefined()
    expect(await t.confirms.pendingForHub()).toEqual([])

    // The line that says how one is made names the tool, and goes when the tool is off.
    const made = 'something that must happen with no chat open'
    expect(MAKE_AUTOMATION).toContain(made)
    expect(JSON.stringify(t.fakeAi.requests[0]?.system)).toContain(made)
    await t.assistant.store.update({ tools: { [AUTOMATIONS_ACTION]: false } })
    const from = t.fakeAi.requests.length
    await ask('What can you do?', false)
    const system = JSON.stringify(t.fakeAi.requests[from]?.system)
    expect(system).not.toContain(made)
    expect(system).not.toContain(toolName(AUTOMATIONS_ACTION))
    expect(system).not.toContain('the explicit way')
  })

  it('has no call that saves or removes one without the owner’s press', async () => {
    const t = await chat([])
    // One of the owner's own, so a change and a removal have something they could reach.
    const own = await t.automations?.create({
      slug: 'mine',
      title: 'Bell paints once',
      spec: JSON.parse(bellSpec(1)) as unknown,
      source: 'owner',
    })
    const before = (await t.automations?.list())?.length
    const mine = { action: 'save', title: 'Bell paints twice', spec: bellSpec(2) }
    // Every tool Silas has, straight through the plugin host as its loop calls them: every
    // action of the automations tool, and each other tool with nothing and with a save's input.
    const tools = t.host.actions().filter((a) => a.contract.tool)
    expect(tools.map((a) => a.contract.name)).toContain(AUTOMATIONS_ACTION)
    for (const tool of tools) {
      if (tool.contract.name === AUTOMATIONS_ACTION) continue
      for (const input of [{}, mine, { action: 'remove', n: own?.n }]) {
        await t.host.call(tool.contract.name, input).catch(() => undefined)
      }
    }
    for (const input of [
      { action: 'list' },
      { action: 'show', n: 1 },
      { action: 'catalog' },
      { action: 'catalog', portal: 'zorbulon' },
      { action: 'draft', spec: bellSpec(2) },
      mine,
      { ...mine, replaces: own?.n },
      { action: 'remove', n: own?.n },
    ]) {
      expect(await t.host.call(AUTOMATIONS_ACTION, input)).toMatchObject({ ok: true })
    }
    // And Silas's other tools that could: a proposal waits in the inbox, a rule is no automation.
    await t.host.call('assistant.propose', {
      kind: 'automation',
      title: 'Bell paints',
      why: 'Invented.',
      payload: JSON.stringify({
        slug: 'bell',
        title: 'Bell paints',
        spec: JSON.parse(bellSpec(2)) as unknown,
      }),
    })
    await t.host.call('assistant.rules', { action: 'add', text: 'When the bell rings, paint.' })
    const after = await t.automations?.list()
    expect(after).toHaveLength(before ?? -1)
    // The owner's own is as it was: neither replaced nor removed by the asking.
    expect(await t.automations?.get('core.mine')).toMatchObject({
      title: 'Bell paints once',
      spec: { actions: [{ call: 'zorbulon.paint', input: { coats: 1 } }] },
    })
    expect(after?.filter((a) => a.source !== 'default').map((a) => a.id)).toEqual(['core.mine'])
  })
})
