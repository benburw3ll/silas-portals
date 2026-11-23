// #995: a desktop plan turn in a home with fourteen portals on. A message that names portals
// sends their day lines and masters in full, and their read tools; every portal keeps its write
// tools. The fake AI client, invented portals and invented lines only.
import type Anthropic from '@anthropic-ai/sdk'
import {
  defineAction,
  defineManifest,
  defineMaster,
  definePlugin,
  implement,
  SDK_API_VERSION,
} from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { dailySummary } from '../src/db/schema/core.ts'
import { toolName } from '../src/plugins/tools.ts'
import { addDays } from '../src/time.ts'
import { testApp, type TestApp } from './helpers.ts'

const IDS = [
  'lab',
  'den',
  'fern',
  'kiln',
  'loom',
  'vat',
  'quill',
  'gizmo',
  'tusk',
  'rune',
  'pip',
  'orb',
  'zorb',
  'blorp',
] as const
const title = (id: string) => `Example ${id.charAt(0).toUpperCase()}${id.slice(1)}`
/** Today's line: near the longest a portal may give (MAX_DAILY_LINE_CHARS). */
const todayLine = (id: string) =>
  `Glow held at three since the morning in the ${id}; two notes kept, and the evening look at the zorbulon is still to come.`
const pastLine = (id: string, back: number) =>
  `The ${id} glowed at ${String(back + 1)} most of the day, dimmed after the blorp was fed, and kept one note about the hum.`

const portal = (id: string) =>
  definePlugin({
    manifest: defineManifest({
      id,
      name: title(id),
      version: '0.1.0',
      description: 'An invented portal that keeps a made-up glow.',
      apiVersion: SDK_API_VERSION,
      master: defineMaster({
        knows: { catalog: [`the ${id} glow level by day`, `the ${id} notes, one line each`] },
      }),
    }),
    actions: [
      implement(
        defineAction({
          name: `${id}.status`,
          description: 'How bright the glow is now, and when it last changed. Read it first.',
          input: z.object({}),
          output: z.object({ level: z.int() }),
        }),
        () => ({ level: 3 }),
      ),
      implement(
        defineAction({
          name: `${id}.week`,
          description: 'The glow levels of the last days, newest first, with the notes kept.',
          input: z.object({ days: z.int().min(1).max(7).optional() }),
          output: z.object({ levels: z.array(z.int()) }),
        }),
        () => ({ levels: [3, 2] }),
      ),
      implement(
        defineAction({
          name: `${id}.set`,
          label: 'Set the glow',
          description: 'Sets how bright the glow is, from 0 to 9.',
          input: z.object({ level: z.int().min(0).max(9) }),
          output: z.object({ ok: z.boolean() }),
          mutates: true,
        }),
        () => ({ ok: true }),
      ),
      implement(
        defineAction({
          name: `${id}.note`,
          label: 'Note the glow',
          description: 'Keeps a short note about the glow today.',
          input: z.object({ text: z.string().max(200) }),
          output: z.object({ ok: z.boolean() }),
          mutates: true,
        }),
        () => ({ ok: true }),
      ),
    ],
    knows: { dailyLine: () => todayLine(id) },
  })
const PORTALS = IDS.map(portal)

/** A home with every portal on, and three stored past days for each. */
async function home(): Promise<TestApp> {
  const t = await testApp({ plugins: PORTALS, respond: () => ({ text: 'Listed.' }) })
  const today = t.daily.todayKey()
  for (const back of [1, 2, 3]) {
    const lines = Object.fromEntries(
      IDS.map((id) => [id, { line: pastLine(id, back), class: null }]),
    )
    await t.db.orm
      .insert(dailySummary)
      .values({ day: addDays(today, -back), lines, builtAt: new Date().toISOString() })
  }
  return t
}

/** One plan turn from the desktop prompt, and the request it sent. */
async function plan(t: TestApp, text: string): Promise<Anthropic.MessageCreateParamsNonStreaming> {
  const token = (await t.tokens.create('bar', ['commands'])).token
  const from = t.fakeAi.requests.length
  const res = await t.call('POST', '/v1/commands/plan', { token, body: { text } })
  expect(res.status).toBe(200)
  const req = t.fakeAi.requests[from]
  if (req === undefined) throw new Error('no AI request')
  return req
}

const systemOf = (req: Anthropic.MessageCreateParamsNonStreaming): string =>
  typeof req.system === 'string' ? req.system : (req.system ?? []).map((b) => b.text).join('')
const userOf = (req: Anthropic.MessageCreateParamsNonStreaming): string => {
  const last = req.messages.at(-1)?.content
  return typeof last === 'string' ? last : JSON.stringify(last)
}
const namesOf = (req: Anthropic.MessageCreateParamsNonStreaming): string[] =>
  (req.tools ?? []).map((x) => ('name' in x ? x.name : ''))

/** What the measuring test prints and compares: counts and sizes, never the words. */
const measure = (req: Anthropic.MessageCreateParamsNonStreaming) => ({
  tools: req.tools?.length ?? 0,
  toolBytes: JSON.stringify(req.tools ?? []).length,
  systemBytes: systemOf(req).length,
  userBytes: userOf(req).length,
})

/** A portal's whole part of the user turn: today's line, then its past days. */
const fullPart = (id: string) => [todayLine(id), pastLine(id, 1), pastLine(id, 2), pastLine(id, 3)]

describe('a plan turn carries what the message names (#995)', () => {
  it('sends two named portals their day lines uncut, with fewer tool bytes than naming none', async () => {
    const t = await home()
    const none = await plan(t, 'Set every glow to three.')
    const two = await plan(t, 'Set the lab and the den glow to three.')
    const [a, b] = [measure(none), measure(two)]
    // The numbers, for the PR: one line per request.
    console.info(`plan turn, none named: ${JSON.stringify(a)}`)
    console.info(`plan turn, two named: ${JSON.stringify(b)}`)

    // Named: the two portals' parts whole, past days included, and no other portal's line.
    for (const id of ['lab', 'den']) {
      for (const line of fullPart(id)) expect(userOf(two)).toContain(line)
    }
    expect(userOf(two)).not.toContain(todayLine('fern'))
    expect(b.toolBytes).toBeLessThan(a.toolBytes)
    expect(b.tools).toBeLessThan(a.tools)
    // None named: every portal's line, fitted to the turn's limits as before.
    expect(userOf(none)).toContain('- Example Fern:')
    expect(userOf(none)).not.toContain(todayLine('lab'))

    // The cached prefix holds while the named set does: the same tools and system, byte for byte.
    const again = await plan(t, 'Now the den and the lab at four.')
    expect(JSON.stringify(again.tools)).toBe(JSON.stringify(two.tools))
    expect(systemOf(again)).toBe(systemOf(two))
    // And the masters: only the named portals'.
    expect(systemOf(two)).toContain('the lab notes, one line each')
    expect(systemOf(two)).not.toContain('the fern notes, one line each')
  })

  it('gives every portal its write tools, and read tools only to the one named', async () => {
    const t = await home()
    const req = await plan(t, 'Note in the kiln that it hummed.')
    const names = namesOf(req)
    for (const id of IDS) {
      expect(names).toContain(toolName(`${id}.set`))
      expect(names).toContain(toolName(`${id}.note`))
      for (const read of [toolName(`${id}.status`), toolName(`${id}.week`)]) {
        if (id === 'kiln') expect(names).toContain(read)
        else expect(names).not.toContain(read)
      }
    }
    // Core's own tools stay, reads among them.
    expect(names).toContain(toolName('assistant.desktop'))
    // An unnamed portal's write tools are sent deferred (ADR-0058): the prompt names the portal,
    // says a search finds its tools, and still says its reads are not on this message.
    expect(systemOf(req)).toContain(
      '- Example Fern: An invented portal that keeps a made-up glow (tools found by search; read tools not attached to this message)',
    )
    const sent = (name: string) => (req.tools ?? []).find((x) => 'name' in x && x.name === name)
    expect(sent(toolName('fern.set'))).toMatchObject({ defer_loading: true })
    // The named portal's tools are loaded, as before.
    expect(sent(toolName('kiln.set'))).not.toHaveProperty('defer_loading')
  })
})
