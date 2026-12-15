import {
  definePlugin,
  defineManifest,
  defineAction,
  implement,
  ActionError,
  type ActionImpl,
} from '@silas/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  AssistantActions,
  memoryAction,
  proposeAction,
  rulesAction,
} from '../src/assistant/actions.ts'
import {
  buildSystem,
  claudeTools,
  DOOR_CHANGES,
  EXPLICIT_RULES,
  NO_TOOL_NAMES,
  MAX_STRICT_OPTIONAL,
  MAX_STRICT_TOOLS,
  MAX_STRICT_UNIONS,
  NEEDS_SETUP,
  STRICT_TOOLS_LIMIT,
  LOG_REPORTS,
  NEVER_CLAIM,
  NO_TOOLS,
  sentStamp,
  strictCost,
  TONES,
  toolGroups,
  userTurn,
  withStatuses,
} from '../src/assistant/prompt.ts'
import {
  cleanSettings,
  COACH_TONES,
  defaultSettings,
  MAX_RULES,
  type AssistantSettings,
} from '../src/assistant/settings.ts'
import { AssistantStore } from '../src/assistant/store.ts'
import { openDatabase, type Db } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { silentLogger, testApp, testProfile } from './helpers.ts'

const TODAY = '2026-11-03'

/** A synthetic plugin's action, "lamp.<name>". */
const lampAction = (name: string, input: z.ZodObject = z.object({}), label?: string) =>
  implement(
    defineAction({
      name: `lamp.${name}`,
      ...(label === undefined ? {} : { label }),
      description: `The lamp's ${name}.`,
      input,
      output: z.unknown(),
      mutates: true,
    }),
    () => ({ ok: true }),
  )

/** A synthetic plugin with these actions. */
const lampPlugin = (actions: readonly ActionImpl[]) =>
  definePlugin({
    manifest: defineManifest({
      id: 'lamp',
      name: 'Lamp',
      version: '0.1.0',
      description: 'A desk lamp.',
      apiVersion: 1,
      experimental: 'It uses an unofficial API.',
    }),
    actions,
  })

const usagePlugin = definePlugin({
  manifest: defineManifest({
    id: 'usage',
    name: 'Usage',
    version: '0.1.0',
    description: 'Claude limits and API spend.',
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
    const limits = (asksPerDay: unknown, memoryTurns: unknown) => {
      const clean = cleanSettings({ limits: { asksPerDay, memoryTurns } }, TODAY).limits
      return { asksPerDay: clean.asksPerDay, memoryTurns: clean.memoryTurns }
    }
    // A Telegram turn's deadline (#194): 15 seconds to 10 minutes, 2 minutes by default.
    const turn = (turnSeconds: unknown) =>
      cleanSettings({ limits: { turnSeconds } }, TODAY).limits.turnSeconds
    expect([turn(1), turn(9999), turn('x'), turn(45.4)]).toEqual([15, 600, 120, 45])
    expect(limits(0, -3)).toEqual({ asksPerDay: 1, memoryTurns: 0 })
    expect(limits(9999, 25)).toEqual({ asksPerDay: 500, memoryTurns: 20 })
    expect(limits('x', undefined)).toEqual({ asksPerDay: 50, memoryTurns: 6 })
    expect(limits('12.6', 2.4)).toEqual({ asksPerDay: 13, memoryTurns: 2 })
    // Number('') and Number(null) are 0, so v0.1 clamps them to the minimum.
    expect(limits('', null)).toEqual({ asksPerDay: 1, memoryTurns: 0 })
    expect(
      cleanSettings({ model: { maxTokens: 100, model: 'gpt', effort: 'max' } }, TODAY).model,
    ).toEqual({
      chat: 'claude-haiku-5-5',
      escalation: 'claude-sonnet-5-5',
      effort: 'max',
      maxTokens: 1024,
    })
  })

  it('reads a row from before routing: its one model becomes the escalation model', () => {
    const s = cleanSettings({ model: { model: 'claude-opus-5-5', effort: 'high' } }, TODAY)
    expect(s.model).toEqual({
      chat: 'claude-haiku-5-5',
      escalation: 'claude-opus-5-5',
      effort: 'high',
      maxTokens: 4096,
    })
    expect(s.escalation).toMatchObject({ on: true, longChars: 600, sticky: true })
    const e = cleanSettings(
      { escalation: { on: false, words: [' Plan ', 'plan', '', 7], longChars: 1, sticky: 'x' } },
      TODAY,
    ).escalation
    expect(e).toEqual({ on: false, words: ['Plan', '7'], longChars: 50, sticky: true })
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

  it('keeps only switched-off tools with real names, and drops fields no longer used', () => {
    const s = cleanSettings(
      {
        tools: { 'hue.mood': false, 'usage.status': true, 'Bad Name': false, nodot: false },
        areas: { usage: 'core' },
      },
      TODAY,
    )
    expect(s.tools).toEqual({ 'hue.mood': false })
    expect(s).not.toHaveProperty('areas')
  })

  it('starts with v0.1’s two style rules, with fixed ids', () => {
    const s = defaultSettings(TODAY)
    expect(s.rules.map((r) => [r.id, r.from])).toEqual([
      ['default-1', 'default'],
      ['default-2', 'default'],
    ])
    expect(s.limits).toEqual({
      asksPerDay: 50,
      memoryTurns: 6,
      turnSeconds: 120,
      memoryTokens: 600,
    })
    expect(s.model).toEqual({
      chat: 'claude-haiku-5-5',
      escalation: 'claude-sonnet-5-5',
      effort: 'low',
      maxTokens: 4096,
    })
    expect(s.aboutMe).toBe(false)
    expect(s.aboutMeConverted).toBe(false)
    expect([s.name, s.voice]).toEqual(['Silas', ''])
    expect(s.coach).toEqual({ tone: 'gentle' })
  })

  it('reads an unknown tone as gentle, and the old door-bound style rule as the new one', () => {
    const old =
      'Write for a Telegram chat: plain and brief, one to three short sentences or a short bullet list, no headers or tables. **Bold** is fine sparingly.'
    const saved = cleanSettings(
      { rules: [{ id: 'default-2', text: old, from: 'default' }], coach: { tone: 'stern' } },
      TODAY,
    )
    expect(saved.rules[0]?.text).toMatch(/^Write for a chat: plain and brief/)
    expect(saved.coach).toEqual({ tone: 'gentle' })
    // One the owner made their own stays as it is.
    const edited = cleanSettings({ rules: [{ id: 'default-2', text: old, from: 'hub' }] }, TODAY)
    expect(edited.rules[0]?.text).toBe(old)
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
      "There are already 50 rules. Remove one on the hub's Silas page first.",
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

  it('keeps every one of several changes made at once', async () => {
    const store = await openStore()
    await store.update({ rules: [] })
    // Two rules from one reply: each starts before the other is saved.
    const added = await Promise.all([
      store.addRule('Always answer in one line', 'chat'),
      store.addRule('Never use emoji', 'chat'),
    ])
    expect(added.map((a) => a.rule.text)).toEqual(['Always answer in one line', 'Never use emoji'])
    expect(store.get().rules.map((r) => r.text)).toEqual([
      'Always answer in one line',
      'Never use emoji',
    ])
    // A settings change beside a rule change: neither undoes the other.
    await Promise.all([store.update({ limits: { memoryTurns: 3 } }), store.setRule('1', false)])
    expect(store.get().limits.memoryTurns).toBe(3)
    expect(store.get().rules.map((r) => r.on)).toEqual([false, true])
    expect((await openStore()).get()).toEqual(store.get())
  })

  it('drops the switch-offs the masters card replaces, keeping one saved just before', async () => {
    const store = await openStore()
    await store.update({ tools: { 'lamp.set': false } })
    // The hub saves a second switch-off while the masters card's `may` drops the first. The
    // drop reads the settings in its own turn, after that save, so it undoes nothing.
    await Promise.all([
      store.update({ tools: { 'lamp.set': false, 'lamp.mood': false } }),
      store.dropTools(['lamp.set']),
    ])
    expect(store.get().tools).toEqual({ 'lamp.mood': false })
    expect((await openStore()).get().tools).toEqual({ 'lamp.mood': false })
  })
})

const settingsWith = (patch: Partial<AssistantSettings> = {}): AssistantSettings => ({
  ...defaultSettings(TODAY),
  rules: [],
  ...patch,
})

const LAMP = lampPlugin([lampAction('set', z.object({}), 'Lights'), lampAction('mood')])
const PLUGINS = [LAMP, usagePlugin]
const ACTIONS = PLUGINS.flatMap((p) => p.actions)

describe('toolGroups', () => {
  it('lists each plugin in the plugins’ order, one with no tools empty, then the assistant’s own', async () => {
    const own = new AssistantActions({
      store: await openStore(),
      assistant: () => {
        throw new Error('not used')
      },
      proposals: { propose: () => Promise.reject(new Error('not used')) },
    }).actions
    const empty = definePlugin({
      manifest: defineManifest({
        id: 'empty',
        name: 'Empty',
        version: '0.1.0',
        description: 'No tools.',
        apiVersion: 1,
      }),
    })
    const groups = toolGroups({
      plugins: [...PLUGINS, empty],
      actions: [...ACTIONS, ...own],
      settings: settingsWith({ tools: { 'lamp.mood': false } }),
    })
    expect(groups.map((g) => [g.key, g.tools.map((t) => [t.action, t.on])])).toEqual([
      [
        'lamp',
        [
          ['lamp.set', true],
          ['lamp.mood', false],
        ],
      ],
      ['usage', [['usage.status', true]]],
      // Kept so the prompt can name it (#1063).
      ['empty', []],
      [
        'assistant',
        [
          ['assistant.rules', true],
          ['assistant.propose', true],
          // In a plan turn's prompt only (#999): the assistant leaves it out of every other.
          ['assistant.planEdit', true],
        ],
      ],
    ])
    expect(groups[0]).toMatchObject({
      name: 'Lamp',
      about: 'A desk lamp',
      experimental: 'It uses an unofficial API.',
    })
    expect(groups[0]?.tools[0]).toEqual({
      action: 'lamp.set',
      tool: 'lamp_set',
      label: 'Lights',
      description: "The lamp's set.",
      on: true,
      may: 'ask',
      everyday: false,
    })
    expect(groups[1]).not.toHaveProperty('experimental')
  })
})

describe('claudeTools', () => {
  it('sends no tool strict on a turn by default (#1387)', async () => {
    const withInput = (i: number) => lampAction(`set_${String(i)}`, z.object({ value: z.string() }))
    const actions = [lampAction('status'), withInput(0), withInput(1)]
    const t = await testApp({ plugins: [lampPlugin(actions)], respond: () => ({ text: 'Done.' }) })
    await t.assistant.ask('hub', 'hub', 'set the lamp', AbortSignal.timeout(10_000))
    const tools = (t.fakeAi.requests[0]?.tools ?? []).filter((x) => 'input_schema' in x)
    expect(tools.map((x) => x.name)).toEqual(
      expect.arrayContaining(['lamp_status', 'lamp_set_0', 'lamp_set_1']),
    )
    expect(MAX_STRICT_TOOLS).toBe(0)
    expect(tools.filter((x) => x.strict === true).map((x) => x.name)).toEqual([])
    // The same tools with strict mode on would make the lamp's two that take input strict.
    const groups = toolGroups({ plugins: [lampPlugin(actions)], actions, settings: settingsWith() })
    const on = claudeTools(
      groups,
      (name) => actions.find((a) => a.contract.name === name),
      STRICT_TOOLS_LIMIT,
    )
    expect(on.filter((x) => x.strict === true).map((x) => x.name)).toEqual([
      'lamp_set_0',
      'lamp_set_1',
    ])
  })

  it('marks at most 20 tools strict, the ones that take input, in prompt order', () => {
    const withInput = (i: number) => lampAction(`set_${String(i)}`, z.object({ value: z.string() }))
    const actions = [lampAction('status'), ...Array.from({ length: 24 }, (_, i) => withInput(i))]
    const groups = toolGroups({
      plugins: [lampPlugin(actions)],
      actions,
      settings: settingsWith(),
    })
    const tools = claudeTools(
      groups,
      (name) => actions.find((a) => a.contract.name === name),
      STRICT_TOOLS_LIMIT,
    )
    expect(tools).toHaveLength(25)
    expect(tools.filter((t) => t.strict === true)).toHaveLength(STRICT_TOOLS_LIMIT)
    // Strict mode off (the default, #1387): the same tools, none strict.
    expect(
      claudeTools(groups, (name) => actions.find((a) => a.contract.name === name)).filter(
        (t) => t.strict === true,
      ),
    ).toEqual([])
    expect(tools.map((t) => t.strict === true)).toEqual([
      false,
      ...Array<boolean>(20).fill(true),
      ...Array<boolean>(4).fill(false),
    ])
    // Every tool keeps the same closed schema, strict or not.
    expect(tools[24]?.input_schema).toEqual(tools[1]?.input_schema)
  })

  it('keeps strict tools within 24 optional and 16 union-typed parameters in all', () => {
    // Each has 5 objects with one optional field (a strict tool's most per object,
    // tool-order.test.ts): 4 fit the optional budget.
    const part = z.object({ v: z.string().optional() })
    const optional = (i: number) =>
      lampAction(`opt_${String(i)}`, z.object({ a: part, b: part, c: part, d: part, e: part }))
    // Each has 2 required nullable fields: unions without optionals.
    const nullable = (i: number) =>
      lampAction(
        `null_${String(i)}`,
        z.object({ x: z.string().nullable(), y: z.number().nullable() }),
      )
    const actions = [
      ...Array.from({ length: 6 }, (_, i) => optional(i)),
      ...Array.from({ length: 10 }, (_, i) => nullable(i)),
    ]
    const groups = toolGroups({
      plugins: [lampPlugin(actions)],
      actions,
      settings: settingsWith(),
    })
    const tools = claudeTools(
      groups,
      (name) => actions.find((a) => a.contract.name === name),
      STRICT_TOOLS_LIMIT,
    )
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
    expect(strictCost(toolsByName(tools, 'lamp_opt_0'))).toEqual({ optional: 5, unions: 0 })
    // 4 optional tools (20 optional), then 8 nullable ones (16 unions).
    expect(strict.map((t) => t.name)).toEqual([
      ...[0, 1, 2, 3].map((i) => `lamp_opt_${String(i)}`),
      ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => `lamp_null_${String(i)}`),
    ])
    expect(tools).toHaveLength(16)
  })
})

const toolsByName = (tools: readonly { name: string; input_schema: unknown }[], name: string) =>
  tools.find((t) => t.name === name)?.input_schema

/** A rule as the prompt states it: its first letter upper case. */
const sentence = (r: string): string => r.charAt(0).toUpperCase() + r.slice(1)

describe('buildSystem', () => {
  const owner = testProfile({
    name: 'Sam',
    timeZone: 'Europe/Oslo',
    units: { weight: 'lb', length: 'in', temperature: 'f' },
  })

  it('lists the areas and rules, and leaves out switched-off tools, empty areas, and the rules rule without its tool', () => {
    const settings = settingsWith({
      tools: { 'lamp.set': false, 'lamp.mood': false },
      rules: [
        { id: 'a', text: 'Keep it short.', on: true, from: 'hub', added: TODAY },
        { id: 'b', text: 'Off one.', on: false, from: 'hub', added: TODAY },
      ],
    })
    const groups = toolGroups({ plugins: PLUGINS, actions: ACTIONS, settings })
    const system = buildSystem(groups, settings, owner)
    expect(system).toMatch(/^You are Silas, Sam's coach for focus, routines and habits\. /)
    expect(system).not.toContain('Your voice')
    expect(system).not.toContain('- Lamp:')
    expect(system).toContain('- Usage: Claude limits and API spend: usage_status')
    expect(system).not.toContain('assistant_rules')
    expect(system).toContain("\n\nSam's own rules (follow these too")
    expect(system).toContain('- Keep it short.')
    expect(system).not.toContain('Off one.')
    expect(system).toContain(
      "- Give times in Sam's time zone (Europe/Oslo) and use their units: weight in lb, length in in, temperature in °F.",
    )
  })

  it('says how each door runs changes, and never to name a tool or a setting key (#1119)', () => {
    const settings = settingsWith({})
    const system = buildSystem(
      toolGroups({ plugins: PLUGINS, actions: ACTIONS, settings }),
      settings,
      owner,
    )
    // Core's rule in plain words, so "why did I have to press Save?" isn't answered with a guess.
    expect(system).toContain(`- ${DOOR_CHANGES.replaceAll('{owner}', 'Sam')}`)
    expect(system).toContain("is core's rule, never a portal's setting")
    expect(system).toContain(`- ${NO_TOOL_NAMES.replaceAll('{owner}', 'Sam')}`)
  })

  it('names "the owner" until the profile has a name, and adds the about-me only when asked', () => {
    const nameless = testProfile({ name: '', aboutMe: 'Likes tea.' })
    const groups = toolGroups({ plugins: PLUGINS, actions: ACTIONS, settings: settingsWith() })
    const plain = buildSystem(
      groups,
      settingsWith({ rules: [{ id: 'a', text: 'Be kind.', on: true, from: 'hub', added: TODAY }] }),
      nameless,
    )
    expect(plain).toMatch(/^You are Silas, the owner's coach/)
    expect(plain).toContain("\n- The owner won't name the portal.")
    expect(plain).toContain("\n\nThe owner's own rules (follow these too")
    expect(plain).not.toContain('Likes tea.')
    expect(buildSystem(groups, settingsWith({ aboutMe: true }), nameless)).toContain(
      '<owner_profile>\nAbout them, in their own words: Likes tea.\n</owner_profile>',
    )
  })

  describe('a portal with no tools for Silas (#1063)', () => {
    // Every action is `tool: false`: the widget's and other portals'.
    const SENSOR = definePlugin({
      manifest: defineManifest({
        id: 'sensor',
        name: 'Sensor',
        version: '0.1.0',
        description: 'Whether the room is busy.',
        apiVersion: 1,
      }),
      actions: [
        implement(
          defineAction({
            name: 'sensor.status',
            description: 'For the widget.',
            input: z.object({}),
            output: z.unknown(),
            tool: false,
          }),
          () => ({}),
        ),
      ],
    })
    const plugins = [...PLUGINS, SENSOR]
    const actions = plugins.flatMap((p) => p.actions)
    const settings = settingsWith()
    const groups = () => toolGroups({ plugins, actions, settings })

    it('names it with its about line and the rule, and with its step when it needs setup', () => {
      const system = buildSystem(groups(), settings, owner)
      expect(system).toContain(`- Sensor: Whether the room is busy (${NO_TOOLS})`)
      expect(system).toContain(
        `- A portal marked "${NO_TOOLS}" exists, but you can't read or change it. When a question belongs to it, name that portal and say Sam reads it in its widget; never say no portal covers it.`,
      )
      // Not attached to the message, it is still named the same way.
      expect(buildSystem(groups(), settings, owner, new Set(['usage']))).toContain(
        `- Sensor: Whether the room is busy (${NO_TOOLS})`,
      )
      const step = 'Pick the room on the Sensor page.'
      const setUp = buildSystem(
        withStatuses(groups(), new Map([['sensor', { state: 'needs-setup', step }]])),
        settings,
        owner,
      )
      expect(setUp).toContain(`- Sensor: Whether the room is busy (${NEEDS_SETUP}: ${step})`)
      expect(setUp).toContain(`- A portal marked "${NEEDS_SETUP}" can't be used`)
      expect(setUp).not.toContain(NO_TOOLS)
    })

    it('gives the same system prompt, byte for byte, for the same portals and states', () => {
      const states = new Map([['sensor', { state: 'needs-setup' as const, step: 'Pick a room.' }]])
      for (const s of [new Map(), states]) {
        expect(buildSystem(withStatuses(groups(), s), settings, owner)).toBe(
          buildSystem(withStatuses(groups(), s), settings, owner),
        )
      }
    })
  })

  it('starts each message with the owner’s date and time, as v0.1 does', () => {
    expect(userTurn('Lights off', new Date('2026-11-03T18:05:00Z'), 'Europe/Oslo')).toBe(
      '[Now: Tuesday, November 3, 2026 at 7:05 PM]\nLights off',
    )
  })

  it('stamps an earlier question with its day in the owner’s time zone, not UTC’s (#637)', () => {
    // 8:40 PM on the 16th in Denver is already the 17th in UTC.
    const at = new Date('2026-11-17T03:40:00Z')
    expect(sentStamp(at, new Date('2026-11-17T19:05:00Z'), 'America/Denver')).toBe(
      '[Mon Nov 16, 8:40 PM, an earlier day]',
    )
    expect(sentStamp(at, new Date('2026-11-17T05:00:00Z'), 'America/Denver')).toBe(
      '[Mon Nov 16, 8:40 PM, today]',
    )
  })
})

describe('the coach prompt (#144)', () => {
  const owner = testProfile({ name: 'Sam' })
  // Core's own rules tool, so its line is in the prompt.
  const RULES = implement(rulesAction, () => ({}))
  const PROPOSE = implement(proposeAction, () => ({ id: 1, state: 'pending', expires: '' }))
  const MEMORY = implement(memoryAction, () => ({}))
  const system = (patch: Partial<AssistantSettings> = {}) => {
    const settings = { ...defaultSettings(TODAY), ...patch }
    return buildSystem(
      toolGroups({ plugins: PLUGINS, actions: [...ACTIONS, RULES, MEMORY, PROPOSE], settings }),
      settings,
      owner,
    )
  }

  it('frames Silas as a coach across the portals, naming no door and no widget', () => {
    // The default settings, with the built-in style rules.
    const text = system()
    expect(text).toMatch(
      /^You are Silas, Sam's coach for focus, routines and habits\. Your tone is gentle: .+\n\nYou coach Sam across the portals of Silas Portals, .+ you reach each portal only through its tools:\n- Lamp: /,
    )
    // The rule on how each door runs changes (#1119) names every door alike; nothing else does.
    const door = sentence(DOOR_CHANGES.replaceAll('{owner}', 'Sam'))
    expect(text).toContain(door)
    expect(text.replace(door, '')).not.toMatch(/widget|butler|telegram/i)
    // Core's own tools are no portal: they get their own list.
    expect(text).toContain(
      '- Usage: Claude limits and API spend: usage_status\n\nYour own tools, apart from the portals:\n- Core: your rules and memory, ',
    )
    expect(text).toContain('- Keep it short: one to three sentences, and one suggestion at a time.')
    // The proposals line is in with #148's tool, and "remember …" is a fact, never a rule (#152).
    expect(text).toContain('suggest it as a proposal with assistant_propose')
    // The explicit path and the inbox stay apart (#148).
    expect(text).toContain(
      'a rule Sam asks for ("from now on …") is saved with assistant_rules, and an automation Sam asks for is never filed with assistant_propose either',
    )
    expect(text).toContain('Use assistant_propose only for what you think of yourself')
    // With the propose tool off, both of its lines go.
    expect(system({ tools: { 'assistant.propose': false } })).not.toContain('assistant_propose')
    expect(text).toContain(
      '"Remember …" asks you to keep a fact, never a rule: save it with assistant_memory only when Sam says so in this message',
    )
    expect(text).toContain('it is a rule: save it with assistant_rules, never as a fact.')
    // What Silas notices by itself is a memory proposal (ADR-0076 decision 4): a lasting fact,
    // at most one a reply after the answer, and never one Sam declined (#1390).
    expect(text).toContain(
      "When Sam mentions in passing a lasting fact about Sam's own life that would help you later",
    )
    expect(text).toContain('suggest keeping it: call assistant_propose with kind memory')
    expect(text).toContain('At most one suggestion in a reply.')
    expect(text).toContain('that Sam declined it before, drop it and say nothing about it.')
    // With the rules tool off, the "remember to …" hint goes with it; the memory line stays.
    const off = system({ tools: { 'assistant.rules': false } })
    expect(off).toContain('"Remember …" asks you to keep a fact')
    expect(off).not.toMatch(/assistant_rules/)
    // With the memory tool off, its line goes too.
    expect(system({ tools: { 'assistant.memory': false } })).not.toContain('assistant_memory')
    const none = system({
      tools: { 'assistant.rules': false, 'assistant.propose': false, 'assistant.memory': false },
    })
    expect(none).not.toMatch(/assistant_rules|assistant_propose|assistant_memory|Your own tools/)
  })

  it('keeps the never-claim, explicit-rules and never-shame lines with every tone', () => {
    for (const tone of COACH_TONES) {
      const text = system({ coach: { tone } })
      expect(text).toContain(TONES[tone])
      expect(TONES[tone]).not.toMatch(/shame|guilt|blame|lazy|fail/i)
      expect(text).toContain(`\n- ${NEVER_CLAIM}\n`)
      // A report of something that just happened is logged, not questioned (#1061).
      expect(text).toContain(`\n- ${LOG_REPORTS.replaceAll('{owner}', 'Sam')}\n`)
      expect(text).toContain(`\n- ${EXPLICIT_RULES.replaceAll('{owner}', 'Sam')}\n`)
      expect(text).toContain('Never shame, guilt or lecture Sam: a missed goal is information')
    }
  })

  it('says a plain report is logged without asking first, whatever the settings (#1144)', () => {
    const report =
      "that report is Sam asking in this message for it to be logged: log it with the portal's tool straight away"
    // A past day's reading is replaced only when the message names that day (#1398).
    const replace =
      "A new reading for a day that has one (a second weigh-in today, or one for a past day Sam's message names) replaces it: log it, then say what it replaced. A report that names no day is today's, even just after midnight."
    const patches: Partial<AssistantSettings>[] = [
      {},
      { coach: { tone: 'direct' } },
      { tools: { 'assistant.rules': false, 'assistant.propose': false } },
      { name: 'Ada', voice: 'Dry and brief.' },
    ]
    for (const patch of patches) {
      const text = system(patch)
      expect(text).toContain(report)
      expect(text).toContain('Never ask first whether to log it')
      expect(text).toContain(replace)
      // A value that looks wrong is still questioned.
      expect(text).toContain('Only a value that looks wrong')
    }
  })

  it('changes only the tone’s own sentence when the tone changes', () => {
    const gentle = system()
    const direct = system({ coach: { tone: 'direct' } })
    expect(direct).not.toBe(gentle)
    expect(direct.replace(TONES.direct, TONES.gentle)).toBe(gentle)
  })

  it('opens with a new name, and puts the voice after the rules, unable to override them', () => {
    const text = system({ name: 'Ada', voice: 'Dry and brief.' })
    expect(text).toMatch(/^You are Ada, Sam's coach/)
    expect(text).not.toContain('You are Silas')
    const voice = text.indexOf('Your voice, in Sam')
    expect(voice).toBeGreaterThan(text.indexOf(`- ${NEVER_CLAIM}`))
    expect(text.slice(voice)).toMatch(/^[^\n]*never overrides the rules above\): Dry and brief\./)
  })

  it('sends a byte-identical system prompt and tools across turns; the door goes in the turn', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2030-03-04T10:00:00Z'))
      const t = await testApp({ plugins: [LAMP], respond: () => ({ text: 'Done.' }) })
      await t.assistant.ask('telegram', 'c1', 'lamp?', AbortSignal.timeout(10_000))
      vi.setSystemTime(new Date('2030-03-04T15:30:00Z'))
      await t.assistant.ask('hub', 'hub', 'the lamp again', AbortSignal.timeout(10_000))
      const sent = t.fakeAi.requests.filter((p) => p.output_config?.format === undefined)
      expect(sent).toHaveLength(2)
      const [first, second] = sent.map((p) => JSON.stringify({ tools: p.tools, system: p.system }))
      expect(first).toBe(second)
      // Only the door rule (#1119) names doors, every one alike: not the door of this message.
      const door = JSON.stringify(sentence(DOOR_CHANGES.replaceAll('{owner}', 'the owner'))).slice(
        1,
        -1,
      )
      expect(first?.replace(door, '')).not.toMatch(/telegram|the hub|2030/i)
      expect(JSON.stringify(sent[0]?.messages)).toContain('at 10:00 AM, via Telegram]')
      expect(JSON.stringify(sent[1]?.messages)).toContain('at 3:30 PM, via the hub]')
    } finally {
      vi.useRealTimers()
    }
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
    // The plugin's area, then the rules tool. No tool is sent strict (#1387): the view shows the
    // tools as a turn sends them.
    expect(view.tools.map((x) => [x.name, x.strict])).toEqual([
      ['usage_status', undefined],
      ['assistant_rules', undefined],
      // Memory (#152).
      ['assistant_memory', undefined],
      ['assistant_propose', undefined],
      ['assistant_automations', undefined],
      // The console's tiles (#977).
      ['assistant_desktop', undefined],
      ['assistant_setTiles', undefined],
      // Reading back the days (#1000).
      ['assistant_days', undefined],
      ['assistant_noticed', undefined],
      // The timeline's query tools (#107): whole, with no search on this turn to defer them to.
      ['assistant_timeline', undefined],
      ['assistant_trend', undefined],
      ['assistant_compare', undefined],
      ['assistant_correlate', undefined],
    ])
    // With strict mode on, the tiles' write alone would be strict: a tool that takes no input
    // gains nothing from it, and one with two or more optional fields never gets it
    // (tool-order.test.ts).
    const on = claudeTools(
      t.assistant.prompt().groups,
      (name) => t.host.action(name),
      STRICT_TOOLS_LIMIT,
    )
    expect(on.filter((x) => x.strict === true).map((x) => x.name)).toEqual(['assistant_setTiles'])
    expect(view.system).toContain('- Usage: Claude limits and API spend: usage_status')
    expect(view.system).toBe(t.assistant.prompt().system)
    expect(view.userTurn).toMatch(/^\[.+\]\n<the message>$/)
    // The "Always follows" card: the built-in rules exactly as the prompt states them.
    expect(view.coreRules.length).toBeGreaterThan(5)
    for (const rule of view.coreRules) expect(view.system).toContain(`\n- ${rule}\n`)
  })

  it('changes settings with a strict PATCH, and the prompt follows', async () => {
    const t = await testApp()
    const patch = (body: unknown) => t.call('PATCH', '/v1/assistant', { token: t.admin, body })
    expect((await patch({ limits: { asksPerDay: 0 } })).status).toBe(400)
    expect((await patch({ owner: 'Sam' })).status).toBe(400)
    expect((await patch({ rules: [{ text: 'two\nlines' }] })).status).toBe(400)
    expect((await patch({ name: ' ' })).status).toBe(400)
    expect((await patch({ voice: 'two\nlines' })).status).toBe(400)
    expect((await patch({ coach: { tone: 'harsh' } })).status).toBe(400)
    const res = await patch({
      name: 'Ada',
      voice: 'Dry, warm and brief.',
      coach: { tone: 'direct' },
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
    expect(view.settings.limits).toEqual({
      asksPerDay: 50,
      memoryTurns: 2,
      turnSeconds: 120,
      memoryTokens: 600,
    })
    expect(view.system).toMatch(/^You are Ada, /)
    expect(view.system).toContain('never overrides the rules above): Dry, warm and brief.')
    expect(view.settings.coach).toEqual({ tone: 'direct' })
    expect(view.system).toContain(TONES.direct)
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
