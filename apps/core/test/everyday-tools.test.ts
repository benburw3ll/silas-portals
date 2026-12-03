// A big portal loads its everyday tools in full and its other tools are found by search
// (ADR-0085, #1176). Past PORTAL_LOADED_TOOLS, a turn that loads a portal sends the tools it
// marks `everyday` (or, marking none, its first ones) in full and the rest deferred, in their
// place in the list; a found one runs through the same path as any other; a portal at or under
// the limit sends what it always did; where tool search is off it loads whole. Made-up portals
// and the fake AI client only.
import type Anthropic from '@anthropic-ai/sdk'
import { defineAction, defineManifest, definePlugin, implement } from '@silas/sdk'
import { beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { toolSearchBlocks, type FakeReply, type FakeResponder } from '../src/ai/fake-client.ts'
import { Assistant } from '../src/assistant/assistant.ts'
import { PORTAL_LOADED_TOOLS } from '../src/assistant/budget.ts'
import { ChatMemory } from '../src/assistant/memory.ts'
import {
  ASSISTANT_PLUGIN,
  claudeTools,
  MORE_BY_SEARCH,
  MORE_LINE,
  MORE_NAMES,
  PLAN_EDIT_ACTION,
  QUERY_ACTIONS,
  TOOL_SEARCH,
  toolGroups,
} from '../src/assistant/prompt.ts'
import { toolName } from '../src/plugins/tools.ts'
import { silentLogger, testApp, type TestApp } from './helpers.ts'

type Request = Anthropic.MessageCreateParamsNonStreaming

/** Every dial read that ran, by its short name. */
let reads: string[] = []

/**
 * A made-up portal of `count` dials, each a read; `everyday` says which ones it marks. Its id is
 * its name in lower case, so a message with the name names it.
 */
const board = (name: string, count: number, everyday: (i: number) => boolean) => {
  const id = name.toLowerCase()
  return definePlugin({
    manifest: defineManifest({
      id,
      name,
      version: '0.1.0',
      description: `${name}, a made-up board of dials.`,
      apiVersion: 1,
    }),
    actions: Array.from({ length: count }, (_, i) =>
      implement(
        defineAction({
          name: `${id}.dial${String(i)}`,
          description: `What dial ${String(i)} of ${name} reads now, as a number.`,
          input: z.object({}),
          output: z.object({ value: z.number() }),
          everyday: everyday(i),
        }),
        () => {
          reads.push(`dial${String(i)}`)
          return { value: i }
        },
      ),
    ),
  })
}

/** 200 dials, every 13th marked everyday: 16 of them, the first and the last among them. */
const marked = (i: number) => i % 13 === 0
const BIG = board('Zorbulon', 200, marked)
const names = (id: string, count: number, keep: (i: number) => boolean = () => true) =>
  Array.from({ length: count }, (_, i) => i)
    .filter(keep)
    .map((i) => `${id}_dial${String(i)}`)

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
const isDeferred = (t: Anthropic.ToolUnion): boolean => 'defer_loading' in t && t.defer_loading
/** A request's tools of one portal, by name: those loaded and those deferred, in list order. */
const split = (r: Request | undefined, id: string) => {
  const own = (r?.tools ?? []).filter(
    (t): t is Anthropic.Tool => 'name' in t && t.name.startsWith(`${id}_`),
  )
  return {
    all: own.map((t) => t.name),
    loaded: own.filter((t) => !isDeferred(t)).map((t) => t.name),
    deferred: own.filter(isDeferred).map((t) => t.name),
  }
}
const resultsOf = (r: Request | undefined) =>
  (r?.messages.at(-1)?.content ?? []) as Anthropic.ToolResultBlockParam[]

/** An assistant on the same app where tool search can't be sent (ADR-0058's fallback). */
const fallback = (t: TestApp) =>
  new Assistant({
    store: t.assistant.store,
    memory: new ChatMemory(t.db),
    host: t.host,
    ai: t.ai,
    log: silentLogger(),
    profile: () => t.profile.get(),
    toolSearch: false,
  })

beforeEach(() => {
  reads = []
})

describe('a big portal loads its everyday tools (ADR-0085, #1176)', () => {
  it('a turn that names a portal with 200 synthetic tools loads at most PORTAL_LOADED_TOOLS of them in full and defers the rest', async () => {
    const t = await testApp({ plugins: [BIG], respond: script({ text: 'Fine.' }) })
    const r = await t.assistant.ask('hub', 'hub', 'how is the zorbulon?', signal())
    expect(r).toMatchObject({ portals: ['zorbulon'], portalReason: 'named' })
    const [sent] = t.fakeAi.requests
    const zorb = split(sent, 'zorbulon')
    // Its marked tools in full, in contract order, and no more than the limit.
    expect(zorb.loaded).toEqual(names('zorbulon', 200, marked))
    expect(zorb.loaded.length).toBeLessThanOrEqual(PORTAL_LOADED_TOOLS)
    // The rest deferred in their place: the list keeps the contract's order, only the flag differs.
    const later = names('zorbulon', 200, (i) => !marked(i))
    expect(zorb.deferred).toEqual(later)
    expect(zorb.all).toEqual(names('zorbulon', 200))
    // Core's own tools stay loaded, but for its query tools (#107), which ride with the search on
    // a message that asks no pattern question; the search tool goes last.
    const own = (sent?.tools ?? []).filter(
      (x): x is Anthropic.Tool => 'name' in x && x.name.startsWith(`${ASSISTANT_PLUGIN}_`),
    )
    const queries = QUERY_ACTIONS.map(toolName)
    expect(own.length).toBeGreaterThan(queries.length)
    expect(own.filter(isDeferred).map((x) => x.name)).toEqual(queries)
    expect(sent?.tools?.at(-1)).toEqual(TOOL_SEARCH)
    // The prompt lists the loaded ones, then the first 40 found by search and a count.
    const system = systemOf(sent)
    expect(system).toContain(
      `- Zorbulon: Zorbulon, a made-up board of dials: ${zorb.loaded.join(', ')} (${MORE_BY_SEARCH}: ${later.slice(0, MORE_NAMES).join(', ')} and ${String(later.length - MORE_NAMES)} more)`,
    )
    expect(system).toContain(MORE_LINE)
  })

  it('loads the first PORTAL_LOADED_TOOLS of a big portal that marks none, and loads it whole where tool search is off', async () => {
    const plain = board('Quibble', 30, () => false)
    const t = await testApp({ plugins: [plain], respond: () => ({ text: 'Fine.' }) })
    await t.assistant.ask('hub', 'hub', 'how is the quibble?', signal())
    const first = split(t.fakeAi.requests[0], 'quibble')
    expect(first.loaded).toEqual(names('quibble', PORTAL_LOADED_TOOLS))
    expect(first.deferred).toEqual(names('quibble', 30, (i) => i >= PORTAL_LOADED_TOOLS))
    // ADR-0058's fallback: no search to find them with, so the portal loads whole, as before.
    await fallback(t).ask('hub', 'other', 'how is the quibble?', signal())
    const whole = t.fakeAi.requests.at(-1)
    expect(split(whole, 'quibble')).toMatchObject({ loaded: names('quibble', 30), deferred: [] })
    expect(whole?.tools).not.toContainEqual(TOOL_SEARCH)
    expect(systemOf(whole)).not.toContain(MORE_LINE)
  })

  it('a deferred tool of a named portal is found and run when the fake client searches for it', async () => {
    // Dial 150 isn't marked: deferred on a turn that loads the zorbulon.
    expect(marked(150)).toBe(false)
    const found = [
      ...toolSearchBlocks('1', 'zorbulon dial 150', ['zorbulon_dial150']),
      use('zorbulon_dial150'),
    ]
    const t = await testApp({
      plugins: [BIG],
      respond: script({ content: found }, { text: 'Dial 150 reads 150.' }),
    })
    const r = await t.assistant.ask('hub', 'hub', 'what does the zorbulon dial 150 say?', signal())
    expect(r).toMatchObject({
      text: 'Dial 150 reads 150.',
      tools: ['zorbulon_dial150'],
      searches: 1,
    })
    // It ran through the plugin host, like any loaded tool.
    expect(reads).toEqual(['dial150'])
    const [first, second] = t.fakeAi.requests
    expect(split(first, 'zorbulon').deferred).toContain('zorbulon_dial150')
    const results = resultsOf(second)
    expect(results.map((x) => x.tool_use_id)).toEqual([(found[2] as Anthropic.ToolUseBlock).id])
    expect(results[0]?.is_error).toBeUndefined()
    const content = results[0]?.content
    expect(typeof content).toBe('string')
    expect(JSON.parse(content as string)).toMatchObject({ value: 150 })
    // Every round sends the same tools.
    expect(second?.tools).toEqual(first?.tools)
  })

  it('a portal at or under the limit sends the same list as before', async () => {
    // Exactly the limit, some of them marked: nothing to cut.
    const even = board('Glimmer', PORTAL_LOADED_TOOLS, (i) => i % 2 === 0)
    const t = await testApp({ plugins: [even], respond: () => ({ text: 'Fine.' }) })
    await t.assistant.ask('hub', 'hub', 'how is the glimmer?', signal())
    const [sent] = t.fakeAi.requests
    const groups = toolGroups({
      plugins: t.host.registry.plugins,
      actions: t.host.actions(),
      settings: t.assistant.store.get(),
    }).map((g) => ({ ...g, tools: g.tools.filter((x) => x.action !== PLAN_EDIT_ACTION) }))
    expect(sent?.tools).toEqual(claudeTools(groups, (name) => t.host.action(name)))
    expect(sent?.tools?.some(isDeferred)).toBe(false)
    expect(split(sent, 'glimmer').loaded).toEqual(names('glimmer', PORTAL_LOADED_TOOLS))
    const system = systemOf(sent)
    expect(system).not.toContain(MORE_BY_SEARCH)
    expect(system).not.toContain(MORE_LINE)
  })
})
