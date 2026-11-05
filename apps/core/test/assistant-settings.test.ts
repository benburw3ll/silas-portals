import {
  definePlugin,
  defineManifest,
  defineAction,
  implement,
  ActionError,
} from '@widgetbutler/sdk'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AssistantActions } from '../src/assistant/actions.ts'
import { importAssistantSettings, legacyBotFile } from '../src/assistant/import-legacy.ts'
import {
  buildSystem,
  claudeTools,
  coreRules,
  MAX_STRICT_OPTIONAL,
  MAX_STRICT_TOOLS,
  MAX_STRICT_UNIONS,
  strictCost,
  toolGroups,
  userTurn,
} from '../src/assistant/prompt.ts'
import {
  cleanSettings,
  defaultSettings,
  MAX_RULES,
  type AssistantSettings,
} from '../src/assistant/settings.ts'
import { AssistantStore } from '../src/assistant/store.ts'
import { openDatabase, type Db } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import type { LegacyGroup } from '../src/legacy/bridge.ts'
import { silentLogger, tempHome, testApp, testProfile } from './helpers.ts'

const TODAY = '2026-11-03'

/** v0.1-shaped actions for the bridge's side of the groups, synthetic. */
const legacyAction = (name: string, description = `v0.1's ${name}.`) =>
  implement(
    defineAction({
      name: `legacy.${name}`,
      description,
      input: z.object({}),
      output: z.unknown(),
      mutates: true,
    }),
    () => ({ ok: true }),
  )

const HUE: LegacyGroup = {
  key: 'hue',
  name: 'Hue',
  about: 'smart lights',
  tools: [{ name: 'hue_set', label: 'Lights' }, { name: 'hue_mood' }],
}

const LEGACY_GROUPS: LegacyGroup[] = [
  HUE,
  { key: 'usage', name: 'Usage', about: 'AI spend', tools: [{ name: 'ai_usage' }] },
  { key: 'bot', name: 'Bot rules', about: 'the standing rules', tools: [{ name: 'bot_rules' }] },
]

const usagePlugin = definePlugin({
  manifest: defineManifest({
    id: 'usage',
    name: 'Usage',
    version: '0.1.0',
    description: 'Claude and Codex limits and API spend.',
    apiVersion: 1,
  }),
  actions: [
    implement(
      defineAction({
        name: 'usage.status',
        label: 'Read usage',
        description: 'Current limits and spend.',
        input: z.object({}),
        output: z.object({ ok: z.boolean() }),
      }),
      () => ({ ok: true }),
    ),
  ],
})

let db: Db
beforeEach(async () => {
  db = openDatabase(':memory:')
  await migrate(db.sqlite, [CORE_MIGRATIONS])
})
afterEach(() => {
  db.close()
})

const openStore = () => AssistantStore.open(db, silentLogger(), () => TODAY)

describe('cleanSettings (v0.1’s clean())', () => {
  it('clamps limits instead of refusing them, and falls back on the defaults', () => {
    const limits = (asksPerDay: unknown, memoryTurns: unknown) =>
      cleanSettings({ limits: { asksPerDay, memoryTurns } }, TODAY).limits
    expect(limits(0, -3)).toEqual({ asksPerDay: 1, memoryTurns: 0 })
    expect(limits(9999, 25)).toEqual({ asksPerDay: 500, memoryTurns: 20 })
    expect(limits('x', undefined)).toEqual({ asksPerDay: 50, memoryTurns: 6 })
    expect(limits('12.6', 2.4)).toEqual({ asksPerDay: 13, memoryTurns: 2 })
    // Number('') and Number(null) are 0, so v0.1 clamps them to the minimum.
    expect(limits('', null)).toEqual({ asksPerDay: 1, memoryTurns: 0 })
    expect(
      cleanSettings({ model: { maxTokens: 100, model: 'gpt', effort: 'max' } }, TODAY).model,
    ).toEqual({ model: 'claude-sonnet-5-5', effort: 'max', maxTokens: 1024 })
  })

  it('cleans rules: ids, one line, length, count, source and date', () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ text: `Rule ${String(i)}` }))
    const s = cleanSettings(
      {
        rules: [
          { id: 'keep-me', text: '  Two\n lines  ', on: false, from: 'chat', added: '2026-10-01' },
          { id: 'keep-me', text: 'Same id again' },
          { id: 'bad id!', text: 'x'.repeat(400), from: 'panel', added: 'yesterday' },
          { text: '   ' },
          ...many,
        ],
      },
      TODAY,
    )
    expect(s.rules).toHaveLength(MAX_RULES)
    const [a, b, c] = s.rules
    expect(a).toEqual({
      id: 'keep-me',
      text: 'Two lines',
      on: false,
      from: 'chat',
      added: '2026-10-01',
    })
    expect(b?.id).not.toBe('keep-me')
    expect(b).toMatchObject({ text: 'Same id again', on: true, from: 'hub', added: TODAY })
    expect(c?.id).toMatch(/^r[a-z0-9]+$/)
    expect(c?.text).toHaveLength(300)
    expect(c?.from).toBe('hub')
  })

  it('keeps only switched-off tools with real names, and known area sides', () => {
    const s = cleanSettings(
      {
        tools: { 'legacy.hue_mood': false, 'usage.status': true, 'Bad Name': false, nodot: false },
        areas: { usage: 'core', hue: 'sideways', 'Bad-Id': 'core' },
      },
      TODAY,
    )
    expect(s.tools).toEqual({ 'legacy.hue_mood': false })
    expect(s.areas).toEqual({ usage: 'core' })
  })

  it('starts with v0.1’s two style rules, with fixed ids', () => {
    const s = defaultSettings(TODAY)
    expect(s.rules.map((r) => [r.id, r.from])).toEqual([
      ['default-1', 'default'],
      ['default-2', 'default'],
    ])
    expect(s.limits).toEqual({ asksPerDay: 50, memoryTurns: 6 })
    expect(s.model).toEqual({ model: 'claude-sonnet-5-5', effort: 'low', maxTokens: 4096 })
    expect(s.aboutMe).toBe(false)
  })
})

describe('AssistantStore', () => {
  it('adds rules as v0.1 does: a repeat switches it back on, and the list has a limit', async () => {
    const store = await openStore()
    await store.update({ rules: [] })
    const { rule } = await store.addRule('Keep it short', 'chat')
    expect(rule).toMatchObject({ text: 'Keep it short', on: true, from: 'chat', added: TODAY })
    await store.setRule('1', false)
    const again = await store.addRule('  keep IT short ', 'hub')
    expect(again).toEqual({
      rule: { ...rule, on: true },
      note: 'That rule already existed; it is switched on.',
    })
    await expect(store.addRule('  ', 'chat')).rejects.toThrow('Empty rule')
    await store.update({
      rules: Array.from({ length: MAX_RULES }, (_, i) => ({
        text: `R${String(i)}`,
        on: true,
        from: 'hub',
      })),
    })
    const full = await store.addRule('One more', 'chat').catch((e: unknown) => e)
    expect(full).toBeInstanceOf(ActionError)
    expect((full as Error).message).toBe(
      'There are already 50 rules. Remove one in the WidgetButler window first.',
    )
  })

  it('switches rules by number or id, and lists them when the reference is wrong', async () => {
    const store = await openStore()
    await store.update({
      rules: [
        { id: 'a', text: 'First', on: true, from: 'hub' },
        { id: 'b', text: 'Second', on: true, from: 'hub' },
      ],
    })
    expect(await store.setRule('2', false)).toMatchObject({ id: 'b', on: false })
    expect(await store.setRule('a', false)).toMatchObject({ id: 'a', on: false })
    await expect(store.setRule('7', true)).rejects.toThrow(
      'No rule "7". Rules: 1. First | 2. Second',
    )
  })

  it('keeps what it saved across a reopen', async () => {
    const store = await openStore()
    await store.update({ limits: { memoryTurns: 3 }, tools: { 'legacy.hue_set': false } })
    const again = await openStore()
    expect(again.get()).toEqual(store.get())
    expect(again.updatedAt).not.toBeNull()
  })
})

const settingsWith = (patch: Partial<AssistantSettings> = {}): AssistantSettings => ({
  ...defaultSettings(TODAY),
  rules: [],
  ...patch,
})

const ACTIONS = [
  legacyAction('hue_set'),
  legacyAction('hue_mood'),
  legacyAction('ai_usage'),
  legacyAction('get_status'),
  ...usagePlugin.actions,
]

describe('toolGroups', () => {
  it('lists v0.1’s areas in its order, an area both have once, and v0.1’s strays last', () => {
    const groups = toolGroups({
      plugins: [usagePlugin],
      actions: ACTIONS,
      legacyGroups: LEGACY_GROUPS,
      settings: settingsWith(),
    })
    expect(groups.map((g) => [g.key, g.side, g.shared, g.tools.map((t) => t.action)])).toEqual([
      ['hue', 'legacy', false, ['legacy.hue_set', 'legacy.hue_mood']],
      ['usage', 'legacy', true, ['legacy.ai_usage']],
      // get_status is in no v0.1 group here; bot_rules isn't bridged, so "bot" is left out.
      ['legacy', 'legacy', false, ['legacy.get_status']],
    ])
    expect(groups[0]?.tools[0]).toEqual({
      action: 'legacy.hue_set',
      tool: 'legacy_hue_set',
      label: 'Lights',
      description: "v0.1's hue_set.",
      on: true,
    })
  })

  it('puts the native plugin in the area’s place once it is switched to core', () => {
    const groups = toolGroups({
      plugins: [usagePlugin],
      actions: ACTIONS,
      legacyGroups: LEGACY_GROUPS,
      settings: settingsWith({ areas: { usage: 'core' }, tools: { 'legacy.hue_mood': false } }),
    })
    expect(groups.map((g) => [g.key, g.side, g.shared])).toEqual([
      ['hue', 'legacy', false],
      ['usage', 'core', true],
      ['legacy', 'legacy', false],
    ])
    expect(groups[1]).toMatchObject({
      name: 'Usage',
      about: 'Claude and Codex limits and API spend',
    })
    expect(groups[1]?.tools).toEqual([
      expect.objectContaining({ action: 'usage.status', label: 'Read usage', on: true }),
    ])
    expect(groups[0]?.tools.map((t) => t.on)).toEqual([true, false])
  })

  it('without v0.1, lists every bridged action together and each native plugin', () => {
    const groups = toolGroups({
      plugins: [usagePlugin],
      actions: ACTIONS,
      legacyGroups: null,
      settings: settingsWith(),
    })
    expect(groups.map((g) => g.key)).toEqual(['legacy', 'usage'])
  })
})

describe('claudeTools', () => {
  it('marks at most 20 tools strict, the ones that take input, in prompt order', () => {
    const withInput = (i: number) =>
      implement(
        defineAction({
          name: `legacy.set_${String(i)}`,
          description: 'Takes input.',
          input: z.object({ value: z.string() }),
          output: z.unknown(),
        }),
        () => ({}),
      )
    const actions = [legacyAction('status'), ...Array.from({ length: 24 }, (_, i) => withInput(i))]
    const groups = toolGroups({
      plugins: [],
      actions,
      legacyGroups: null,
      settings: settingsWith(),
    })
    const tools = claudeTools(groups, (name) => actions.find((a) => a.contract.name === name))
    expect(tools).toHaveLength(25)
    expect(tools.filter((t) => t.strict === true)).toHaveLength(MAX_STRICT_TOOLS)
    expect(tools.map((t) => t.strict === true)).toEqual([
      false,
      ...Array<boolean>(20).fill(true),
      ...Array<boolean>(4).fill(false),
    ])
    // Every tool keeps the same closed schema, strict or not.
    expect(tools[24]?.input_schema).toEqual(tools[1]?.input_schema)
  })

  it('keeps strict tools within 24 optional and 16 union-typed parameters in all', () => {
    // Each takes 5 optional fields, 2 of them nullable (unions): 4 fit the optional budget.
    const optional = (i: number) =>
      implement(
        defineAction({
          name: `legacy.opt_${String(i)}`,
          description: 'Optional input.',
          input: z.object({
            a: z.string().optional(),
            b: z.number().optional(),
            c: z.boolean().optional(),
            d: z.string().nullable().optional(),
            e: z.number().nullable().optional(),
          }),
          output: z.unknown(),
        }),
        () => ({}),
      )
    // Each has 2 required nullable fields: unions without optionals.
    const nullable = (i: number) =>
      implement(
        defineAction({
          name: `legacy.null_${String(i)}`,
          description: 'Nullable input.',
          input: z.object({ x: z.string().nullable(), y: z.number().nullable() }),
          output: z.unknown(),
        }),
        () => ({}),
      )
    const actions = [
      ...Array.from({ length: 6 }, (_, i) => optional(i)),
      ...Array.from({ length: 6 }, (_, i) => nullable(i)),
    ]
    const groups = toolGroups({
      plugins: [],
      actions,
      legacyGroups: null,
      settings: settingsWith(),
    })
    const tools = claudeTools(groups, (name) => actions.find((a) => a.contract.name === name))
    const strict = tools.filter((t) => t.strict === true)
    const total = strict.reduce(
      (sum, t) => {
        const c = strictCost(t.input_schema)
        return { optional: sum.optional + c.optional, unions: sum.unions + c.unions }
      },
      { optional: 0, unions: 0 },
    )
    expect(total.optional).toBeLessThanOrEqual(MAX_STRICT_OPTIONAL)
    expect(total.unions).toBeLessThanOrEqual(MAX_STRICT_UNIONS)
    expect(strictCost(toolsByName(tools, 'legacy_opt_0'))).toEqual({ optional: 5, unions: 2 })
    // 4 optional tools (20 optional, 8 unions), then 4 nullable ones (8 more unions).
    expect(strict.map((t) => t.name)).toEqual([
      ...[0, 1, 2, 3].map((i) => `legacy_opt_${String(i)}`),
      ...[0, 1, 2, 3].map((i) => `legacy_null_${String(i)}`),
    ])
    expect(tools).toHaveLength(12)
  })
})

const toolsByName = (tools: readonly { name: string; input_schema: unknown }[], name: string) =>
  tools.find((t) => t.name === name)?.input_schema

describe('buildSystem', () => {
  const owner = testProfile({
    name: 'Sam',
    timeZone: 'Europe/Oslo',
    units: { weight: 'lb', length: 'in', temperature: 'f' },
  })

  it('matches v0.1’s buildSystem() for the same settings, apart from the documented changes', async () => {
    // v0.1's own code: hub/rules.mjs only reads its file when called without settings.
    const rulesUrl = pathToFileURL(join(import.meta.dirname, '../../../hub/rules.mjs')).href
    const legacy = (await import(rulesUrl)) as {
      buildSystem: (groups: unknown[], s: unknown) => string
    }
    const v01 = legacy.buildSystem(
      [
        { name: 'Hue', about: 'smart lights', tools: ['hue_set', 'hue_mood'] },
        { name: 'Widget programs', about: 'the widgets themselves', tools: ['get_status'] },
        {
          name: 'Bot rules',
          about: 'the standing rules you follow, which the owner can teach you',
          tools: ['bot_rules'],
        },
      ],
      {
        owner: 'Sam',
        rules: [
          { id: 'a', text: 'Keep it short.', on: true },
          { id: 'b', text: 'Off one.', on: false },
        ],
        tools: { hue_mood: false },
      },
    )
    const groups = toolGroups({
      plugins: [],
      actions: [
        ...ACTIONS.filter((a) => a.contract.name !== 'legacy.ai_usage'),
        ...new AssistantActions({
          store: await openStore(),
          assistant: () => {
            throw new Error('not used')
          },
        }).actions,
      ],
      legacyGroups: [
        HUE,
        {
          key: 'programs',
          name: 'Widget programs',
          about: 'the widgets themselves',
          tools: [{ name: 'get_status' }],
        },
      ],
      settings: settingsWith({ tools: { 'legacy.hue_mood': false } }),
    })
    const core = buildSystem(
      groups,
      settingsWith({
        rules: [
          { id: 'a', text: 'Keep it short.', on: true, from: 'hub', added: TODAY },
          { id: 'b', text: 'Off one.', on: false, from: 'hub', added: TODAY },
        ],
      }),
      owner,
    )
    const [profileLine] = coreRules(owner).slice(-1)
    const documented = core
      // Tools are actions: v0.1's are bridged as legacy.<name>, and bot_rules is assistant.rules.
      .replaceAll('legacy_', '')
      .replaceAll('assistant_rules', 'bot_rules')
      .replace('- Assistant rules: ', '- Bot rules: ')
      // Core's results have no ok field: a call succeeds or fails.
      .replace('its tool call succeeded', 'its tool returned ok:true')
      // The profile's time zone and units, which v0.1 kept as default rules.
      .replace(`\n- ${profileLine ?? ''}`, '')
    expect(documented).toBe(v01)
  })

  it('leaves out switched-off tools, empty areas, and the rules rule without its tool', () => {
    const settings = settingsWith({ tools: { 'legacy.hue_set': false, 'legacy.hue_mood': false } })
    const groups = toolGroups({
      plugins: [],
      actions: ACTIONS,
      legacyGroups: LEGACY_GROUPS,
      settings,
    })
    const system = buildSystem(groups, settings, owner)
    expect(system).not.toContain('- Hue:')
    expect(system).toContain('- Usage: AI spend: legacy_ai_usage')
    expect(system).not.toContain('assistant_rules')
    expect(system).not.toContain('own rules')
    expect(system).toContain(
      "- Give times in Sam's time zone (Europe/Oslo) and use their units: weight in lb, length in in, temperature in °F.",
    )
  })

  it('names "the owner" until the profile has a name, and adds the about-me only when asked', () => {
    const nameless = testProfile({ name: '', aboutMe: 'Likes tea.' })
    const groups = toolGroups({
      plugins: [],
      actions: ACTIONS,
      legacyGroups: null,
      settings: settingsWith(),
    })
    const plain = buildSystem(
      groups,
      settingsWith({ rules: [{ id: 'a', text: 'Be kind.', on: true, from: 'hub', added: TODAY }] }),
      nameless,
    )
    expect(plain).toMatch(/^You are the owner's personal assistant/)
    expect(plain).toContain("\n- The owner won't name the widget.")
    expect(plain).toContain("\n\nThe owner's own rules (follow these too")
    expect(plain).not.toContain('Likes tea.')
    expect(buildSystem(groups, settingsWith({ aboutMe: true }), nameless)).toContain(
      '<owner_profile>\nAbout them, in their own words: Likes tea.\n</owner_profile>',
    )
  })

  it('starts each message with the owner’s date and time, as v0.1 does', () => {
    expect(userTurn('Lights off', new Date('2026-11-03T18:05:00Z'), 'Europe/Oslo')).toBe(
      '[Tuesday, November 3, 2026 at 7:05 PM]\nLights off',
    )
  })
})

describe('importAssistantSettings', () => {
  let root: string
  let cleanup: () => Promise<void>
  beforeEach(async () => {
    ;({ home: root, cleanup } = await tempHome())
    await mkdir(join(root, 'data', 'hub'), { recursive: true })
  })
  afterEach(async () => {
    await cleanup()
  })

  const BOT = {
    owner: 'Sam',
    rules: [
      { id: 'r1', text: 'Keep it short.', on: true, from: 'default', added: '2026-11-01' },
      { id: 'r2', text: 'Say hi.', on: false, from: 'panel', added: '2026-11-02' },
      { id: 'r3', text: 'Use metric.', on: true, from: 'telegram', added: '2026-11-02' },
    ],
    tools: { hue_mood: false, bot_rules: false, ai_usage: true },
    alerts: { hue_on_hours: 3 },
    limits: { asks_per_day: 900, memory_turns: 4 },
  }

  it('brings over rules, switches and limits once, and again only when asked', async () => {
    await writeFile(legacyBotFile(root), '﻿' + JSON.stringify(BOT))
    const store = await openStore()
    await store.update({ model: { effort: 'medium' } })
    expect(await importAssistantSettings(store, root, silentLogger())).toBe('already-saved')

    expect(await importAssistantSettings(store, root, silentLogger(), { overwrite: true })).toBe(
      'imported',
    )
    const s = store.get()
    expect(s.rules.map((r) => [r.id, r.on, r.from, r.added])).toEqual([
      ['r1', true, 'default', '2026-11-01'],
      ['r2', false, 'hub', '2026-11-02'],
      ['r3', true, 'chat', '2026-11-02'],
    ])
    expect(s.tools).toEqual({ 'legacy.hue_mood': false, 'assistant.rules': false })
    expect(s.limits).toEqual({ asksPerDay: 500, memoryTurns: 4 })
    // Core's own fields stay as they were.
    expect(s.model.effort).toBe('medium')

    await importAssistantSettings(store, root, silentLogger(), { overwrite: true })
    expect(store.get()).toEqual(s)
  })

  it('imports by itself into settings never saved, and says when the file is missing or broken', async () => {
    const store = await openStore()
    expect(await importAssistantSettings(store, root, silentLogger())).toBe('missing')
    await writeFile(legacyBotFile(root), '{ not json')
    expect(await importAssistantSettings(store, root, silentLogger())).toBe('invalid')
    expect(store.updatedAt).toBeNull()
    await writeFile(legacyBotFile(root), JSON.stringify(BOT))
    expect(await importAssistantSettings(store, root, silentLogger())).toBe('imported')
    expect(await importAssistantSettings(store, root, silentLogger())).toBe('already-saved')
  })
})

describe('/v1/assistant and assistant.rules', () => {
  it('shows admins the settings, groups and exact prompt, and refuses everyone else', async () => {
    const t = await testApp({ plugins: [usagePlugin] })
    const widget = await t.tokens.create('widget:usage', ['plugin:usage'])
    expect((await t.call('GET', '/v1/assistant', { token: widget.token })).status).toBe(403)
    const res = await t.call('GET', '/v1/assistant', { token: t.admin })
    expect(res.status).toBe(200)
    const view = (await res.json()) as {
      system: string
      tools: { name: string; strict: boolean }[]
      userTurn: string
      coreRules: string[]
    }
    // Without v0.1, usage is core's own area, and the rules tool comes last. A tool that takes
    // no input gains nothing from strict mode.
    expect(view.tools.map((x) => [x.name, x.strict])).toEqual([
      ['usage_status', undefined],
      ['assistant_rules', true],
    ])
    expect(view.system).toContain('- Usage: Claude and Codex limits and API spend: usage_status')
    expect(view.system).toBe(t.assistant.prompt().system)
    expect(view.userTurn).toMatch(/^\[.+\]\n<the message>$/)
    expect(view.coreRules).toHaveLength(6)
  })

  it('changes settings with a strict PATCH, and the prompt follows', async () => {
    const t = await testApp()
    const patch = (body: unknown) => t.call('PATCH', '/v1/assistant', { token: t.admin, body })
    expect((await patch({ limits: { asksPerDay: 0 } })).status).toBe(400)
    expect((await patch({ owner: 'Sam' })).status).toBe(400)
    expect((await patch({ rules: [{ text: 'two\nlines' }] })).status).toBe(400)
    const res = await patch({
      rules: [{ text: 'Answer in one line.' }],
      limits: { memoryTurns: 2 },
      tools: { 'assistant.rules': false },
    })
    expect(res.status).toBe(200)
    const view = (await res.json()) as {
      settings: AssistantSettings
      system: string
      tools: unknown[]
    }
    expect(view.settings.rules).toEqual([
      expect.objectContaining({ text: 'Answer in one line.', on: true, from: 'hub' }),
    ])
    expect(view.settings.limits).toEqual({ asksPerDay: 50, memoryTurns: 2 })
    expect(view.system).toContain('- Answer in one line.')
    expect(view.system).not.toContain('assistant_rules')
  })

  it('lets the assistant list, add and switch rules through its tool', async () => {
    const t = await testApp()
    await t.assistant.store.update({ rules: [] })
    const run = (input: unknown) => t.host.call('assistant.rules', input)
    expect(await run({ action: 'add', text: 'From now on, use bullets.' })).toMatchObject({
      ok: true,
      output: { rule: { text: 'From now on, use bullets.', from: 'chat' } },
    })
    expect(await run({ action: 'off', id: '1' })).toMatchObject({
      ok: true,
      output: { rule: { on: false } },
    })
    expect(await run({ action: 'list' })).toMatchObject({
      ok: true,
      output: { rules: [{ n: 1, text: 'From now on, use bullets.', on: false }] },
    })
    expect(await run({ action: 'on' })).toMatchObject({
      ok: false,
      status: 422,
      error: 'missing_id',
    })
    expect(await run({ action: 'add', text: ' ' })).toMatchObject({
      ok: false,
      error: 'empty_rule',
    })
  })
})
