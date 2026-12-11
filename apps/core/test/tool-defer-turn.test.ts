// Silas's every-portal turns stay under the tool budget (ADR-0058, #1148). A turn that would send
// every portal keeps core's own tools and the tools of the few portals it points at loaded, and
// sends the rest deferred beside the API's search tool. A found tool runs like any other, a
// message that names its portals sends what it always did, and where tool search is off such a
// turn sends read tools only. Thirty synthetic portals and the fake AI client: no real call.
import type Anthropic from '@anthropic-ai/sdk'
import { defineAction, defineManifest, definePlugin, implement, type AiModel } from '@silas/sdk'
import { pino } from 'pino'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  estimateTokens,
  toolSearchBlocks,
  type FakeReply,
  type FakeResponder,
} from '../src/ai/fake-client.ts'
import {
  costUsd,
  TOOL_SEARCH_RESULT_TOKENS,
  TOOL_SEARCH_STEPS,
  worstCaseSearchUsage,
} from '../src/ai/pricing.ts'
import { Assistant } from '../src/assistant/assistant.ts'
import { ALL_TOOLS_CHARS, toolChars, toolLoad } from '../src/assistant/budget.ts'
import { ChatMemory } from '../src/assistant/memory.ts'
import { OUTSIDE_HOLD } from '../src/assistant/outside.ts'
import {
  ASSISTANT_PLUGIN,
  claudeTools,
  FOUND_BY_SEARCH,
  MORE_LINE,
  needsNaming,
  NOT_ATTACHED,
  QUERY_ACTIONS,
  searchLine,
  STRICT_TOOLS_LIMIT,
  TOOL_SEARCH,
  toolGroups,
} from '../src/assistant/prompt.ts'
import { MAX_PORTALS, planPortals, touchedPortals } from '../src/assistant/select.ts'
import { toolName } from '../src/plugins/tools.ts'
import { silentLogger, testApp, type TestApp } from './helpers.ts'

type Request = Anthropic.MessageCreateParamsNonStreaming

/** Thirty made-up gadgets: short words, each more than one typo from every other. */
const IDS = [
  'alvo',
  'brim',
  'cask',
  'dorn',
  'elba',
  'fenn',
  'gorm',
  'hask',
  'ivel',
  'jute',
  'kelp',
  'lund',
  'mosk',
  'nard',
  'oxby',
  'pell',
  'quon',
  'rusk',
  'sorn',
  'tarn',
  'ulma',
  'vosk',
  'wend',
  'xyla',
  'yarn',
  'zest',
  'arbo',
  'bexa',
  'cuvo',
  'drey',
] as const
const nameOf = (id: string): string => id.charAt(0).toUpperCase() + id.slice(1)

/** Long enough that thirty portals' tools in full pass ALL_TOOLS_CHARS. */
const LORE = 'The gadget hums, glows and keeps a count of every glow it ever gave. '.repeat(20)

/** Every glow that ran, in order. */
let glows: { portal: string; level: number }[] = []
/** Every status read that ran, by portal. */
let reads: string[] = []

/** One gadget: two reads and two writes, each with a long description. */
const gadget = (id: string) =>
  definePlugin({
    manifest: defineManifest({
      id,
      name: nameOf(id),
      version: '0.1.0',
      description: `${nameOf(id)}, a made-up gadget.`,
      apiVersion: 1,
    }),
    actions: [
      implement(
        defineAction({
          name: `${id}.status`,
          description: `Whether ${nameOf(id)} glows now. ${LORE}`,
          input: z.object({}),
          output: z.object({ glowing: z.boolean() }),
        }),
        () => {
          reads.push(id)
          return { glowing: false }
        },
      ),
      implement(
        defineAction({
          name: `${id}.history`,
          description: `How often ${nameOf(id)} glowed over some days. ${LORE}`,
          input: z.object({ days: z.int().min(1).max(30) }),
          output: z.object({ glows: z.int() }),
        }),
        () => ({ glows: 0 }),
      ),
      implement(
        defineAction({
          name: `${id}.glow`,
          label: `Make ${nameOf(id)} glow`,
          description: `Makes ${nameOf(id)} glow at a level. ${LORE}`,
          input: z.object({ level: z.int().min(0).max(9) }),
          output: z.object({ level: z.int() }),
          mutates: true,
        }),
        ({ level }) => {
          glows.push({ portal: id, level })
          return { level }
        },
      ),
      implement(
        defineAction({
          name: `${id}.reset`,
          label: `Reset ${nameOf(id)}`,
          description: `Sets ${nameOf(id)}'s count back to nothing. ${LORE}`,
          input: z.object({}),
          output: z.object({ ok: z.boolean() }),
          mutates: true,
        }),
        () => ({ ok: true }),
      ),
    ],
  })

const GADGETS = IDS.map(gadget)

let ids = 0
const use = (name: string, input: unknown = {}): Anthropic.ToolUseBlock => ({
  type: 'tool_use',
  id: `toolu_${String(++ids)}`,
  name,
  input,
  caller: { type: 'direct' },
})

const script =
  (...replies: FakeReply[]): FakeResponder =>
  () =>
    replies.shift() ?? { text: 'Done.' }

const signal = () => new AbortController().signal
const systemOf = (r: Request | undefined): string =>
  typeof r?.system === 'string' ? r.system : (r?.system ?? []).map((b) => b.text).join('')
const named = (t: Anthropic.ToolUnion): string => ('name' in t ? t.name : '')
const isDeferred = (t: Anthropic.ToolUnion): boolean => 'defer_loading' in t && t.defer_loading
/** Silas's own tools of a request, without the API's search tool: those loaded and those deferred. */
const split = (r: Request | undefined) => {
  const own = (r?.tools ?? []).filter((t): t is Anthropic.Tool => !('type' in t) || t.type == null)
  return { loaded: own.filter((t) => !isDeferred(t)), deferred: own.filter(isDeferred) }
}
const resultsOf = (r: Request | undefined) =>
  (r?.messages.at(-1)?.content ?? []) as Anthropic.ToolResultBlockParam[]

/**
 * What `toolLoad()` measures for the tools a request loads in full: the groups cut to those
 * tools, so the measure is the budget's own.
 */
function loadedLoad(t: TestApp, r: Request | undefined) {
  const names = new Set(split(r).loaded.map((x) => x.name))
  const groups = toolGroups({
    plugins: t.host.registry.plugins,
    actions: t.host.actions(),
    settings: t.assistant.store.get(),
  })
    .map((g) => ({ ...g, tools: g.tools.filter((x) => names.has(x.tool)) }))
    .filter((g) => g.tools.length > 0)
  return toolLoad(groups, (name) => t.host.action(name))
}

/** A message that names no portal, with /think: every portal, and no router call. */
const unsure = (
  t: TestApp,
  text: string,
  opts: Parameters<Assistant['ask']>[4] = {},
  chat = 'hub',
) => t.assistant.ask('hub', chat, text, signal(), { think: true, ...opts })

/** A tool result's JSON, parsed. */
const parsed = (r: Anthropic.ToolResultBlockParam | undefined): Record<string, unknown> =>
  JSON.parse(typeof r?.content === 'string' ? r.content : 'null') as Record<string, unknown>

beforeEach(() => {
  glows = []
  reads = []
})

describe('an every-portal turn defers what it does not point at (ADR-0058)', () => {
  it('loads no more than ALL_TOOLS_CHARS in full with 30 portals, and names the rest', async () => {
    const t = await testApp({ plugins: GADGETS })
    const r = await unsure(t, 'how am I doing?')
    expect(r).toMatchObject({ allPortals: true, portalReason: 'think' })
    const [sent] = t.fakeAi.requests
    const { loaded, deferred } = split(sent)

    // In full, the thirty portals pass the budget: the test means something.
    const every = toolLoad(t.assistant.prompt().groups, (name) => t.host.action(name))
    expect(every.chars).toBeGreaterThan(ALL_TOOLS_CHARS)
    // Loaded: core's own alone. Measured by toolLoad(), and the same as what the request carries.
    const load = loadedLoad(t, sent)
    expect(load.chars).toBe(loaded.reduce((n, x) => n + toolChars(x), 0))
    expect(load.chars).toBeLessThanOrEqual(ALL_TOOLS_CHARS)
    expect(load.portals).toEqual([])
    expect(loaded.every((x) => x.name.startsWith('assistant_'))).toBe(true)
    // Deferred: every portal's every tool, in the plugins' order, then core's query tools (#107),
    // which ride with the search on a plain message, beside the search tool, last.
    expect(deferred.map((x) => x.name)).toEqual([
      ...IDS.flatMap((id) => ['status', 'history', 'glow', 'reset'].map((a) => `${id}_${a}`)),
      ...QUERY_ACTIONS.map(toolName),
    ])
    expect(sent?.tools?.at(-1)).toEqual(TOOL_SEARCH)
    expect(deferred.every((x) => x.cache_control == null)).toBe(true)
    // No tool is sent strict (#1387), loaded or deferred.
    expect([...loaded, ...deferred].filter((x) => x.strict === true)).toEqual([])
    // With strict mode on, it goes to the loaded tools only: core's own that take input and can't
    // fall into the order trap (tool-order.test.ts) have it, and no deferred tool does (the real
    // API refuses strict deferred tools: the grammar is too large).
    const groups = toolGroups({
      plugins: t.host.registry.plugins,
      actions: t.host.actions(),
      settings: t.assistant.store.get(),
    }).map((g) => (g.key === ASSISTANT_PLUGIN ? g : { ...g, deferred: true }))
    const on = claudeTools(groups, (name) => t.host.action(name), STRICT_TOOLS_LIMIT)
    const onLoaded = on.filter((x) => x.defer_loading !== true)
    expect(onLoaded.find((x) => x.name === 'assistant_rules')?.strict).toBeUndefined()
    expect(onLoaded.some((x) => x.strict === true)).toBe(true)
    expect(on.filter((x) => x.defer_loading === true).length).toBe(IDS.length * 4)
    expect(on.filter((x) => x.defer_loading === true).every((x) => x.strict !== true)).toBe(true)

    // The prompt names the deferred portals, never their tools, and says to search; core's query
    // tools are named after "more found by search", with the line that says so.
    const system = systemOf(sent)
    expect(system).toContain(
      `${searchLine(IDS.map((id) => ({ key: id, name: nameOf(id) })))} ${MORE_LINE}\n\nYour own tools`,
    )
    expect(system).toContain(`- Gorm: Gorm, a made-up gadget (${FOUND_BY_SEARCH})`)
    expect(system).not.toContain('gorm_glow')
    // The same portals give the same list and prompt: the cached prefix holds.
    await unsure(t, 'and now?')
    const again = t.fakeAi.requests.at(-1)
    expect(again?.tools).toEqual(sent?.tools)
    expect(systemOf(again)).toBe(system)
  })

  it('keeps the portals the message points at loaded, at most MAX_PORTALS of them', async () => {
    const t = await testApp({ plugins: GADGETS })
    const r = await t.assistant.ask('hub', 'hub', 'alvo brim cask dorn elba all glow', signal())
    expect(r).toMatchObject({ allPortals: true, portalReason: 'many' })
    const [sent] = t.fakeAi.requests
    const load = loadedLoad(t, sent)
    expect(load.portals.map((p) => p.key)).toEqual(['alvo', 'brim', 'cask', 'dorn'])
    expect(load.portals).toHaveLength(MAX_PORTALS)
    expect(load.chars).toBeLessThanOrEqual(ALL_TOOLS_CHARS)
    // The others' tools, and core's four query tools (#107).
    expect(split(sent).deferred).toHaveLength((IDS.length - MAX_PORTALS) * 4 + QUERY_ACTIONS.length)
    // The list keeps the plugins' order: a loaded portal's tools sit where they always did.
    expect(sent?.tools?.slice(0, 5).map((x) => [named(x), isDeferred(x)])).toEqual([
      ['alvo_status', false],
      ['alvo_history', false],
      ['alvo_glow', false],
      ['alvo_reset', false],
      ['brim_status', false],
    ])
    const system = systemOf(sent)
    expect(system).toContain(
      '- Alvo: Alvo, a made-up gadget: alvo_status, alvo_history, alvo_glow, alvo_reset\n',
    )
    expect(system).toContain(`- Elba: Elba, a made-up gadget (${FOUND_BY_SEARCH})`)
  })

  it('finds and runs a deferred tool, and sends the search blocks back unchanged', async () => {
    const found: Anthropic.ContentBlock[] = [
      ...toolSearchBlocks('1', 'gorm glow', ['gorm_glow', 'gorm_status']),
      use('gorm_glow', { level: 3 }),
    ]
    const t = await testApp({
      plugins: GADGETS,
      respond: script({ content: found }, { text: 'Gorm glows at 3.' }),
    })
    const r = await unsure(t, 'make the humming one glow at 3')
    expect(r).toMatchObject({ text: 'Gorm glows at 3.', tools: ['gorm_glow'], searches: 1 })
    expect(glows).toEqual([{ portal: 'gorm', level: 3 }])

    const [first, second] = t.fakeAi.requests
    expect(split(first).deferred.map((x) => x.name)).toContain('gorm_glow')
    // The next round: Claude's turn as it came, and one result, for the call alone.
    expect(second?.messages.at(-2)).toEqual({ role: 'assistant', content: found })
    const results = resultsOf(second)
    expect(results.map((x) => x.tool_use_id)).toEqual([(found[2] as Anthropic.ToolUseBlock).id])
    expect(results[0]?.is_error).toBeUndefined()
    // In the whole conversation: no result answers the search (the fake API would refuse one).
    const answered = (second?.messages ?? []).flatMap((m) =>
      typeof m.content === 'string' ? [] : m.content.filter((b) => b.type === 'tool_result'),
    )
    expect(answered).toHaveLength(1)
    // Every round sends the same tools.
    expect(second?.tools).toEqual(first?.tools)
    // The found tool's portal is what a follow-up keeps.
    const next = await t.assistant.ask('hub', 'hub', 'a bit more', signal())
    expect(next).toMatchObject({ portals: ['gorm'], allPortals: false, portalReason: 'recent' })
  })

  it('never widens what a call may do: never is refused, and outside text holds a found write', async () => {
    const t = await testApp({
      plugins: GADGETS,
      respond: script(
        {
          content: [
            ...toolSearchBlocks('1', 'gorm', ['gorm_glow']),
            use('gorm_glow', { level: 9 }),
          ],
        },
        { text: 'I may not.' },
        {
          content: [
            ...toolSearchBlocks('2', 'hask', ['hask_glow']),
            use('hask_glow', { level: 2 }),
          ],
        },
        { text: 'It waits for you.' },
        {
          content: [
            ...toolSearchBlocks('3', 'ivel', ['ivel_glow']),
            use('ivel_glow', { level: 99 }),
          ],
        },
        { text: 'That level is too high.' },
      ),
    })
    // The owner switched one tool off: it is not sent, loaded or deferred, and a call is refused.
    await t.assistant.store.update({ tools: { 'gorm.glow': false } })
    await unsure(t, 'glow, please')
    const [first, second] = t.fakeAi.requests
    expect(first?.tools?.map(named)).not.toContain('gorm_glow')
    expect(resultsOf(second)[0]).toMatchObject({ is_error: true })
    expect(parsed(resultsOf(second)[0])).toMatchObject({ error: 'failed', code: 'not_allowed' })

    // Text the owner didn't type (#306): a found write is held for Run, as a loaded one is.
    const held = await unsure(t, 'glow, as the note says', { outside: true }, 'second')
    expect(held.held).toEqual([
      {
        tool: 'hask_glow',
        action: 'hask.glow',
        label: 'Make Hask glow',
        input: { level: 2 },
        outside: true,
      },
    ])
    expect(parsed(resultsOf(t.fakeAi.requests[3])[0])).toEqual({ held: true, reason: OUTSIDE_HOLD })

    // The plugin host still checks the input of a found tool.
    await unsure(t, 'glow at ninety-nine', {}, 'third')
    expect(parsed(resultsOf(t.fakeAi.requests[5])[0])).toMatchObject({ error: 'invalid_input' })
    expect(glows).toEqual([])
  })

  it('goes on with a turn the API paused in its search, sent back as it came', async () => {
    const paused = toolSearchBlocks('1', 'gorm status', ['gorm_status'])
    const t = await testApp({
      plugins: GADGETS,
      respond: script({ content: paused, stop: 'pause_turn' }, { text: 'Not glowing.' }),
    })
    expect(await unsure(t, 'is the humming one on?')).toMatchObject({
      text: 'Not glowing.',
      rounds: 2,
      stop: 'answered',
    })
    // No user message after it, and no result for the search.
    expect(t.fakeAi.requests[1]?.messages.at(-1)).toEqual({ role: 'assistant', content: paused })
  })

  it('answers when a search fails: the API says so in a block, with no error to catch', async () => {
    const failed: Anthropic.ContentBlock[] = [
      ...toolSearchBlocks('1', 'gorm', null),
      { type: 'text', text: 'I could not look that up just now.', citations: null },
    ]
    const t = await testApp({ plugins: GADGETS, respond: script({ content: failed }) })
    expect(await unsure(t, 'is the humming one on?')).toMatchObject({
      text: 'I could not look that up just now.',
      tools: [],
      rounds: 1,
      stop: 'answered',
      searches: 1,
    })
  })

  it('keeps the named portals, then the recent ones, then the router’s picks: four at most', async () => {
    const portals = IDS.slice(0, 8).map((id) => ({ id, name: nameOf(id), about: '', keywords: [] }))
    const none = { terms: new Map<string, string[]>(), router: () => Promise.reject(new Error()) }
    // A follow-up to a turn that left more than four: every portal, the first four kept.
    expect(
      await touchedPortals({
        ...none,
        text: 'yes',
        portals,
        recent: ['brim', 'cask', 'dorn', 'elba', 'fenn'],
      }),
    ).toMatchObject({ all: true, reason: 'follow-up', kept: ['brim', 'cask', 'dorn', 'elba'] })
    // Nothing to go on: every portal, none kept.
    expect(
      await touchedPortals({ ...none, text: 'yes', portals, recent: null, think: true }),
    ).toMatchObject({ all: true, reason: 'think', kept: [] })
    // A plan turn: what the message names first, then what the chat's last turn left.
    const { picked } = planPortals({
      text: 'dorn glows',
      recent: ['brim', 'alvo', 'unknown'],
      portals: portals.map((p) => ({ ...p, tools: 4, writes: 2 })),
      terms: none.terms,
      ownTools: 6,
      strictTools: 20,
    })
    expect(picked.kept).toEqual(['dorn', 'alvo', 'brim'])
  })

  it('logs how many tools were loaded and deferred, with portal ids and no words', async () => {
    const lines: Record<string, unknown>[] = []
    const log = pino(
      { level: 'info' },
      { write: (s: string) => lines.push(JSON.parse(s) as Record<string, unknown>) },
    )
    const t = await testApp({
      plugins: GADGETS,
      log,
      respond: script(
        { content: [...toolSearchBlocks('1', 'gorm', ['gorm_status']), use('gorm_status')] },
        { text: 'It is off.' },
      ),
    })
    await unsure(t, 'my private question about the humming one')
    const line = lines.find((l) => l.msg === 'assistant answered')
    const { loaded, deferred } = split(t.fakeAi.requests[0])
    expect(line).toMatchObject({
      offered: loaded.length + deferred.length + 1,
      loaded: loaded.length,
      // Core's four query tools (#107) ride with the search too.
      deferred: IDS.length * 4 + QUERY_ACTIONS.length,
      deferredAs: 'search',
      deferredPortals: [...IDS, ASSISTANT_PLUGIN],
      searches: 1,
    })
    expect(JSON.stringify(lines)).not.toContain('private question')
  })

  it('reserves a call that defers tools for the steps a search adds', async () => {
    const t = await testApp({ plugins: GADGETS })
    const reserve = vi.spyOn(t.ai.budget, 'reserve')
    await unsure(t, 'how am I doing?')
    const [sent] = t.fakeAi.requests
    const [counted] = t.fakeAi.counted
    // The fake counts as the API does: a deferred tool is not read, so it is not counted.
    const prompt = Math.ceil(
      estimateTokens({
        system: counted?.system,
        messages: counted?.messages,
        tools: counted?.tools?.filter((x) => !isDeferred(x)),
        format: counted?.output_config?.format,
      }) * 1.05,
    )
    const max = sent?.max_tokens ?? 0
    const worst = worstCaseSearchUsage(prompt, max, true)
    // Each search step reads the prompt and what was written again, and the tools found by then.
    expect(worst).toEqual({
      inputTokens: TOOL_SEARCH_STEPS * (prompt + max) + 3 * TOOL_SEARCH_RESULT_TOKENS,
      cacheReadTokens: 0,
      cacheWriteTokens: prompt,
      outputTokens: max,
    })
    expect(reserve).toHaveBeenCalledTimes(1)
    expect(reserve.mock.calls[0]?.[1]).toBeCloseTo(costUsd(sent?.model as AiModel, worst), 10)
  })
})

describe('a message that names its portals reaches the rest by search (#1184)', () => {
  it('loads the named portal whole and sends every other one deferred, none in full', async () => {
    const t = await testApp({ plugins: GADGETS })
    const r = await t.assistant.ask('hub', 'hub', 'is alvo glowing?', signal())
    expect(r).toMatchObject({ portals: ['alvo'], allPortals: false, portalReason: 'named' })
    const [sent] = t.fakeAi.requests
    // The named portal's tools as they always were, first, with core's own but its query tools
    // (#107), which ride with the search.
    const groups = toolGroups({
      plugins: t.host.registry.plugins,
      actions: t.host.actions(),
      settings: t.assistant.store.get(),
    })
      .filter((g) => g.key === 'alvo' || g.key === ASSISTANT_PLUGIN)
      .map((g) => ({
        ...g,
        tools: g.tools.filter(
          (x) => x.action !== 'assistant.planEdit' && !QUERY_ACTIONS.includes(x.action),
        ),
      }))
    const loaded = (sent?.tools ?? []).filter(
      (x) => 'input_schema' in x && x.defer_loading !== true,
    )
    expect(loaded).toEqual(claudeTools(groups, (name) => t.host.action(name)))
    // No tool is sent strict (#1387).
    expect(loaded.slice(0, 5).map((x) => [named(x), (x as Anthropic.Tool).strict])).toEqual([
      ['alvo_status', undefined],
      ['alvo_history', undefined],
      ['alvo_glow', undefined],
      ['alvo_reset', undefined],
      ['assistant_rules', undefined],
    ])
    // With strict mode on, the named portal's tools that take input would be the strict ones.
    const on = claudeTools(groups, (name) => t.host.action(name), STRICT_TOOLS_LIMIT)
    expect(on.slice(0, 5).map((x) => [x.name, x.strict])).toEqual([
      ['alvo_status', undefined],
      ['alvo_history', true],
      ['alvo_glow', true],
      ['alvo_reset', undefined],
      // Two optional fields: plain (tool-order.test.ts).
      ['assistant_rules', undefined],
    ])
    // Every other gadget's tools go deferred, beside the search tool: none in full. So do core's
    // query tools (#107) on a message that asks about no pattern.
    const deferred = (sent?.tools ?? []).filter((x) => 'defer_loading' in x && x.defer_loading)
    expect(new Set(deferred.map((x) => named(x).split('_')[0]))).toEqual(
      new Set([...IDS.filter((id) => id !== 'alvo'), ASSISTANT_PLUGIN]),
    )
    expect(sent?.tools?.at(-1)).toEqual(TOOL_SEARCH)
    const system = systemOf(sent)
    expect(system).toContain(`- Brim: Brim, a made-up gadget (${FOUND_BY_SEARCH})`)
    expect(system).not.toContain(`(${NOT_ATTACHED})`)
  })
})

describe('a plan turn defers too (ADR-0058)', () => {
  it('keeps the named portal whole and loaded, and holds a found write for the list', async () => {
    const t = await testApp({
      plugins: GADGETS,
      respond: script(
        {
          content: [
            ...toolSearchBlocks('1', 'brim glow', ['brim_glow']),
            use('brim_glow', { level: 4 }),
          ],
        },
        { text: 'On the list: Brim glows at 4.' },
      ),
    })
    const r = await t.assistant.ask(
      'desktop',
      'desk',
      'alvo and the other one glow at 4',
      signal(),
      {
        plan: true,
      },
    )
    const [sent] = t.fakeAi.requests
    const { loaded, deferred } = split(sent)
    // The portal it names: every tool, loaded. The rest: their writes only (#995), deferred.
    expect(loaded.filter((x) => !x.name.startsWith('assistant_')).map((x) => x.name)).toEqual([
      'alvo_status',
      'alvo_history',
      'alvo_glow',
      'alvo_reset',
    ])
    expect(loaded.map((x) => x.name)).toContain('assistant_planEdit')
    expect(deferred.map((x) => x.name).slice(0, 4)).toEqual([
      'brim_glow',
      'brim_reset',
      'cask_glow',
      'cask_reset',
    ])
    expect(sent?.tools?.at(-1)).toEqual(TOOL_SEARCH)
    // A found write is held like any other in a plan turn: nothing ran.
    expect(r.held).toEqual([
      { tool: 'brim_glow', action: 'brim.glow', label: 'Make Brim glow', input: { level: 4 } },
    ])
    expect(glows).toEqual([])
  })
})

describe('where tool search is off, the rest send read tools only (ADR-0058, the fallback)', () => {
  it('sends no search tool, runs a read, and refuses a write with the words to name the portal', async () => {
    const t = await testApp({
      plugins: GADGETS,
      respond: script(
        { content: [use('gorm_status'), use('gorm_glow', { level: 5 })] },
        { text: 'That change needs Gorm named in the message.' },
      ),
    })
    const assistant = new Assistant({
      store: t.assistant.store,
      memory: new ChatMemory(t.db),
      host: t.host,
      ai: t.ai,
      log: silentLogger(),
      profile: () => t.profile.get(),
      toolSearch: false,
    })
    const r = await assistant.ask('hub', 'hub', 'is it on? then glow at 5', signal(), {
      think: true,
    })
    const [first, second] = t.fakeAi.requests
    expect(JSON.stringify(first?.tools)).not.toMatch(/defer_loading|tool_search/)
    const names = (first?.tools ?? []).map(named)
    expect(names).toEqual(expect.arrayContaining(['gorm_status', 'gorm_history']))
    expect(names).not.toContain('gorm_glow')
    expect(systemOf(first)).toContain(
      `- Gorm: Gorm, a made-up gadget: gorm_status, gorm_history (change ${NOT_ATTACHED})`,
    )
    // The read ran; the write did not, and Claude is told what the owner must do.
    expect(r.tools).toEqual(['gorm_status', 'gorm_glow'])
    expect(reads).toEqual(['gorm'])
    expect(glows).toEqual([])
    const [read, write] = resultsOf(second)
    expect(read?.is_error).toBeUndefined()
    expect(write).toMatchObject({ is_error: true })
    expect(parsed(write)).toEqual({
      error: 'failed',
      code: 'not_attached',
      message: needsNaming('Gorm'),
    })
    expect(assistant.prompt().counts).toMatchObject({
      deferred: IDS.length * 2,
      deferredPortals: [...IDS],
      how: 'reads-only',
    })
  })
})
