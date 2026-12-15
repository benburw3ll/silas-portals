// #140: a message carries only the tools of the portals it touches. Five synthetic portals, the
// fake AI client and a fake clock; no real AI, no real data.
import type Anthropic from '@anthropic-ai/sdk'
import { defineAction, defineManifest, definePlugin, implement } from '@silas/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { FakeReply, FakeResponder } from '../src/ai/fake-client.ts'
import { Assistant, notAttachedLine } from '../src/assistant/assistant.ts'
import { ChatMemory } from '../src/assistant/memory.ts'
import {
  aiRouter,
  hintedPortals,
  namedPortals,
  planPortals,
  PortalTermsCache,
  ROUTER_MAX_TOKENS,
  touchedPortals,
  wordMatches,
} from '../src/assistant/select.ts'
import { aiUsage } from '../src/db/schema/core.ts'
import { PLUGINS } from '../src/plugins/plugins.gen.ts'
import { silentLogger, testApp } from './helpers.ts'
import { manifest as dealsManifest } from '../../../plugins/deals/manifest.ts'
import { mealPlugin } from '../../../plugins/meal/server/index.ts'
import { quitThatPlugin } from '../../../plugins/quit-that/server/index.ts'
import { manifest as todoManifest } from '../../../plugins/todo/manifest.ts'
import { weightPlugin } from '../../../plugins/weight/server/index.ts'
import { whoopPlugin } from '../../../plugins/whoop/server/index.ts'

const MINUTE = 60_000
const T0 = new Date('2030-03-04T10:00:00Z')

/** The lights' rooms, as their terms hook reads them. */
let rooms = ['Den']

const portal = (
  id: string,
  name: string,
  extra: { keywords?: string[]; terms?: () => readonly string[] | Promise<readonly string[]> } = {},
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
  /** The tools a turn loads: every other portal's are sent deferred beside the search (#1184). */
  const toolsOf = (p: Anthropic.MessageCreateParamsNonStreaming | undefined) =>
    (p?.tools ?? [])
      .filter((t) => 'input_schema' in t && t.defer_loading !== true)
      .map((t) => (t as Anthropic.Tool).name)
  const ask = (chat: string, text: string) =>
    app.assistant.ask('telegram', chat, text, AbortSignal.timeout(10_000))
  return { app, turns, routerCalls, toolsOf, ask }
}

/** A Telegram reply: the owner's words under the message they quote. */
const ask2 = (
  app: Awaited<ReturnType<typeof testApp>>,
  chat: string,
  text: string,
  quoted: string,
) => app.assistant.ask('telegram', chat, text, AbortSignal.timeout(10_000), { quoted })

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
      'assistant_memory',
      'assistant_propose',
      'assistant_automations',
      'assistant_desktop',
      'assistant_setTiles',
      // Reading back the days (#1000): offered whatever portals a message touches.
      'assistant_days',
      'assistant_noticed',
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
      'assistant_memory',
      'assistant_propose',
      'assistant_automations',
      'assistant_desktop',
      'assistant_setTiles',
      // Reading back the days (#1000): offered whatever portals a message touches.
      'assistant_days',
      'assistant_noticed',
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
      'assistant_memory',
      'assistant_propose',
      'assistant_automations',
      'assistant_desktop',
      'assistant_setTiles',
      // Reading back the days (#1000): offered whatever portals a message touches.
      'assistant_days',
      'assistant_noticed',
    ])
    expect(follow.portalReason).toBe('recent')
    expect(routerCalls()).toBe(0)
    // Ten minutes after the last turn, it no longer is one.
    at(19 * MINUTE)
    const late = await ask('chat', 'and the other one too')
    expect(late.portalReason).toBe('router-none')
    expect(toolsOf(turns().at(-1))).toEqual([
      'assistant_rules',
      'assistant_memory',
      'assistant_propose',
      'assistant_automations',
      'assistant_desktop',
      'assistant_setTiles',
      // Reading back the days (#1000): offered whatever portals a message touches.
      'assistant_days',
      'assistant_noticed',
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
      // Past the follow-up window each time: inside it the last turn's portal joins (#1184).
      at(i * 11 * MINUTE)
      const r = await ask('chat', text ?? '')
      expect(r).toMatchObject({ portals: [portal], model: 'claude-haiku-5-5', reason: 'plain' })
      expect(toolsOf(turns().at(-1))).toEqual([
        `${portal ?? ''}_status`,
        'assistant_rules',
        'assistant_memory',
        'assistant_propose',
        'assistant_automations',
        'assistant_desktop',
        'assistant_setTiles',
        // Reading back the days (#1000): offered whatever portals a message touches.
        'assistant_days',
        'assistant_noticed',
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
      'assistant_memory',
      'assistant_propose',
      'assistant_automations',
      'assistant_desktop',
      'assistant_setTiles',
      // Reading back the days (#1000): offered whatever portals a message touches.
      'assistant_days',
      'assistant_noticed',
    ])
    const router = app.fakeAi.requests.find(isRouter)
    expect(router).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: ROUTER_MAX_TOKENS })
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
      // Every portal's tool is still sent: deferred, beside the API's search tool (ADR-0058).
      const sent = (turns().at(-1)?.tools ?? []).map((t) => ('name' in t ? t.name : ''))
      // Core's own eight (memory, #152, and what Silas noticed, #1482, among them), its four query
      // tools (#107, deferred too) and the search tool.
      expect(sent).toHaveLength(PORTALS.length + 8 + 4 + 1)
      expect(sent.at(-1)).toBe('tool_search_tool_bm25')
    }

    // Over half the portals is no pick at all: every portal, with the picks kept loaded.
    expect(
      await touchedPortals({
        text: 'hmm',
        portals: PORTALS.map((p) => ({ ...p.manifest, about: '', keywords: [] })),
        terms: new Map(),
        recent: null,
        router: () => Promise.resolve({ ids: ['lights', 'habits', 'meals'], usd: 0 }),
      }),
    ).toMatchObject({ all: true, reason: 'router-wide', kept: ['lights', 'habits', 'meals'] })
  })

  it('has room for every portal’s id, counts a repeated id once, and takes an answer cut short as a wide one (#1193)', async () => {
    // A token is never shorter than a character, so an answer this long always fits.
    const everyId = JSON.stringify({ portals: PLUGINS.map((p) => p.manifest.id) })
    expect(everyId.length).toBeLessThanOrEqual(ROUTER_MAX_TOKENS)

    let routed: FakeReply = { text: JSON.stringify({ portals: PORTALS.map((p) => p.manifest.id) }) }
    const { app, turns, toolsOf, ask } = await setup((params) =>
      isRouter(params) ? routed : { text: 'Done.' },
    )
    // An answer listing every portal parses: a wide one, not a failure.
    expect(await ask('a', 'how am I doing?')).toMatchObject({
      allPortals: true,
      portalReason: 'router-wide',
    })

    routed = { text: JSON.stringify({ portals: ['meals', 'sleep', 'meals', 'meals'] }) }
    const router = aiRouter({
      ai: app.ai,
      log: silentLogger(),
      text: 'what should I have tonight?',
      signal: AbortSignal.timeout(10_000),
    })
    const infos = PORTALS.map((p) => ({ ...p.manifest, about: '', keywords: [] }))
    expect((await router(infos)).ids).toEqual(['meals', 'sleep'])

    // Cut short at max_tokens: every portal, and those the replied-to message names (too many to
    // go on alone) stay loaded in full, as far as MAX_PORTALS.
    routed = { text: '{"portals":["lights","hab', stop: 'max_tokens' }
    const cut = await ask2(app, 'b', 'and these?', 'The lamp, pop, meals, sleep and notes.')
    expect(cut).toMatchObject({ allPortals: true, portalReason: 'router-wide' })
    expect(toolsOf(turns().at(-1)).filter((name) => name.endsWith('_status'))).toEqual([
      'lights_status',
      'habits_status',
      'meals_status',
      'sleep_status',
    ])
  })
})

describe('the owner’s terms on core’s first messages', () => {
  it('gives a message that comes during a portal’s first terms load the terms it loads', async () => {
    let asked = 0
    const slow = portal('zorb', 'Zorb', {
      terms: () => {
        asked++
        return new Promise((resolve) => {
          setTimeout(() => {
            resolve(['Blue room'])
          }, 50)
        })
      },
    })
    const app = await testApp({ plugins: [slow] })
    const cache = new PortalTermsCache({ host: app.host, log: silentLogger() })
    // Two messages at once, before the first load ends: both wait for it, and it runs once.
    const first = cache.get()
    const second = cache.get()
    expect((await second).get('zorb')).toEqual(['Blue room'])
    expect((await first).get('zorb')).toEqual(['Blue room'])
    expect(asked).toBe(1)
  })
})

describe("a portal's words match their forms (#1066)", () => {
  // The real portals' names and keywords, so a keyword change shows up here.
  const real = [weightPlugin(), whoopPlugin(), quitThatPlugin(), mealPlugin()].map((p) => ({
    id: p.manifest.id,
    name: p.manifest.name,
    about: p.manifest.description,
    keywords: p.manifest.keywords ?? [],
  }))
  const named = (text: string) => namedPortals(text, real, new Map())

  it('names Weight by "weighed", and each portal by a form its keywords did not match before', () => {
    expect(named('Weighed 180 this morning and slept well')).toEqual(['weight', 'whoop'])
    expect(named('weighing myself after the run')).toEqual(['weight'])
    expect(named('I have been sleeping badly every night')).toEqual(['whoop'])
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

describe('a hint beside a named portal loads nothing (#1388)', () => {
  // The real manifests' names and keywords, so a generic word moved into a portal's keywords
  // shows up here. Deals reads the web, an outside service, so its terms are hints (#1184).
  const real = [weightPlugin().manifest, todoManifest, dealsManifest].map((m) => ({
    id: m.id,
    name: m.name,
    about: m.description,
    keywords: m.keywords ?? [],
  }))
  // Made-up things someone once bought, as Deals' terms hook could give them.
  const terms = new Map([['deals', ['zibble crisps', 'zibble', 'frobnut butter']]])
  // Both read an outside service: their terms are hints, never names (#1184).
  const weak = new Set(['deals', 'todo'])
  const touched = (text: string, recent: readonly string[] | null = null) =>
    touchedPortals({
      text,
      portals: real,
      terms,
      weak,
      recent,
      router: () => {
        throw new Error('a message these words place never reaches the router')
      },
    })
  const hinted = (text: string) => hintedPortals(text, real, terms, weak)

  it('loads Weight alone for a weigh-in that mentions a food someone once bought', async () => {
    const text = 'weighed 81.2 kg after the zibble crisps'
    expect(hinted(text)).toEqual(['deals'])
    expect(await touched(text)).toMatchObject({
      ids: ['weight'],
      reason: 'named',
      named: ['weight'],
      // A hint that loads nothing doesn't count toward escalation.
      typed: 1,
      kept: ['weight'],
    })
  })

  it('still loads Deals for its own words: a coupon or a cheaper price', async () => {
    expect(await touched('any coupon for it?')).toMatchObject({ ids: ['deals'], reason: 'named' })
    expect(await touched('is it cheaper anywhere')).toMatchObject({
      ids: ['deals'],
      reason: 'named',
    })
  })

  it('loads To-do and not Deals for adding a known thing to the shopping list', async () => {
    const text = 'add frobnut butter to the shopping list'
    // "frobnut butter" is one of Deals' terms: it points there, and To-do outweighs it.
    expect(hinted(text)).toEqual(['deals'])
    expect(await touched(text)).toMatchObject({
      ids: ['todo'],
      reason: 'named',
      named: ['todo'],
      typed: 1,
      kept: ['todo'],
    })
  })

  it('loads Deals as a hint, with the chat’s recent portals, when its term is all there is', async () => {
    expect(await touched('any zibble later?')).toMatchObject({
      ids: ['deals'],
      reason: 'hint',
      named: ['deals'],
      typed: 1,
    })
    expect(await touched('any zibble later?', ['weight'])).toMatchObject({
      ids: ['weight', 'deals'],
      reason: 'hint',
      kept: ['deals', 'weight'],
    })
  })

  it('reads a quoted message’s and a desktop prompt’s terms as hints too', async () => {
    const reply = (text: string, quoted: string, recent: readonly string[] | null = null) =>
      touchedPortals({
        text,
        quoted,
        portals: real,
        terms,
        weak,
        recent,
        router: () => {
          throw new Error('a message these words place never reaches the router')
        },
      })
    // The quote names Weight; its food someone once bought loads nothing beside it.
    expect(await reply('make that two', 'Weighed 81.2 kg after the zibble crisps.')).toMatchObject({
      ids: ['weight'],
      reason: 'named',
      named: ['weight'],
    })
    // A quote whose only match is a term is a hint, with the chat's recent portals, and what the
    // owner typed named nothing, so nothing escalates.
    expect(await reply('add two more', 'You have zibble crisps at home.')).toMatchObject({
      ids: ['deals'],
      reason: 'hint',
      typed: 0,
    })
    expect(
      await reply('add two more', 'You have zibble crisps at home.', ['weight']),
    ).toMatchObject({ ids: ['weight', 'deals'], reason: 'hint', kept: ['deals', 'weight'] })
    // A desktop prompt: the term names nothing, so the plan turn focuses no portal.
    const { picked } = planPortals({
      text: 'put zibble crisps on the plan',
      portals: real.map((p) => ({ ...p, tools: 2 })),
      terms,
      weak,
      ownTools: 1,
      strictTools: 0,
    })
    expect(picked.named).toEqual([])
    expect(picked.ids).toEqual(['weight', 'todo', 'deals'])
  })
})

describe('plain words and an alert’s portal (#1116)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  /** An alert from a portal, as the alerts service notes it in the chat. */
  const alert = (app: Awaited<ReturnType<typeof setup>>['app'], chat: string, portal: string) =>
    app.assistant.noteSent('telegram', chat, {
      kind: 'alert',
      portal,
      about: 'Example reminder',
      text: 'Still unticked today.',
      buttons: ['Done'],
      photo: false,
    })

  it('gives a follow-up to an alert that portal’s tools, for 10 minutes, unless it names another', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(0)
    const { app, ask } = await setup(fake(() => []))
    await ask('chat', 'lamp off')
    at(2 * MINUTE)
    await alert(app, 'chat', 'habits')
    at(4 * MINUTE)
    // No portal's word: the last turn's portal, and the one that sent the alert since.
    expect(await ask('chat', 'try now')).toMatchObject({
      portals: ['lights', 'habits'],
      portalReason: 'recent',
    })
    // A message that names a portal gets that one, with the chat's recent ones beside it (#1184).
    expect(await ask('chat', 'sleep well last night?')).toMatchObject({
      portals: ['lights', 'habits', 'sleep'],
      portalReason: 'named',
    })
    // An alert with no turn before it is followed up alone; past 10 minutes it is no guide.
    at(30 * MINUTE)
    await alert(app, 'quiet', 'habits')
    at(33 * MINUTE)
    expect(await ask('quiet', 'give me what to paste')).toMatchObject({
      portals: ['habits'],
      portalReason: 'recent',
    })
    at(50 * MINUTE)
    expect((await ask('quiet', 'and again')).portalReason).toBe('router-none')
  })

  it('keeps the portal whose message a reply quotes, beside the one its words name', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(0)
    const { app } = await setup(fake(() => []))
    // A portal command's reply, as dispatch notes it, with Markdown the owner never saw.
    await app.assistant.noteSent('telegram', 'chat', {
      kind: 'reply',
      portal: 'habits',
      about: '/habits',
      text: 'Example check: **5/10**\nPart one 5 · Part two 4\n\n**Do next**\n- Try [the example](https://example.com/x) first.',
    })
    at(20 * MINUTE)
    const quoted =
      'Example check: 5/10\nPart one 5 · Part two 4\n\nDo next\n• Try the example first.'
    // The words name Meals; the quoted message was Habits': both, Habits first.
    expect(await ask2(app, 'chat', 'why are my meals bad', quoted)).toMatchObject({
      portals: ['habits', 'meals'],
      portalReason: 'named',
    })
    // A quote of no kept message adds nothing, and a quote too short to tell matches none.
    // (In chats of their own: the turn just now would join its portals, #1184.)
    expect(
      await ask2(app, 'other', 'why are my meals bad', 'Something else entirely here'),
    ).toMatchObject({
      portals: ['meals'],
    })
    expect(await ask2(app, 'third', 'meals?', 'Example check')).toMatchObject({
      portals: ['meals'],
    })
    // Past the note's two hours it is no guide.
    at(3 * 60 * MINUTE)
    expect(await ask2(app, 'chat', 'why are my meals bad', quoted)).toMatchObject({
      portals: ['meals'],
    })
  })

  it('names a portal by an owner’s term exactly, and never by an everyday word in it', () => {
    const shop = { id: 'shop', name: 'Example Shop', about: 'a shop', keywords: [] }
    // Terms a shop's hook could make from synthetic product names, an everyday word among them.
    const terms = new Map([
      ['shop', ['tooth', 'paste', 'mint', 'tooth paste', 'broccoli', 'florets', 'oat milk']],
    ])
    const named = (text: string) => namedPortals(text, [shop], terms)
    expect(named('give me what to paste')).toEqual([])
    expect(named('try now')).toEqual([])
    // One typo from an owner's term is another word.
    expect(named('pasta for dinner')).toEqual([])
    expect(named('brocolli')).toEqual([])
    // A real product word, a plural and a pair still do.
    expect(named('add broccoli')).toEqual(['shop'])
    expect(named('we are out of oat milk')).toEqual(['shop'])
    expect(named('buy more tooth paste')).toEqual(['shop'])
  })

  it('says in core’s words when the answer names a portal the message didn’t carry', async () => {
    const said = [
      { text: 'Habits’ tools are not available right now.' },
      { text: 'Habits look fine too.' },
      { text: 'Habits’ tools are not available right now.' },
    ]
    const { app, ask } = await setup(fake(() => [], said))
    // With tool search on, every portal is on the message (#1184): nothing to add.
    const searched = await ask('searched', 'lamp off')
    expect(searched.text).toBe('Habits’ tools are not available right now.')
    // Where tool search is off, a named turn carries its portals only, and core says so.
    const fallback = new Assistant({
      store: app.assistant.store,
      memory: new ChatMemory(app.db),
      host: app.host,
      ai: app.ai,
      log: silentLogger(),
      profile: () => app.profile.get(),
      toolSearch: false,
    })
    const ask3 = (chat: string, text: string) =>
      fallback.ask('telegram', chat, text, AbortSignal.timeout(10_000))
    // A coach's answer that mentions another portal, and says nothing it couldn't do, is left alone.
    expect((await ask3('other', 'den off')).text).toBe('Habits look fine too.')
    const r = await ask3('chat', 'lamp off')
    expect(r.portals).toEqual(['lights'])
    expect(r.text).toBe(
      `Habits’ tools are not available right now.\n\n${notAttachedLine(['Habits'])}`,
    )
  })
})
