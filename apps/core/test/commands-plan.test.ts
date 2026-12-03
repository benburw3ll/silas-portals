// #975 (ADR-0049): the desktop prompt's plan. One message becomes a list of held calls across
// portals, and nothing is written before the owner's Save. The fake AI client, the real Weight
// and To-do portals, a synthetic portal, and invented words only.
import type Anthropic from '@anthropic-ai/sdk'
import {
  ACTION_DESCRIBE_TIMEOUT_MS,
  defineAction,
  defineManifest,
  defineMaster,
  definePlugin,
  implement,
  SDK_API_VERSION,
} from '@silas/sdk'
import { pino } from 'pino'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import todoPlugin from '../../../plugins/todo/server/index.ts'
import { weightPlugin } from '../../../plugins/weight/server/index.ts'
import type { FakeReply, FakeResponder } from '../src/ai/fake-client.ts'
import { DESKTOP_PLAN_CHAT } from '../src/assistant/actions.ts'
import { PLAN_LINE } from '../src/assistant/prompt.ts'
import { RULE_STALE } from '../src/assistant/rule-change.ts'
import { planPortals } from '../src/assistant/select.ts'
import { heldPayload } from '../src/confirm/held.ts'
import { DONE_LINE, NEVER_LINE, Plans, type Plan } from '../src/confirm/plan.ts'
import { CONFIRM_TTL_MS, ConfirmStore } from '../src/confirm/store.ts'
import { toolName } from '../src/plugins/tools.ts'
import { silentLogger, testApp, type TestApp } from './helpers.ts'

/** What the synthetic portals were asked to do. */
let set: unknown[] = []
let read = 0
let labbed: unknown[] = []

const portal = (id: string, name: string, onSet: (input: unknown) => void) =>
  definePlugin({
    manifest: defineManifest({
      id,
      name,
      version: '0.1.0',
      description: 'An invented portal.',
      apiVersion: SDK_API_VERSION,
      // `wipe` is never Silas's to call; `set` ships as ask, and a test sets it to auto.
      master: defineMaster({ may: { [`${id}.wipe`]: 'never' } }),
    }),
    actions: [
      implement(
        defineAction({
          name: `${id}.status`,
          description: 'How bright the zorbulon is.',
          input: z.object({}),
          output: z.object({ level: z.int() }),
        }),
        () => {
          read++
          return { level: 2 }
        },
      ),
      implement(
        defineAction({
          name: `${id}.set`,
          label: 'Set the glow',
          description: 'Sets how bright the zorbulon is.',
          input: z.object({ level: z.int().min(0).max(9) }),
          output: z.object({ ok: z.boolean() }),
          mutates: true,
        }),
        (input) => {
          onSet(input)
          return { ok: true }
        },
      ),
      implement(
        defineAction({
          name: `${id}.wipe`,
          label: 'Wipe the glow',
          description: 'Forgets every level.',
          input: z.object({}),
          output: z.object({ ok: z.boolean() }),
          mutates: true,
        }),
        () => ({ ok: true }),
      ),
    ],
  })
const zorb = portal('zorb', 'Example Portal', (input) => set.push(input))
const lab = portal('lab', 'Example Lab', (input) => labbed.push(input))

let ids = 0
const use = (action: string, input: unknown = {}): Anthropic.ToolUseBlock => ({
  type: 'tool_use',
  id: `toolu_${String(++ids)}`,
  name: toolName(action),
  input,
  caller: { type: 'direct' },
})
const script =
  (...replies: FakeReply[]): FakeResponder =>
  () =>
    replies.shift() ?? { text: 'Listed.' }

interface PlanAnswer {
  text: string
  usd: number
  model: string | null
  plan: Plan | null
}

async function prompt(t: TestApp) {
  const token = (await t.tokens.create('bar', ['commands'])).token
  const post = (path: string, body: unknown) => t.call('POST', path, { token, body })
  return {
    plan: async (text: string) => {
      const res = await post('/v1/commands/plan', { text })
      expect(res.status).toBe(200)
      return (await res.json()) as PlanAnswer
    },
    run: (id: number, keep: number[]) => post(`/v1/commands/plan/${String(id)}/run`, { keep }),
    cancel: (id: number) => post(`/v1/commands/plan/${String(id)}/cancel`, {}),
  }
}

const count = (t: TestApp, table: string): number =>
  (t.db.sqlite.prepare(`select count(*) as c from ${table}`).get() as { c: number }).c

const texts = (req: Anthropic.MessageCreateParamsNonStreaming): string =>
  JSON.stringify(req.messages)

beforeEach(() => {
  set = []
  read = 0
  labbed = []
})

describe('/v1/commands/plan (#975)', () => {
  it('lists the entries one message asks for across two portals, and saves only what is kept', async () => {
    const lines: string[] = []
    const log = pino({ level: 'debug' }, { write: (s: string) => lines.push(s) })
    const tasks = [{ title: 'Polish the zorbulon' }, { title: 'Feed the blorp' }]
    const t = await testApp({
      plugins: [todoPlugin, weightPlugin()],
      respond: script(
        {
          content: [use('weight.log', { weight: 180.2 }), use('todo.addMany', { tasks })],
        },
        { text: 'Two entries are on the list.' },
      ),
      log,
    })
    const p = await prompt(t)
    const answer = await p.plan('Weighed 180.2. Polish the zorbulon, and feed the blorp.')
    expect(answer.text).toBe('Two entries are on the list.')
    expect(typeof answer.usd).toBe('number')
    expect(answer.plan?.items).toEqual([
      {
        n: 1,
        portal: 'weight',
        portalName: 'Weight',
        action: 'weight.log',
        label: 'Log a weigh-in',
        input: { weight: 180.2 },
        // Weight words the call as a line that says its whole input (#1117).
        line: 'Log 180.2 kg for today',
        covers: true,
      },
      {
        n: 2,
        portal: 'todo',
        portalName: todoPlugin.manifest.name,
        action: 'todo.addMany',
        label: 'Add tasks',
        input: { tasks },
      },
    ])
    // Nothing is written before Save, and nothing went to Telegram.
    expect(count(t, 'weight_entries')).toBe(0)
    expect(count(t, 'todo_tasks')).toBe(0)
    expect(t.fakeTelegram.sent).toEqual([])
    // Claude knew it was planning before its first call, and came in through the desktop.
    const first = t.fakeAi.requests[0]
    if (first === undefined) throw new Error('no AI request')
    expect(texts(first)).toContain(PLAN_LINE.slice(0, 40))
    expect(texts(first)).toContain('via the desktop')

    // Save with one item kept writes that one only, and spends no AI.
    const asked = t.fakeAi.requests.length
    const id = answer.plan?.id ?? 0
    // A number the plan doesn't have refuses the press and leaves the plan standing.
    expect((await p.run(id, [3])).status).toBe(400)
    expect((await p.run(id, [])).status).toBe(400)
    const saved = await p.run(id, [2])
    expect(saved.status).toBe(200)
    expect(await saved.json()).toEqual({ results: [{ n: 2, ok: true, message: DONE_LINE }] })
    expect(count(t, 'todo_tasks')).toBe(2)
    expect(count(t, 'weight_entries')).toBe(0)
    expect(t.fakeAi.requests).toHaveLength(asked)
    // The same plan runs once: again, or cancelled after, answers 409 and writes nothing.
    const again = await p.run(id, [1])
    expect(again.status).toBe(409)
    expect(await again.json()).toMatchObject({ error: 'not_pending' })
    expect((await p.cancel(id)).status).toBe(409)
    expect((await p.run(id + 100, [1])).status).toBe(404)
    expect(count(t, 'weight_entries')).toBe(0)
    // The log holds the plan's id, the actions' names and counts: never the text or an input.
    const logged = lines.join('\n')
    expect(logged).toContain('"actions":["todo.addMany"]')
    expect(logged).not.toContain('zorbulon')
    expect(logged).not.toContain('blorp')
    expect(logged).not.toContain('180.2')
  })

  it('holds an auto write, never offers a never one, and runs a read', async () => {
    const t = await testApp({
      plugins: [zorb],
      respond: script(
        { content: [use('zorb.status'), use('zorb.set', { level: 3 })] },
        // Asked for again, it is still on the list once.
        { content: [use('zorb.set', { level: 3 }), use('zorb.wipe')] },
        { text: 'One change is on the list.' },
      ),
    })
    // The owner lets this write run without asking; from the prompt it is held all the same.
    await t.masters.update(zorb, { may: { 'zorb.set': 'auto' } })
    expect(await t.assistant.may('zorb.set')).toBe('auto')
    const p = await prompt(t)
    const answer = await p.plan('Glow at three.')
    const offered = (t.fakeAi.requests[0]?.tools ?? []).map((tool) =>
      'name' in tool ? tool.name : '',
    )
    expect(offered).toContain(toolName('zorb.set'))
    expect(offered).not.toContain(toolName('zorb.wipe'))
    expect(read).toBe(1)
    expect(set).toEqual([])
    expect(answer.plan?.items).toMatchObject([
      { n: 1, portalName: 'Example Portal', action: 'zorb.set', input: { level: 3 } },
    ])
    // A turn that holds nothing leaves the list as it stands (#999).
    expect((await p.plan('How bright is it?')).plan?.items).toHaveLength(1)
    // Cancel ends it: a Save after it runs nothing.
    const id = answer.plan?.id ?? 0
    expect(await (await p.cancel(id)).json()).toEqual({ cancelled: true })
    expect((await p.run(id, [1])).status).toBe(409)
    expect(set).toEqual([])
    // With nothing waiting, a turn that holds nothing has no plan.
    expect((await p.plan('And now?')).plan).toBeNull()
  })

  it('answers 409 for a plan past its time, and writes nothing', async () => {
    const clock = { ms: Date.UTC(2030, 0, 1, 9, 40) }
    const t = await testApp({
      plugins: [zorb],
      now: () => new Date(clock.ms),
      respond: script({ content: [use('zorb.set', { level: 4 })] }, { text: 'Listed.' }),
    })
    const p = await prompt(t)
    const { plan } = await p.plan('Glow at four.')
    expect(plan?.expires).toBe(new Date(clock.ms + CONFIRM_TTL_MS).toISOString())
    clock.ms += CONFIRM_TTL_MS + 1
    const late = await p.run(plan?.id ?? 0, [1])
    expect(late.status).toBe(409)
    expect(await late.json()).toMatchObject({ error: 'expired' })
    expect((await p.cancel(plan?.id ?? 0)).status).toBe(409)
    expect(set).toEqual([])
  })

  it('names the portals the turn is reading while it runs, and only their names (#1070)', async () => {
    let progress = (): Promise<unknown> => Promise.resolve(null)
    let during: unknown = null
    const replies: FakeReply[] = [
      { content: [use('zorb.status'), use('zorb.set', { level: 7 })] },
      { text: 'The zorbulon glows at two; seven is on the list.' },
    ]
    const t = await testApp({
      plugins: [zorb],
      // The second round is asked once the tools have run: the row asks then, as it polls.
      respond: async () => {
        if (replies.length === 1) during = await progress()
        return replies.shift() ?? { text: 'Listed.' }
      },
    })
    const token = (await t.tokens.create('bar', ['commands'])).token
    progress = async (): Promise<unknown> =>
      (await t.call('GET', '/v1/commands/plan/progress', { token })).json()
    const p = await prompt(t)
    expect(await progress()).toEqual({ running: false, portals: [] })
    const answer = await p.plan('Glow at seven.')
    expect(during).toEqual({ running: true, portals: ['Example Portal'] })
    // No word of the answer, no tool input and no result came out with it.
    const said = JSON.stringify(during)
    for (const leak of ['glows', 'seven', '7', 'level', '2']) expect(said).not.toContain(leak)
    // The answer is as it was, and the turn's progress is gone once it ends.
    expect(answer.text).toBe('The zorbulon glows at two; seven is on the list.')
    expect(answer.plan?.items).toMatchObject([{ action: 'zorb.set', input: { level: 7 } }])
    expect(await progress()).toEqual({ running: false, portals: [] })
  })

  it('keeps the desktop chat apart from the hub chat', async () => {
    const t = await testApp({ plugins: [zorb], respond: () => ({ text: 'Noted.' }) })
    const p = await prompt(t)
    await p.plan('The zorbulon hummed all morning.')
    const hub = await t.host.call('assistant.ask', { text: 'What did I say earlier?' })
    expect(hub.ok).toBe(true)
    const asHub = t.fakeAi.requests.at(-1)
    if (asHub === undefined) throw new Error('no AI request')
    expect(texts(asHub)).not.toContain('hummed all morning')
    // The desktop's next turn has its own earlier message, and not the hub's.
    await p.plan('And then it stopped.')
    const asDesktop = t.fakeAi.requests.at(-1)
    if (asDesktop === undefined) throw new Error('no AI request')
    expect(texts(asDesktop)).toContain('hummed all morning')
    expect(texts(asDesktop)).not.toContain('What did I say earlier?')
  })

  it("answers a switched-off portal's own line for its item, and still runs the others", async () => {
    // The plan was made while the portal was on; by Save it is switched off in this home.
    const t = await testApp({ plugins: [lab], off: [zorb] })
    const { plan } = await t.plans.add(DESKTOP_PLAN_CHAT, [
      { tool: 'zorb_set', action: 'zorb.set', label: 'Set the glow', input: { level: 5 } },
      { tool: 'lab_set', action: 'lab.set', label: 'Set the glow', input: { level: 6 } },
    ])
    const p = await prompt(t)
    const res = await p.run(plan?.id ?? 0, [1, 2])
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      results: [
        {
          n: 1,
          ok: false,
          message: expect.stringContaining('Example Portal portal is off') as unknown,
        },
        { n: 2, ok: true, message: DONE_LINE },
      ],
    })
    expect(set).toEqual([])
    expect(labbed).toEqual([{ level: 6 }])
  })

  it('checks may again at Save, and counts the owner’s Save and Cancel per action', async () => {
    const t = await testApp({ plugins: [zorb, lab] })
    const answered = vi.fn(() => Promise.resolve())
    const noted = vi.fn(() => Promise.resolve())
    const plans = new Plans({
      db: t.db,
      host: t.host,
      // The owner set one of them to Never after the plan was made.
      may: (action) => Promise.resolve(action === 'zorb.set' ? 'never' : 'ask'),
      portalName: (id) => id,
      log: silentLogger(),
      trust: { answered },
      noted,
    })
    const held = [
      { tool: 'zorb_set', action: 'zorb.set', label: 'Set the glow', input: { level: 1 } },
      { tool: 'lab_set', action: 'lab.set', label: 'Set the lab', input: { level: 2 } },
      { tool: 'lab_set', action: 'lab.set', label: 'Set the lab', input: { level: 99 } },
    ]
    const { plan } = await plans.add(DESKTOP_PLAN_CHAT, held)
    const results = await plans.run(plan?.id ?? 0, [1, 2, 3], AbortSignal.timeout(5000))
    expect(results).toEqual([
      { n: 1, ok: false, message: NEVER_LINE },
      { n: 2, ok: true, message: DONE_LINE },
      // The contract is checked again as it runs.
      { n: 3, ok: false, message: expect.stringContaining('invalid_input') as unknown },
    ])
    expect(set).toEqual([])
    expect(labbed).toEqual([{ level: 2 }])
    expect(answered).toHaveBeenCalledWith(['lab.set'], 'ok')
    // What chat memory is told: labels and outcomes, in core's words, never an input.
    expect(noted).toHaveBeenCalledWith(DESKTOP_PLAN_CHAT, 'saved', [
      'Set the glow: not run, the owner set it to Never',
      'Set the lab: saved',
      'Set the lab: failed (invalid_input)',
    ])
    const { plan: other } = await plans.add(DESKTOP_PLAN_CHAT, held.slice(0, 2))
    await plans.cancel(other?.id ?? 0)
    expect(answered).toHaveBeenLastCalledWith(['zorb.set', 'lab.set'], 'cancel')
    // The chat's memory hears of a Cancel too: labels only, so nothing is offered again.
    expect(noted).toHaveBeenLastCalledWith(DESKTOP_PLAN_CHAT, 'cancelled', [
      'Set the glow',
      'Set the lab',
    ])
  })

  it('never presses a question that is not a plan', async () => {
    const t = await testApp({ plugins: [zorb] })
    // An old message's held call (#86), as Telegram asks it: only its own Run may run it.
    const store = new ConfirmStore(t.db)
    const id = await store.create(
      'held',
      heldPayload([
        { tool: 'zorb_set', action: 'zorb.set', label: 'Set the glow', input: { level: 3 } },
      ]),
      new Date(),
    )
    const p = await prompt(t)
    for (const res of [await p.run(id, [1]), await p.cancel(id)]) {
      expect(res.status).toBe(404)
      expect(await res.json()).toMatchObject({ error: 'unknown_plan' })
    }
    expect(set).toEqual([])
    expect((await store.byId(id))?.state).toBe('pending')
  })

  it('runs the lists of the rules and the automations, and holds only a change (#989)', async () => {
    const t = await testApp({
      plugins: [zorb],
      respond: script(
        { content: [use('assistant.automations', { action: 'list' })] },
        { text: 'None yet.' },
        {
          content: [
            use('assistant.rules', { action: 'list' }),
            use('assistant.automations', { action: 'list' }),
            use('assistant.rules', { action: 'add', text: 'Keep the blorp fed.' }),
          ],
        },
        { text: 'One rule is on the list.' },
      ),
    })
    await t.host.call('assistant.rules', { action: 'add', text: 'Keep the zorbulon dim.' })
    const p = await prompt(t)
    // A turn that only asks is an answer, with no plan to save.
    expect((await p.plan('What automations do I have?')).plan).toBeNull()
    const from = t.fakeAi.requests.length
    const { plan } = await p.plan('What rules do you follow? Also keep the blorp fed.')
    // Silas got both lists in the turn, and only the new rule waits.
    const results = t.fakeAi.requests[from + 1]?.messages.at(-1)
      ?.content as Anthropic.ToolResultBlockParam[]
    expect(results[0]?.content as string).toContain('Keep the zorbulon dim.')
    expect(JSON.parse(results[1]?.content as string)).not.toHaveProperty('held')
    expect(JSON.parse(results[2]?.content as string)).toMatchObject({ held: true })
    expect(plan?.items).toMatchObject([
      { n: 1, action: 'assistant.rules', input: { action: 'add', text: 'Keep the blorp fed.' } },
    ])
    expect(JSON.stringify(t.assistant.store.get().rules)).not.toContain('Keep the blorp fed.')
  })

  /** A test app with one invented rule, and the number the list gives it. */
  async function withRule(replies: FakeReply[]) {
    const t = await testApp({
      plugins: [zorb],
      respond: () => replies.shift() ?? { text: 'Listed.' },
    })
    await t.host.call('assistant.rules', { action: 'add', text: 'Keep the zorbulon dim.' })
    const rules = t.assistant.store.get().rules
    const rule = rules.find((r) => r.text === 'Keep the zorbulon dim.')
    return { t, id: rule?.id ?? '', n: rules.findIndex((r) => r === rule) + 1 }
  }

  it('changes a rule on the plan’s Save, with no second question (#1054)', async () => {
    const replies: FakeReply[] = []
    const { t, n } = await withRule(replies)
    replies.push(
      {
        content: [
          use('assistant.rules', {
            action: 'edit',
            id: String(n),
            text: 'Keep the zorbulon bright.',
          }),
        ],
      },
      { text: 'One change is on the list.' },
    )
    const p = await prompt(t)
    const { plan } = await p.plan('Change the rule about the zorbulon.')
    // The item says what the rule is and what it becomes, in core's words.
    expect(plan?.items).toMatchObject([
      {
        n: 1,
        action: 'assistant.rules',
        show: {
          lines: [`Change rule ${String(n)}: Keep the zorbulon dim. → Keep the zorbulon bright.`],
        },
      },
    ])
    expect(JSON.stringify(t.assistant.store.get().rules)).not.toContain('bright')
    const res = await p.run(plan?.id ?? 0, [1])
    expect(await res.json()).toEqual({
      results: [{ n: 1, ok: true, message: `Rule ${String(n)} changed.` }],
    })
    expect(JSON.stringify(t.assistant.store.get().rules)).toContain('Keep the zorbulon bright.')
    // The Save was the owner's one OK: no question waits on another door.
    expect(await t.confirms.pendingForHub()).toEqual([])
  })

  it('leaves a rule that changed since the list was made, and says why (#1054)', async () => {
    const replies: FakeReply[] = []
    const { t, id, n } = await withRule(replies)
    replies.push(
      { content: [use('assistant.rules', { action: 'remove', id: String(n) })] },
      { text: 'One change is on the list.' },
    )
    const p = await prompt(t)
    const { plan } = await p.plan('Drop the rule about the zorbulon.')
    await t.assistant.store.editRule(id, 'Keep the zorbulon off.')
    const res = await p.run(plan?.id ?? 0, [1])
    expect(await res.json()).toEqual({ results: [{ n: 1, ok: false, message: RULE_STALE }] })
    expect(JSON.stringify(t.assistant.store.get().rules)).toContain('Keep the zorbulon off.')
  })

  it('says what an item changes when its input is only an id (#992)', async () => {
    // A portal whose `describe` fails: its item is listed all the same, with no line.
    const broken = definePlugin({
      manifest: defineManifest({
        id: 'glim',
        name: 'Example Glim',
        version: '0.1.0',
        description: 'An invented portal.',
        apiVersion: SDK_API_VERSION,
      }),
      actions: [
        implement(
          defineAction({
            name: 'glim.dim',
            label: 'Dim a glim',
            description: 'Dims one glim.',
            input: z.object({ id: z.string() }),
            output: z.object({ ok: z.boolean() }),
            mutates: true,
          }),
          () => ({ ok: true }),
          {
            describe: () => {
              throw new Error('no glim to read')
            },
          },
        ),
        implement(
          defineAction({
            name: 'glim.slow',
            label: 'Slow a glim',
            description: 'Slows one glim.',
            input: z.object({ id: z.string() }),
            output: z.object({ ok: z.boolean() }),
            mutates: true,
          }),
          () => ({ ok: true }),
          // Never answers: core stops waiting at its time limit.
          { describe: () => new Promise<string>(() => undefined) },
        ),
      ],
    })
    const replies: FakeReply[] = []
    const t = await testApp({
      plugins: [todoPlugin, broken],
      respond: () => replies.shift() ?? { text: 'Listed.' },
    })
    const added = await t.host.call('todo.add', { title: 'Feed the blorp' })
    const id = (added as { output: { id: string } }).output.id
    replies.push(
      { content: [use('todo.remove', { id }), use('glim.dim', { id: 'g1' })] },
      { text: 'Two changes are on the list.' },
    )
    const { plan } = await (await prompt(t)).plan('Drop the blorp task and dim the glim.')
    expect(plan?.items).toMatchObject([
      { n: 1, action: 'todo.remove', line: 'Feed the blorp', input: { id } },
      { n: 2, action: 'glim.dim', input: { id: 'g1' } },
    ])
    expect(plan?.items[1]).not.toHaveProperty('line')
    // One that passes its time limit is left out the same way, and nothing ran.
    const t0 = Date.now()
    expect(await t.host.describe('glim.slow', { id: 'g1' })).toBeNull()
    expect(Date.now() - t0).toBeGreaterThanOrEqual(ACTION_DESCRIBE_TIMEOUT_MS - 100)
    expect(await t.host.describe('todo.remove', { id })).toBe('Feed the blorp')
    expect(await t.host.describe('todo.add', { title: 'No describe here' })).toBeNull()
  })
})

describe('planPortals (#975)', () => {
  const info = (id: string, tools: number) => ({
    id,
    name: id.toUpperCase(),
    about: 'an invented portal',
    keywords: [] as string[],
    tools,
  })
  const portals = [info('alpha', 8), info('beta', 8), info('gamma', 8)]
  const base = { portals, terms: new Map<string, string[]>(), ownTools: 4 }

  it('carries every portal in the plugins’ order while the strict tools hold them', () => {
    const { picked, left } = planPortals({ ...base, text: 'gamma glows', strictTools: 40 })
    expect(picked).toMatchObject({ ids: ['alpha', 'beta', 'gamma'], all: false, reason: 'plan' })
    expect(picked.named).toEqual(['gamma'])
    expect(left).toEqual([])
  })

  it('puts the portals the message names first past the strict tools, and leaves out past the most', () => {
    const { picked } = planPortals({ ...base, text: 'gamma glows', strictTools: 20 })
    expect(picked.ids).toEqual(['gamma', 'alpha', 'beta'])
    const capped = planPortals({ ...base, text: 'gamma glows', strictTools: 20, maxTools: 20 })
    expect(capped.picked.ids).toEqual(['gamma', 'alpha'])
    expect(capped.left).toEqual(['beta'])
    // A portal the message names goes even past the most.
    const named = planPortals({ ...base, text: 'alpha beta gamma', strictTools: 20, maxTools: 12 })
    expect(named.picked.ids).toEqual(['alpha', 'beta', 'gamma'])
    expect(named.left).toEqual([])
  })

  it('keeps the plugins’ order when no tool is sent strict (#1387), counting the named first', () => {
    const { picked } = planPortals({ ...base, text: 'gamma glows', strictTools: 0 })
    expect(picked.ids).toEqual(['alpha', 'beta', 'gamma'])
    // The named portal's tools are counted before the others', so the most still holds.
    const capped = planPortals({ ...base, text: 'gamma glows', strictTools: 0, maxTools: 20 })
    expect(capped.picked.ids).toEqual(['alpha', 'gamma'])
    expect(capped.left).toEqual(['beta'])
  })
})
