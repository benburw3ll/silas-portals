import {
  ActionError,
  defineAction,
  defineCommand,
  defineEvent,
  defineJob,
  defineManifest,
  definePlugin,
  EventId,
  implement,
  SDK_API_VERSION,
  type PluginContext,
  type PluginDef,
} from '@silas/sdk'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { testDb } from '@silas/sdk/testing/db'
import { pino } from 'pino'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { echoed } from '../../../plugins/example/contract.ts'
import { EventBus } from '../src/events/bus.ts'
import { listPlugins } from '../src/ops/plugins.ts'
import { PluginHost } from '../src/plugins/host.ts'
import { PluginRegistry } from '../src/plugins/registry.ts'
import { strictSchema, toClaudeTool, toolName, toStrictTool } from '../src/plugins/tools.ts'
import {
  examplePlugin,
  fakeAi,
  MemoryLedger,
  silentLogger,
  testConfig,
  testProfile,
} from './helpers.ts'

const manifest = (id: string) =>
  defineManifest({
    id,
    name: id,
    version: '0.1.0',
    description: 'test',
    apiVersion: SDK_API_VERSION,
  })

const act = (name: string, input: z.ZodType = z.object({})) =>
  implement(defineAction({ name, description: 'test', input, output: z.object({}) }), () => ({}))

const plugin = (id: string, parts: Omit<Parameters<typeof definePlugin>[0], 'manifest'> = {}) =>
  definePlugin({ manifest: manifest(id), ...parts })

function hostFor(plugins: readonly PluginDef[], log = silentLogger()) {
  const bus = new EventBus(silentLogger())
  const { ai } = fakeAi()
  return {
    bus,
    host: new PluginHost(new PluginRegistry(plugins), {
      bus,
      log,
      ai,
      profile: () => testProfile(),
    }),
  }
}

describe('PluginRegistry', () => {
  const ev = (topic: string) => defineEvent({ topic, description: 'x', payload: z.object({}) })
  const job = (name: string) =>
    defineJob({ name, description: 'x', schedule: '* * * * *', run: () => undefined })
  const cmd = (command: string) =>
    defineCommand({ command, description: 'x', run: () => ({ text: 'x' }) })

  it.each<[string, PluginDef[], RegExp]>([
    ['a reserved id', [plugin('core')], /reserved/],
    ['a duplicate id', [plugin('a'), plugin('a')], /same id/],
    [
      'another plugin API',
      [definePlugin({ manifest: { ...manifest('a'), apiVersion: 99 } })],
      /plugin API 99/,
    ],
    ['an action outside its prefix', [plugin('a', { actions: [act('b.x')] })], /start with "a\."/],
    ['a duplicate action', [plugin('a', { actions: [act('a.x'), act('a.x')] })], /twice/],
    ['a non-object input', [plugin('a', { actions: [act('a.x', z.string())] })], /z\.object/],
    [
      'a schema JSON Schema cannot express',
      [plugin('a', { actions: [act('a.x', z.object({ when: z.date() }))] })],
      /can't express/,
    ],
    ['an event outside its prefix', [plugin('a', { events: [ev('b.x')] })], /start with "a\."/],
    [
      'a named event with free text in its payload',
      [
        plugin('a', {
          events: [
            defineEvent({
              topic: 'a.logged',
              description: 'x',
              payload: z.object({ id: EventId, note: z.string() }),
            }),
          ],
        }),
      ],
      /ids \(EventId\), numbers, switches, enums, dates and times only: "note"/,
    ],
    ['a duplicate job', [plugin('a', { jobs: [job('a.x'), job('a.x')] })], /twice/],
    ["one of core's Telegram commands", [plugin('a', { commands: [cmd('help')] })], /core's own/],
    ["core's /finding command", [plugin('a', { commands: [cmd('finding')] })], /core's own/],
    ["the id core's Groq keys live under", [plugin('groq')], /reserved/],
    ['a duplicate command', [plugin('a', { commands: [cmd('x'), cmd('x')] })], /twice/],
    [
      "another plugin's command",
      [plugin('a', { commands: [cmd('x')] }), plugin('b', { commands: [cmd('x')] })],
      /already "a"'s/,
    ],
    [
      'a command Telegram would refuse',
      [plugin('a', { commands: [{ ...cmd('x'), command: 'Not-This' }] })],
      /valid Telegram command/,
    ],
  ])('refuses %s', (_, plugins, error) => {
    expect(() => new PluginRegistry(plugins)).toThrow(error)
  })

  it('refuses a command name defineCommand would not accept', () => {
    expect(() => cmd('/x')).toThrow(/without the slash/)
    expect(() => cmd('x'.repeat(33))).toThrow(/at most 32/)
  })

  it('indexes the example plugin and its migrations', () => {
    const r = new PluginRegistry([examplePlugin])
    expect(r.actions.map((a) => a.contract.name)).toEqual([
      'example.echo',
      'example.convert',
      'example.ask',
      'example.addNote',
      'example.notes',
      'example.nudge',
      'example.fakeCue',
      'example.fakeLock',
      'example.fakeUnlock',
    ])
    expect(r.event('example.echoed')).toBe(echoed)
    expect(r.jobs.map((j) => j.name)).toEqual(['example.heartbeat'])
    expect(r.commands.map((c) => [c.pluginId, c.def.command])).toEqual([['example', 'echo']])
    expect(r.alerts.map((a) => a.name)).toEqual(['example.reminder'])
    expect(r.command('echo')?.pluginId).toBe('example')
    expect(r.migrationSources()).toEqual([
      {
        owner: 'example',
        dir: expect.stringMatching(/plugins[\\/]example[\\/]migrations/) as string,
      },
    ])
  })

  it('adds plugin migration folders', () => {
    const dir = join(tmpdir(), 'a', 'migrations')
    const r = new PluginRegistry([
      definePlugin({ manifest: manifest('a'), migrations: pathToFileURL(dir) }),
    ])
    expect(r.migrationSources()).toEqual([{ owner: 'a', dir }])
  })
})

describe('PluginHost.call', () => {
  it('runs an action and publishes what it emits', async () => {
    const { host, bus } = hostFor([examplePlugin])
    expect(await host.call('example.echo', { text: 'hi', times: 2 })).toEqual({
      ok: true,
      output: { text: 'hi hi' },
    })
    expect(bus.retainedFor(['example.*'])).toMatchObject([
      { topic: 'example.echoed', payload: { length: 5 } },
    ])
  })

  it('answers unknown actions and bad input', async () => {
    const { host } = hostFor([examplePlugin])
    expect(await host.call('example.nope', {})).toEqual({
      ok: false,
      status: 404,
      error: 'unknown_action',
    })
    const bad = await host.call('example.echo', { text: '' })
    expect(bad).toMatchObject({ ok: false, status: 400, error: 'invalid_input' })
    expect(bad.ok ? [] : bad.issues?.map((i) => i.path)).toEqual([['text']])
  })

  it('passes expected errors on with their code and message', async () => {
    const { host } = hostFor([examplePlugin])
    expect(await host.call('example.echo', { text: '  ' })).toEqual({
      ok: false,
      status: 422,
      error: 'blank_text',
      message: 'The text is only whitespace.',
    })
  })

  it('hides unexpected errors and results that break the contract', async () => {
    const broken = definePlugin({
      manifest: manifest('a'),
      actions: [
        implement(
          defineAction({
            name: 'a.throws',
            description: 'x',
            input: z.object({}),
            output: z.object({}),
          }),
          () => {
            throw new Error('internal detail')
          },
        ),
        implement(
          defineAction({
            name: 'a.wrong',
            description: 'x',
            input: z.object({}),
            output: z.object({ n: z.number() }),
          }),
          () => ({ n: Number.NaN }),
        ),
      ],
    })
    const { host } = hostFor([broken])
    expect(await host.call('a.throws', {})).toEqual({
      ok: false,
      status: 500,
      error: 'action_failed',
    })
    // With the issues (#206): where and what, never the value.
    expect(await host.call('a.wrong', {})).toEqual({
      ok: false,
      status: 500,
      error: 'invalid_output',
      issues: [
        {
          path: ['n'],
          code: 'invalid_type',
          message: 'Invalid input: expected number, received NaN',
        },
      ],
    })
  })

  it('stops waiting at the time limit, on the caller abort, and on shutdown', async () => {
    const hang = new Promise<never>(() => undefined)
    const slow = definePlugin({
      manifest: manifest('a'),
      actions: [
        implement(
          defineAction({
            name: 'a.slow',
            description: 'x',
            input: z.object({}),
            output: z.object({}),
            timeoutMs: 20,
          }),
          () => hang,
        ),
      ],
    })
    const { host } = hostFor([slow])
    expect(await host.call('a.slow', {})).toMatchObject({ status: 504, error: 'timeout' })

    const caller = new AbortController()
    const call = host.call('a.slow', {}, { signal: caller.signal })
    caller.abort()
    expect(await call).toMatchObject({ status: 503, error: 'aborted' })

    const pending = host.call('a.slow', {})
    host.stop()
    expect(await pending).toMatchObject({ status: 503, error: 'aborted' })
  })

  it('lets a plugin emit only its own registered events', async () => {
    const unlisted = defineEvent({ topic: 'a.unlisted', description: 'x', payload: z.object({}) })
    const emitter = (name: string, emit: (ctx: PluginContext) => void) =>
      implement(
        defineAction({ name, description: 'x', input: z.object({}), output: z.object({}) }),
        (_, ctx) => {
          emit(ctx)
          return {}
        },
      )
    const sneaky = definePlugin({
      manifest: manifest('a'),
      actions: [
        emitter('a.foreign', (ctx) => {
          ctx.emit(echoed, { length: 1, at: new Date().toISOString() })
        }),
        emitter('a.unlisted', (ctx) => {
          ctx.emit(unlisted, {})
        }),
      ],
    })
    const { host, bus } = hostFor([sneaky, examplePlugin])
    expect(await host.call('a.foreign', {})).toMatchObject({ status: 500 })
    expect(await host.call('a.unlisted', {})).toMatchObject({ status: 500 })
    expect(bus.retainedFor(['*'])).toEqual([])
  })

  it('drops a payload with a field outside its schema, or of the wrong type, and logs it', async () => {
    const logged = defineEvent({
      topic: 'a.logged',
      description: 'x',
      payload: z.object({ id: EventId, count: z.int() }),
      retain: false,
    })
    const emits = (name: string, payload: object) =>
      implement(
        defineAction({ name, description: 'x', input: z.object({}), output: z.object({}) }),
        (_, ctx) => {
          ctx.emit(logged, payload as never)
          return {}
        },
      )
    interface Line {
      level: number
      topic?: string
      problems?: string[]
      msg?: string
    }
    const lines: Line[] = []
    const log = pino({ level: 'info' }, { write: (s: string) => lines.push(JSON.parse(s) as Line) })
    const { host, bus } = hostFor(
      [
        plugin('a', {
          actions: [
            emits('a.extra', { id: 'h1', count: 1, note: 'synthetic text' }),
            emits('a.wrongType', { id: 'h1', count: 'one' }),
            emits('a.fine', { id: 'h1', count: 1 }),
          ],
          events: [logged],
        }),
      ],
      log,
    )
    const seen: unknown[] = []
    bus.subscribe(['a.*'], (e) => seen.push(e.payload))
    // The call goes on: what the event reports is already saved, and a retry would save it twice.
    expect(await host.call('a.extra', {})).toEqual({ ok: true, output: {} })
    expect(await host.call('a.wrongType', {})).toEqual({ ok: true, output: {} })
    expect(seen).toEqual([])
    const refused = lines.filter((l) => l.msg === 'event refused')
    expect(refused.map((l) => [l.level, l.topic, l.problems])).toEqual([
      [50, 'a.logged', ['note: not in the schema']],
      [50, 'a.logged', ['count: expected number']],
    ])
    // The log names fields, never their values.
    expect(JSON.stringify(lines)).not.toContain('synthetic text')
    expect(await host.call('a.fine', {})).toEqual({ ok: true, output: {} })
    expect(seen).toEqual([{ id: 'h1', count: 1 }])
  })

  it('treats ActionError from the SDK as expected', () => {
    expect(new ActionError('x', 'y')).toBeInstanceOf(Error)
  })
})

describe('ctx.ai during an action call (#138)', () => {
  const question = { maxTokens: 50, messages: [{ role: 'user' as const, content: 'hi' }] }

  /** An action that reaches ctx.ai through a helper, after waiting on `gate` when asked to. */
  function setup(gate: Promise<unknown> = Promise.resolve()) {
    const think = async (ctx: PluginContext) => (await ctx.ai.ask(question)).text
    const thinker = plugin('thinker', {
      actions: [
        implement(
          defineAction({
            name: 'thinker.think',
            description: 'test',
            input: z.object({ wait: z.boolean().default(false) }),
            output: z.object({ text: z.string() }),
          }),
          async ({ wait }, ctx) => {
            if (wait) await gate
            return { text: await think(ctx) }
          },
        ),
      ],
    })
    const ledger = new MemoryLedger()
    const { ai, fake } = fakeAi({ ledger, respond: () => ({ text: 'thought' }) })
    const host = new PluginHost(new PluginRegistry([thinker]), {
      bus: new EventBus(silentLogger()),
      log: silentLogger(),
      ai,
      profile: () => testProfile(),
    })
    return { host, ai, fake, ledger }
  }

  it('refuses AI for an assistant tool, MCP or automation, even through a helper', async () => {
    const { host, fake, ledger } = setup()
    for (const via of ['assistant', 'mcp', 'automation'] as const) {
      // An answer with a code, not a 500 (ADR-0026).
      expect(await host.call('thinker.think', {}, { via })).toMatchObject({
        ok: false,
        status: 409,
        error: 'no_ai',
      })
    }
    // Refused before anything was reserved, sent or recorded.
    expect(fake.requests).toEqual([])
    expect(ledger.entries).toEqual([])
    for (const via of ['http', 'command', undefined] as const) {
      expect(await host.call('thinker.think', {}, via === undefined ? {} : { via })).toEqual({
        ok: true,
        output: { text: 'thought' },
      })
    }
    expect(ledger.entries.map((e) => e.source)).toEqual([
      'core:thinker',
      'core:thinker',
      'core:thinker',
    ])
  })

  it('names the action and the caller, and still answers usage', async () => {
    const { ai } = setup()
    const tool = ai.forPlugin('thinker', new AbortController().signal, {
      action: 'thinker.think',
      via: 'assistant',
    })
    const refusal = 'thinker.think asked for AI during an assistant tool call.'
    await expect(tool.ask(question)).rejects.toThrow(refusal)
    await expect(tool.askJson(z.object({ a: z.string() }), question)).rejects.toThrow(refusal)
    expect(await tool.usage()).toMatchObject({ todayCalls: 0 })
  })

  it('does not leak: a widget call made while a tool call waits still gets its AI', async () => {
    const gate = Promise.withResolvers<undefined>()
    const { host, fake } = setup(gate.promise)
    const tool = host.call('thinker.think', { wait: true }, { via: 'assistant' })
    expect(await host.call('thinker.think', {})).toEqual({ ok: true, output: { text: 'thought' } })
    gate.resolve(undefined)
    expect(await tool).toMatchObject({ ok: false, error: 'no_ai' })
    expect(fake.requests).toHaveLength(1)
  })
})

describe('toClaudeTool', () => {
  const actions = new PluginRegistry([examplePlugin]).actions
  const tools = actions.map((a) => toClaudeTool(a.contract))

  it('makes tools in the strict subset, moving limits strict mode lacks into the descriptions', () => {
    // One optional field: the strict form is the same schema (the order trap needs two,
    // tool-order.test.ts).
    expect(actions[0] && toStrictTool(actions[0].contract)).toEqual({ ...tools[0], strict: true })
    expect(tools[0]).toEqual({
      name: 'example_echo',
      description: 'Sends the given text back, repeated a number of times. For testing the API.',
      input_schema: {
        type: 'object',
        properties: {
          text: {
            type: 'string',
            description: 'The text to send back.\n\n{minLength: 1, maxLength: 200}',
          },
          times: {
            type: 'integer',
            description: 'How many times to repeat it.\n\n{default: 1, minimum: 1, maximum: 5}',
          },
        },
        additionalProperties: false,
        required: ['text'],
      },
    })
  })

  it('keeps enums', () => {
    expect(tools[1]?.input_schema).toEqual({
      type: 'object',
      properties: {
        value: { type: 'number', description: 'The weight to convert.' },
        from: { type: 'string', description: 'The unit the weight is in.', enum: ['kg', 'lb'] },
        to: { type: 'string', description: 'The unit to convert it to.', enum: ['kg', 'lb'] },
      },
      additionalProperties: false,
      required: ['value', 'from', 'to'],
    })
  })

  it('turns action names into valid tool names', () => {
    expect(toolName('hue-lights.setScene')).toBe('hue-lights_setScene')
    for (const tool of tools) expect(tool.name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/)
  })
})

describe('strictSchema', () => {
  it('closes nested objects, keeps supported formats and turns oneOf into anyOf', () => {
    const schema = strictSchema(
      z.toJSONSchema(
        z.object({
          when: z.iso.datetime(),
          code: z.string().regex(/^[A-Z]{3}$/),
          tags: z.array(z.string()).min(1).max(3),
          where: z.object({ room: z.string() }).optional(),
          kind: z.union([z.literal('a'), z.literal('b')]),
          meta: z.record(z.string(), z.string()),
        }),
        { io: 'input' },
      ),
    )
    const props = schema.properties as Record<string, Record<string, unknown>>
    expect(props.when).toMatchObject({ type: 'string', format: 'date-time' })
    expect(props.code?.pattern).toBeUndefined()
    expect(props.code?.description).toContain('pattern')
    expect(props.tags).toMatchObject({ minItems: 1, description: '{maxItems: 3}' })
    expect(props.where).toMatchObject({ additionalProperties: false, required: ['room'] })
    expect(props.kind).toEqual({
      anyOf: [
        { type: 'string', const: 'a' },
        { type: 'string', const: 'b' },
      ],
    })
    expect(props.meta).toMatchObject({ type: 'object', additionalProperties: false })
    expect(schema.additionalProperties).toBe(false)
  })
})

describe('ctx.db', () => {
  it("reaches the plugin's own tables through the host", async () => {
    const { ai } = fakeAi()
    const host = new PluginHost(new PluginRegistry([examplePlugin]), {
      bus: new EventBus(silentLogger()),
      log: silentLogger(),
      ai,
      profile: () => testProfile(),
      db: testDb(examplePlugin.migrations),
    })
    expect(await host.call('example.addNote', { text: 'hi' })).toEqual({
      ok: true,
      output: { id: 1 },
    })
    expect(await host.call('example.notes', {})).toMatchObject({
      ok: true,
      output: { notes: [{ id: 1, text: 'hi' }] },
    })
  })
})

describe('cli plugins list', () => {
  it('lists every portal with its default before core first starts, and why one is experimental', async () => {
    const a = plugin('a')
    const note = 'Uses an unofficial API.'
    const plugins = [examplePlugin, { ...a, manifest: { ...a.manifest, experimental: note } }]
    const home = join(tmpdir(), 'unused')
    expect(
      (await listPlugins(testConfig(home), plugins)).map(({ id, on, experimental }) => ({
        id,
        on,
        experimental,
      })),
    ).toEqual([
      { id: 'example', on: false, experimental: null },
      { id: 'a', on: true, experimental: note },
    ])
    const dev = await listPlugins(testConfig(home, { devPlugins: true }), plugins)
    expect(dev.map((p) => p.on)).toEqual([true, true])
  })
})
