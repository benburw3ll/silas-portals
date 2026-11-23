// #140: a message carries only the tools of the portals it touches. Five synthetic portals, the
// fake AI client and a fake clock; no real AI, no real data.
import type Anthropic from '@anthropic-ai/sdk'
import { defineAction, defineManifest, definePlugin, implement } from '@silas/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { FakeReply, FakeResponder } from '../src/ai/fake-client.ts'
import { namedPortals, touchedPortals, wordMatches } from '../src/assistant/select.ts'
import { aiUsage } from '../src/db/schema/core.ts'
import { testApp } from './helpers.ts'
import { gratitudePlugin } from '../../../plugins/gratitude/server/index.ts'
import { mealPlugin } from '../../../plugins/meal/server/index.ts'
import { quitThatPlugin } from '../../../plugins/quit-that/server/index.ts'
import { weightPlugin } from '../../../plugins/weight/server/index.ts'

const MINUTE = 60_000
const T0 = new Date('2030-03-04T10:00:00Z')

/** The lights' rooms, as their terms hook reads them. */
let rooms = ['Den']

const portal = (
  id: string,
  name: string,
  extra: { keywords?: string[]; terms?: () => readonly string[] } = {},
) =>
  definePlugin({
    manifest: defineManifest({
      id,
      name,
      version: '0.1.0',
      description: `${name} for the tests.`,
      apiVersion: 1,
      ...(extra.keywords === undefined ? {} : { keywords: extra.keywords }),
    }),
    actions: [
      implement(
        defineAction({
          name: `${id}.status`,
          description: `The state of ${name}.`,
          input: z.object({}),
          output: z.object({ ok: z.boolean() }),
        }),
        () => ({ ok: true }),
      ),
    ],
    ...(extra.terms === undefined ? {} : { terms: extra.terms }),
  })

const PORTALS = [
  portal('lights', 'Lights', { keywords: ['lamp'], terms: () => rooms }),
  portal('habits', 'Habits', { terms: () => ['Fizzy drinks', 'pop'] }),
  portal('meals', 'Meals'),
  portal('sleep', 'Sleep'),
  portal('notes', 'Notes'),
]

let ids = 0
const toolUse = (name: string): Anthropic.ToolUseBlock => ({
  type: 'tool_use',
  id: `toolu_${String(++ids)}`,
  name,
  input: {},
  caller: { type: 'direct' },
})

const isRouter = (p: Anthropic.MessageCreateParamsNonStreaming) =>
  p.output_config?.format !== undefined

/**
 * The router answers `routed`: ids, raw text, or an Error that fails the call. Turns answer from
 * `script`, then "Done.".
 */
function fake(routed: () => string[] | string | Error, script: FakeReply[] = []): FakeResponder {
  return (params) => {
    if (!isRouter(params)) return script.shift() ?? { text: 'Done.' }
    const r = routed()
    if (r instanceof Error) throw r
    return { text: typeof r === 'string' ? r : JSON.stringify({ portals: r }) }
  }
}

async function setup(respond: FakeResponder) {
  const app = await testApp({ plugins: PORTALS, respond })
  const turns = () => app.fakeAi.requests.filter((p) => !isRouter(p))
  const routerCalls = () => app.fakeAi.requests.filter(isRouter).length
  const toolsOf = (p: Anthropic.MessageCreateParamsNonStreaming | undefined) =>
    (p?.tools ?? []).map((t) => (t as Anthropic.Tool).name)
  const ask = (chat: string, text: string) =>
    app.assistant.ask('telegram', chat, text, AbortSignal.timeout(10_000))
  return { app, turns, routerCalls, toolsOf, ask }
}

const at = (ms: number) => {
  vi.setSystemTime(new Date(T0.getTime() + ms))
}

describe('lean context (#140)', () => {
  afterEach(() => {
    vi.useRealTimers()
    rooms = ['Den']
  })

  it('sends only the named portal’s tools and core’s own, by name, keyword, typo or owner term', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(0)
    const { app, turns, routerCalls, toolsOf, ask } = await setup(fake(() => ['meals']))
    const lights = [
      'lights_status',
      'assistant_rules',
      'assistant_propose',
      'assistant_automations',
      'assistant_desktop',
      'assistant_setTiles',
      // Reading back the days (#1000): offered whatever portals a message touches.
      'assistant_days',
    ]
    for (const [i, text] of ['turn the lamp off', 'are the ligfhts on?', 'den off'].entries()) {
      const r = await ask(`named-${String(i)}`, text)
      expect(toolsOf(turns().at(-1))).toEqual(lights)
      expect(r).toMatchObject({ portals: ['lights'], allPortals: false, portalReason: 'named' })
    }
    // A habit's alias, from the plugin's terms hook.
    await ask('alias', 'had a pop just now')
    expect(toolsOf(turns().at(-1))).toEqual([
      'habits_status',
      'assistant_rules',
      'assistant_propose',
      'assistant_automations',
      'assistant_desktop',
      'assistant_setTiles',
      // Reading back the days (#1000): offered whatever portals a message touches.
      'assistant_days',
    ])
    // A room added later is known once the portal says it changed.
    rooms = ['Den', 'Attic']
    app.bus.publish('lights.updated', {}, { retain: false })
    await ask('later', 'attic on')
    expect(toolsOf(turns().at(-1))).toEqual(lights)
    expect(routerCalls()).toBe(0)
    // "right" is one letter from "light", but a typo keeps the first letter.
    expect(wordMatches('right', 'light')).toBe(false)
  })

  it('keeps the last turn’s portal for a short follow-up, for 10 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(0)
    const { turns, routerCalls, toolsOf, ask } = await setup(fake(() => []))
    await ask('chat', 'lamp off')
    at(9 * MINUTE)
    const follow = await ask('chat', 'and the other one too')
    expect(toolsOf(turns().at(-1))).toEqual([
      'lights_status',
      'assistant_rules',
      'assistant_propose',
      'assistant_automations',
      'assistant_desktop',
      'assistant_setTiles',
      // Reading back the days (#1000): offered whatever portals a message touches.
      'assistant_days',
    ])
    expect(follow.portalReason).toBe('recent')
    expect(routerCalls()).toBe(0)
    // Ten minutes after the last turn, it no longer is one.
    at(19 * MINUTE)
    const late = await ask('chat', 'and the other one too')
    expect(late.portalReason).toBe('router-none')
    expect(toolsOf(turns().at(-1))).toEqual([
      'assistant_rules',
      'assistant_propose',
      'assistant_automations',
      'assistant_desktop',
      'assistant_setTiles',
      // Reading back the days (#1000): offered whatever portals a message touches.
      'assistant_days',
    ])
    // A follow-up to a turn that left no portal has nothing to go on: every portal, on Haiku.
    at(20 * MINUTE)
    const yes = await ask('chat', 'yes')
    expect(yes).toMatchObject({
      allPortals: true,
      portalReason: 'follow-up',
      model: 'claude-haiku-5-5',
    })
    expect(routerCalls()).toBe(1)
  })

  it('moves from portal to portal one at a time, on Haiku, when each message names its own', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(0)
    const { turns, toolsOf, ask } = await setup(fake(() => []))
    for (const [i, [text, portal]] of [
      ['lamp off', 'lights'],
      ['had a pop', 'habits'],
      ['what meals are left?', 'meals'],
    ].entries()) {
      at(i * 3 * MINUTE)
      const r = await ask('chat', text ?? '')
      expect(r).toMatchObject({ portals: [portal], model: 'claude-haiku-5-5', reason: 'plain' })
      expect(toolsOf(turns().at(-1))).toEqual([
        `${portal ?? ''}_status`,
        'assistant_rules',
        'assistant_propose',
        'assistant_automations',
        'assistant_desktop',
        'assistant_setTiles',
        // Reading back the days (#1000): offered whatever portals a message touches.
        'assistant_days',
      ])
    }
  })

  it('sends byte-identical tools and system prompt for the same portal, every round', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(0)
    const script: FakeReply[] = [{ content: [toolUse('lights_status')] }, { text: 'It is on.' }]
    const { turns, ask } = await setup(fake(() => [], script))
    await ask('one', 'is the lamp on?')
    at(30 * MINUTE)
    await ask('two', 'dim the den, please')
    const sent = turns()
    expect(sent).toHaveLength(3)
    const prefix = (p: Anthropic.MessageCreateParamsNonStreaming) =>
      JSON.stringify({ tools: p.tools, system: p.system })
    expect(new Set(sent.map(prefix)).size).toBe(1)
    // Nothing per message in it: the time is in the user turn only.
    expect(sent.map(prefix).join()).not.toMatch(/2030/)
  })

  it('calls the router only when nothing matched, as its own feature, and sends all if it fails', async () => {
    let routed: string[] | string | Error = ['meals']
    const { app, turns, routerCalls, toolsOf, ask } = await setup(fake(() => routed))
    await ask('a', 'lamp on')
    expect(routerCalls()).toBe(0)

    const before = (await app.db.orm.select().from(aiUsage)).length
    const r = await ask('b', 'what should I have tonight?')
    expect(routerCalls()).toBe(1)
    expect(r).toMatchObject({ portals: ['meals'], portalReason: 'router' })
    expect(toolsOf(turns().at(-1))).toEqual([
      'meals_status',
      'assistant_rules',
      'assistant_propose',
      'assistant_automations',
      'assistant_desktop',
      'assistant_setTiles',
      // Reading back the days (#1000): offered whatever portals a message touches.
      'assistant_days',
    ])
    const router = app.fakeAi.requests.find(isRouter)
    expect(router).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: 100 })
    const rows = await app.db.orm.select().from(aiUsage)
    expect(rows.filter((row) => row.feature === 'route')).toEqual([
      expect.objectContaining({ source: 'core:assistant' }),
    ])
    // The message's cost includes the router's.
    expect(r.usd).toBeCloseTo(
      rows.slice(before).reduce((sum, row) => sum + row.usd, 0),
      10,
    )

    // An error, an answer that isn't JSON and an id that isn't a portal all send every portal.
    for (const [i, bad] of [new Error('the router broke'), 'not json', ['garage']].entries()) {
      routed = bad
      const failed = await ask(`c${String(i)}`, 'how am I doing?')
      expect(failed).toMatchObject({ allPortals: true, portalReason: 'router-failed' })
      expect(toolsOf(turns().at(-1))).toHaveLength(PORTALS.length + 6)
    }

    // Over half the portals is no pick at all.
    expect(
      await touchedPortals({
        text: 'hmm',
        portals: PORTALS.map((p) => ({ ...p.manifest, about: '', keywords: [] })),
        terms: new Map(),
        recent: null,
        router: () => Promise.resolve({ ids: ['lights', 'habits', 'meals'], usd: 0 }),
      }),
    ).toMatchObject({ all: true, reason: 'router-wide' })
  })
})

describe("a portal's words match their forms (#1066)", () => {
  // The real portals' names and keywords, so a keyword change shows up here.
  const real = [weightPlugin(), gratitudePlugin(), quitThatPlugin(), mealPlugin()].map((p) => ({
    id: p.manifest.id,
    name: p.manifest.name,
    about: p.manifest.description,
    keywords: p.manifest.keywords ?? [],
  }))
  const named = (text: string) => namedPortals(text, real, new Map())

  it('names Weight by "weighed", and each portal by a form its keywords did not match before', () => {
    expect(named('Weighed 180 this morning and grateful for tea')).toEqual(['weight', 'gratitude'])
    expect(named('weighing myself after the run')).toEqual(['weight'])
    expect(named('I have been journaling every night')).toEqual(['gratitude'])
    expect(named('so many urges after lunch')).toEqual(['quit-that', 'meal'])
    expect(named('two of the cravings got me')).toEqual(['quit-that'])
    // A doubled last consonant and a dropped "e".
    expect(wordMatches('quitting', 'quit')).toBe(true)
    expect(wordMatches('logged', 'logg')).toBe(true)
    expect(wordMatches('craved', 'crave')).toBe(true)
  })

  it('keeps a short term exact, so "late" and "lbsx" don\'t name Weight', () => {
    expect(named('running late')).toEqual([])
    expect(named('lbsx')).toEqual([])
    expect(wordMatches('late', 'ate')).toBe(false)
    expect(wordMatches('lbsx', 'lbs')).toBe(false)
    expect(wordMatches('weightless', 'weigh')).toBe(false)
    // A 4-letter term keeps its "e": "living" and "saving" are everyday words.
    expect(wordMatches('living', 'live')).toBe(false)
    expect(wordMatches('saving', 'save')).toBe(false)
    expect(wordMatches('changed', 'change')).toBe(true)
    // No "er": it makes other words of a keyword.
    expect(wordMatches('lighter', 'light')).toBe(false)
    expect(wordMatches('strainer', 'strain')).toBe(false)
    // "eaten" names Meal once, and "later" adds nothing.
    expect(named('eaten later')).toEqual(['meal'])
  })
})
