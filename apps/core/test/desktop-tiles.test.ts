// #977 (ADR-0049 decision 8): from the prompt, Silas reads the console's tiles and sets them, held
// in a plan like any write and saved on the owner's Save. The fake AI client and synthetic
// portals with invented views only.
import type Anthropic from '@anthropic-ai/sdk'
import { defineManifest, definePlugin, SDK_API_VERSION } from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import type { FakeReply, FakeResponder } from '../src/ai/fake-client.ts'
import { tilesPreview } from '../src/assistant/desktop.ts'
import { DESKTOP_ACTION, DESKTOP_RULE, SET_TILES_ACTION } from '../src/assistant/prompt.ts'
import type { Plan } from '../src/confirm/plan.ts'
import { SCENE_CHANGED } from '../src/events/core-events.ts'
import { toolName } from '../src/plugins/tools.ts'
import { silentLogger, testApp, type TestApp } from './helpers.ts'

const portal = (id: string, name: string) =>
  definePlugin({
    manifest: defineManifest({
      id,
      name,
      version: '0.1.0',
      description: 'An invented portal.',
      apiVersion: SDK_API_VERSION,
      scene: {
        glyph: 'generic',
        glance: [{ id: 'glow', label: 'Glow over time', shape: 'graph' }],
      },
    }),
  })
const PORTALS = [
  portal('zorb', 'Example Portal'),
  portal('lab', 'Example Lab'),
  portal('blorp', 'Blorp'),
]
const WIDGETS = new Set(['zorb', 'lab', 'blorp'])
const known = [...WIDGETS]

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

const tiles = async (t: TestApp) => (await t.layout.scene(known)).slots.views
const tile = (p: string, view: string) => ({ portal: p, view })

describe("Silas's desktop tools (#977)", () => {
  it('reads the tiles and the views each portal offers', async () => {
    const t = await testApp({ plugins: PORTALS, widgets: WIDGETS })
    await t.layout.setSlots([tile('zorb', 'line')])
    await t.layout.setKept('blorp', true, known)
    const read = await t.host.call(DESKTOP_ACTION, {})
    expect(read).toMatchObject({
      ok: true,
      output: {
        tiles: [
          { portal: 'zorb', portalName: 'Example Portal', view: 'line', viewTitle: 'At a glance' },
        ],
        max: 12,
      },
    })
    const { offers } = (read as { output: { offers: unknown[] } }).output
    expect(offers).toContainEqual({
      portal: 'lab',
      portalName: 'Example Lab',
      kept: false,
      views: [
        { view: 'line', title: 'At a glance' },
        { view: 'glow', title: 'Glow over time' },
      ],
    })
    expect(offers).toContainEqual(expect.objectContaining({ portal: 'blorp', kept: true }))
  })

  it('holds a change of the tiles in a plan, and Save applies it and announces the scene', async () => {
    const next = [tile('zorb', 'glow'), tile('lab', 'line')]
    const t = await testApp({
      plugins: PORTALS,
      widgets: WIDGETS,
      respond: script(
        { content: [use(DESKTOP_ACTION)] },
        { content: [use(SET_TILES_ACTION, { tiles: next })] },
        { text: 'The tiles are on the list.' },
      ),
    })
    await t.layout.setSlots([tile('zorb', 'line'), tile('blorp', 'line')])
    const before = await tiles(t)
    const token = (await t.tokens.create('bar', ['commands'])).token
    const res = await t.call('POST', '/v1/commands/plan', {
      token,
      body: { text: 'Show the lab down here, the zorb glow, and take blorp off.' },
    })
    const { plan } = (await res.json()) as { plan: Plan }
    // The item is the whole new list, exactly as it will run, and core's picture of the change.
    expect(plan.items).toEqual([
      {
        n: 1,
        portal: 'assistant',
        portalName: 'Silas',
        action: SET_TILES_ACTION,
        label: 'Desktop tiles',
        input: { tiles: next },
        show: {
          kind: 'tiles',
          tiles: [
            // In the order the console draws them (#993), not the call's.
            {
              portal: 'lab',
              portalName: 'Example Lab',
              view: 'line',
              viewTitle: 'At a glance',
              mark: 'new',
            },
            {
              portal: 'zorb',
              portalName: 'Example Portal',
              view: 'glow',
              viewTitle: 'Glow over time',
              mark: 'changed',
            },
            {
              portal: 'blorp',
              portalName: 'Blorp',
              view: 'line',
              viewTitle: 'At a glance',
              mark: 'removed',
            },
          ],
        },
      },
    ])
    // Nothing changed yet: the saved tiles are as they were.
    expect(await tiles(t)).toEqual(before)
    // The rule that keeps the desktop the owner's is in the prompt with the tools.
    expect(JSON.stringify(t.fakeAi.requests[0]?.system)).toContain(
      DESKTOP_RULE.replace('{owner}', 'the owner').slice(0, 60),
    )

    const announced: unknown[] = []
    t.bus.subscribe([SCENE_CHANGED.topic], (e) => announced.push(e.payload))
    const saved = await t.call('POST', `/v1/commands/plan/${String(plan.id)}/run`, {
      token,
      body: { keep: [1] },
    })
    expect(await saved.json()).toEqual({ results: [{ n: 1, ok: true, message: 'Done' }] })
    expect(await tiles(t)).toEqual(expect.arrayContaining(next))
    expect(await tiles(t)).toHaveLength(2)
    expect(announced).toHaveLength(1)
    expect(announced[0]).toMatchObject({ slots: { count: 2 } })
  })

  it('shows the kept tiles in the order the console draws them, the removed ones last (#993)', async () => {
    const t = await testApp({ plugins: PORTALS, widgets: WIDGETS })
    await t.layout.setSlots([tile('blorp', 'line'), tile('zorb', 'line')])
    // A saved order unlike the plugins' and the names': the console draws lab, zorb, blorp.
    await t.layout.setBelt({ order: ['lab', 'zorb', 'blorp'] })
    const preview = await tilesPreview(
      {
        store: () => t.layout,
        portals: () => known,
        views: (p) => ({ name: p, views: [{ id: 'line', label: 'Line' }] }),
        publish: () => undefined,
        log: silentLogger(),
      },
      // Passed in another order than the console draws them.
      { tiles: [tile('zorb', 'line'), tile('lab', 'line')] },
    )
    expect(preview?.tiles.map((x) => [x.portal, x.mark])).toEqual([
      ['lab', 'new'],
      ['zorb', null],
      ['blorp', 'removed'],
    ])
  })

  it('answers the list before, and that list sent back restores it', async () => {
    const t = await testApp({ plugins: PORTALS, widgets: WIDGETS })
    const start = [tile('zorb', 'line'), tile('lab', 'glow')]
    await t.layout.setSlots(start)
    const first = await t.host.call(SET_TILES_ACTION, { tiles: [tile('blorp', 'line')] })
    if (!first.ok) throw new Error('the first change was refused')
    const { before, after } = first.output as {
      before: { portal: string; view: string }[]
      after: { portal: string; view: string }[]
    }
    expect(after.map((e) => e.portal)).toEqual(['blorp'])
    expect(before).toHaveLength(2)
    const back = await t.host.call(SET_TILES_ACTION, {
      tiles: before.map(({ portal: p, view }) => tile(p, view)),
    })
    expect(back.ok).toBe(true)
    expect(await tiles(t)).toEqual(expect.arrayContaining(start))
    expect(await tiles(t)).toHaveLength(2)
  })

  it('refuses a portal twice, a thirteenth tile and a view no portal offers, and saves nothing', async () => {
    const many = Array.from({ length: 13 }, (_, i) =>
      portal(`p${String(i)}`, `Portal ${String(i)}`),
    )
    const t = await testApp({
      plugins: [...PORTALS, ...many],
      widgets: new Set([...WIDGETS, ...many.map((p) => p.manifest.id)]),
    })
    await t.layout.setSlots([tile('zorb', 'line')])
    const before = await tiles(t)
    const set = (list: unknown) => t.host.call(SET_TILES_ACTION, { tiles: list })
    const twice = await set([tile('zorb', 'line'), tile('zorb', 'glow')])
    expect(twice).toMatchObject({ ok: false, error: 'invalid_input' })
    expect(JSON.stringify(twice)).toContain('a portal can be a tile once')
    const thirteen = await set(many.map((p) => tile(p.manifest.id, 'line')))
    expect(thirteen).toMatchObject({ ok: false, error: 'invalid_input' })
    const noView = await set([tile('zorb', 'sparkle')])
    expect(noView).toMatchObject({
      ok: false,
      error: 'invalid_tiles',
      message: 'That list can\'t be saved: Example Portal offers no glance view "sparkle".',
    })
    const noPortal = await set([tile('nobody', 'line')])
    expect(noPortal).toMatchObject({ ok: false, error: 'invalid_tiles' })
    // A portal whose body is kept open has no tile, so adding one would show nothing.
    await t.layout.setKept('lab', true, [...WIDGETS])
    const kept = await set([tile('lab', 'line')])
    expect(kept).toMatchObject({ ok: false, error: 'invalid_tiles' })
    expect((kept as { message: string }).message).toContain('kept open')
    expect(await tiles(t)).toEqual(before)
  })

  it('refuses the change in a turn Silas started, with no Run button for it', async () => {
    const t = await testApp({
      plugins: PORTALS,
      widgets: WIDGETS,
      respond: script(
        { content: [use(SET_TILES_ACTION, { tiles: [tile('lab', 'line')] })] },
        { text: 'Nothing to change.' },
      ),
    })
    const result = await t.assistant.ask(
      'telegram',
      '1',
      'Morning brief.',
      AbortSignal.timeout(5000),
      {
        started: true,
      },
    )
    expect(result.held).toBeUndefined()
    expect(await tiles(t)).toEqual([])
    const second = t.fakeAi.requests[1]
    expect(JSON.stringify(second?.messages)).toContain('never in a turn you started')
  })
})
