// The optional-field order trap stays closed for every strict tool. Strict mode writes an
// object's optional fields in the schema's order, so a model that starts with a later one can't
// write an earlier one (seen on the real model, 2026-11-25). A strict tool's schema therefore
// keeps at most one optional field per object (tools.ts `orderSafe`), the tool loop drops the
// nulls that stand for "left out", and a tool that can't be made safe is sent plain. The last
// block runs over every real portal's tools: it fails when one could be sent strict with the trap.
import type Anthropic from '@anthropic-ai/sdk'
import {
  defineAction,
  defineManifest,
  definePlugin,
  implement,
  type ActionContract,
  type ActionImpl,
} from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { everyPortal } from '../src/assistant/budget.ts'
import {
  ASSISTANT_PLUGIN,
  claudeTools,
  MAX_STRICT_OPTIONAL,
  MAX_STRICT_UNIONS,
  strictCost,
  toolGroups,
} from '../src/assistant/prompt.ts'
import { defaultSettings } from '../src/assistant/settings.ts'
import { PLUGINS } from '../src/plugins/plugins.gen.ts'
import {
  actionSchemas,
  hasOrderTrap,
  NULL_NOTE,
  orderSafe,
  toClaudeTool,
  toolInput,
  toStrictTool,
  withoutNulls,
} from '../src/plugins/tools.ts'
import { testApp } from './helpers.ts'

const raw = (schema: z.ZodType) => z.toJSONSchema(schema, { io: 'input', reused: 'inline' })
const orNull = (inner: unknown) => ({ description: NULL_NOTE, anyOf: [inner, { type: 'null' }] })

/** A synthetic portal's action, "zorbulon.<name>", which answers with the input it got. */
const zorb = (name: string, input: z.ZodObject): ActionImpl =>
  implement(
    defineAction({
      name: `zorbulon.${name}`,
      description: `The zorbulon's ${name}.`,
      input,
      output: z.object({ got: z.unknown() }),
    }),
    (got) => ({ got }),
  )
const zorbulon = (actions: readonly ActionImpl[]) =>
  definePlugin({
    manifest: defineManifest({
      id: 'zorbulon',
      name: 'Zorbulon',
      version: '0.1.0',
      description: 'A made-up glowing gadget.',
      apiVersion: 1,
    }),
    actions,
  })
const contractOf = (input: z.ZodObject): ActionContract => zorb('glow', input).contract

describe('hasOrderTrap', () => {
  it('is true once any object has two optional fields, nested ones and union branches too', () => {
    const one = z.object({ room: z.string(), level: z.number().optional() })
    const two = z.object({ from: z.string().optional(), to: z.string().optional() })
    expect(hasOrderTrap(raw(one))).toBe(false)
    expect(hasOrderTrap(raw(two))).toBe(true)
    expect(hasOrderTrap(raw(z.object({ spots: z.array(two) })))).toBe(true)
    expect(hasOrderTrap(raw(z.object({ spot: z.union([one, two]) })))).toBe(true)
    // A default leaves the field out of `required` for a caller: it counts as optional.
    expect(
      hasOrderTrap(raw(z.object({ a: z.number().default(1), b: z.string().optional() }))),
    ).toBe(true)
  })
})

describe('orderSafe', () => {
  it('leaves an object with at most one optional field as it is', () => {
    const schema = raw(z.object({ room: z.string(), level: z.number().default(3) }))
    expect(orderSafe(schema)).toEqual(schema)
  })

  it('makes a field with a default required, and stops there when one optional field is left', () => {
    const schema = raw(
      z.object({
        room: z.string(),
        on: z.boolean().default(true),
        day: z.string().optional(),
      }),
    )
    const safe = orderSafe(schema)
    expect(safe.required).toEqual(['room', 'on'])
    expect(safe.properties).toEqual(schema.properties)
    expect(hasOrderTrap(safe)).toBe(false)
  })

  it('makes all but the last optional field required and nullable', () => {
    const schema = raw(
      z.object({
        from: z.string().optional().describe('The first day.'),
        to: z.string().optional(),
        limit: z.number().int().default(20),
        tone: z.enum(['warm', 'cool']).optional(),
      }),
    )
    const safe = orderSafe(schema)
    expect(safe.required).toEqual(['from', 'to', 'limit'])
    expect(safe.properties).toEqual({
      from: orNull({ type: 'string', description: 'The first day.' }),
      to: orNull({ type: 'string' }),
      limit: (schema.properties as Record<string, unknown>).limit,
      tone: { type: 'string', enum: ['warm', 'cool'] },
    })
    expect(hasOrderTrap(safe)).toBe(false)
  })

  it('keeps optional a field where null already means something, and no other', () => {
    const schema = raw(
      z.object({
        name: z.string().optional(),
        nickname: z.string().nullable().optional(),
        note: z.string().optional(),
      }),
    )
    const safe = orderSafe(schema)
    expect(safe.required).toEqual(['name', 'note'])
    const fields = safe.properties as Record<string, unknown>
    expect(fields.nickname).toEqual((schema.properties as Record<string, unknown>).nickname)
    expect(fields.note).toEqual(orNull({ type: 'string' }))
    expect(hasOrderTrap(safe)).toBe(false)
  })

  it('closes the trap in the objects of an array and of a field', () => {
    const spot = z.object({
      room: z.string(),
      level: z.number().optional(),
      color: z.string().optional(),
    })
    const safe = orderSafe(raw(z.object({ spots: z.array(spot), first: spot.optional() })))
    expect(hasOrderTrap(safe)).toBe(false)
    expect(safe).toMatchObject({
      properties: {
        spots: { items: { required: ['room', 'level'] } },
        first: { required: ['room', 'level'] },
      },
    })
  })

  it('cannot close it for two fields that take null already, or inside a union', () => {
    const clears = z.object({
      nickname: z.string().nullable().optional(),
      circle: z.string().nullable().optional(),
    })
    expect(hasOrderTrap(orderSafe(raw(clears)))).toBe(true)
    expect(toStrictTool(contractOf(clears))).toBeNull()
    const either = z.object({
      spot: z.union([z.object({ a: z.string().optional(), b: z.string().optional() }), z.string()]),
    })
    expect(toStrictTool(contractOf(either))).toBeNull()
  })
})

describe('toStrictTool', () => {
  const input = z.object({
    room: z.string().describe('The room.'),
    on: z.boolean().default(true).describe('On or off.'),
    until: z.string().max(40).optional().describe('The day it ends.'),
    level: z.number().int().min(0).max(9).optional(),
  })

  it('makes a strict tool with the trap closed; the plain tool and the contract stay as they were', () => {
    const contract = contractOf(input)
    expect(toStrictTool(contract)).toEqual({
      name: 'zorbulon_glow',
      description: "The zorbulon's glow.",
      strict: true,
      input_schema: {
        type: 'object',
        properties: {
          room: { type: 'string', description: 'The room.' },
          on: { type: 'boolean', description: 'On or off.\n\n{default: true}' },
          until: orNull({ type: 'string', description: 'The day it ends.\n\n{maxLength: 40}' }),
          level: { type: 'integer', description: '{minimum: 0, maximum: 9}' },
        },
        required: ['room', 'on', 'until'],
        additionalProperties: false,
      },
    })
    const plain = toClaudeTool(contract)
    expect(plain).not.toHaveProperty('strict')
    expect(plain.input_schema.required).toEqual(['room'])
    // What `GET /v1/actions` serves and every other caller sends.
    expect(actionSchemas(contract).input.required).toEqual(['room'])
    expect(contract.input.parse({ room: 'den' })).toEqual({ room: 'den', on: true })
  })

  it('costs one optional field per object, and a union for each field made nullable', () => {
    const contract = contractOf(input)
    expect(strictCost(toClaudeTool(contract).input_schema)).toEqual({ optional: 3, unions: 0 })
    expect(strictCost(toStrictTool(contract)?.input_schema)).toEqual({ optional: 1, unions: 1 })
  })
})

describe('withoutNulls', () => {
  const spot = z.object({ room: z.string(), level: z.number().optional() })
  const input = z.object({
    room: z.string(),
    on: z.boolean().default(true),
    until: z.string().optional(),
    nickname: z.string().nullable().optional(),
    spots: z.array(spot).optional(),
  })

  it('drops a null from an optional field that does not take null, nested ones too', () => {
    const got = withoutNulls(raw(input), {
      room: 'den',
      on: null,
      until: null,
      nickname: null,
      spots: [{ room: 'porch', level: null }],
    })
    // A null the contract takes is a value of its own (an update's "clear this"): it stays.
    expect(got).toEqual({ room: 'den', nickname: null, spots: [{ room: 'porch' }] })
    expect(input.parse(got)).toEqual({
      room: 'den',
      on: true,
      nickname: null,
      spots: [{ room: 'porch' }],
    })
  })

  it('leaves a required field’s null, other values and other shapes alone', () => {
    expect(withoutNulls(raw(input), { room: null, until: 'x', extra: null })).toEqual({
      room: null,
      until: 'x',
      extra: null,
    })
    expect(withoutNulls(raw(input), 'den')).toBe('den')
    expect(withoutNulls(raw(input), null)).toBeNull()
  })

  it('reads back every input a strict tool can write as the contract would', () => {
    const contract = contractOf(input)
    expect(toolInput(contract, { room: 'den', on: false, until: null, spots: null })).toEqual({
      room: 'den',
      on: false,
    })
  })
})

describe('claudeTools and the order trap', () => {
  const day = z.object({ from: z.string().optional(), to: z.string().optional() })
  const clears = z.object({
    a: z.string().nullable().optional(),
    b: z.string().nullable().optional(),
  })
  const send = (actions: readonly ActionImpl[]) => {
    const groups = toolGroups({
      plugins: [zorbulon(actions)],
      actions,
      settings: defaultSettings('2026-11-03'),
    })
    return claudeTools(groups, (name) => actions.find((a) => a.contract.name === name))
  }

  it('sends a strict tool its safe schema, and one that cannot be made safe plain', () => {
    const [history, update] = send([zorb('history', day), zorb('update', clears)])
    expect(history).toEqual(toStrictTool(zorb('history', day).contract))
    expect(hasOrderTrap(history?.input_schema)).toBe(false)
    expect(update).toEqual(toClaudeTool(zorb('update', clears).contract))
    expect(update).not.toHaveProperty('strict')
  })

  it('sends a tool past the strict limits plain, with the contract’s own optional fields', () => {
    // Each strict one costs a union; the limit is MAX_STRICT_UNIONS.
    const actions = Array.from({ length: MAX_STRICT_UNIONS + 2 }, (_, i) =>
      zorb(`history_${String(i)}`, day),
    )
    const tools = send(actions)
    const strict = tools.filter((t) => t.strict === true)
    expect(strict).toHaveLength(MAX_STRICT_UNIONS)
    expect(strict.every((t) => !hasOrderTrap(t.input_schema))).toBe(true)
    expect(tools.at(-1)?.input_schema).not.toHaveProperty('required')
  })
})

describe('a strict tool call in the tool loop', () => {
  it('reaches the action without the nulls written for the fields left out', async () => {
    const glow = zorb(
      'glow',
      z.object({
        room: z.string(),
        on: z.boolean().default(true),
        until: z.string().optional(),
        level: z.number().optional(),
      }),
    )
    const call: Anthropic.ToolUseBlock = {
      type: 'tool_use',
      id: 'toolu_1',
      name: 'zorbulon_glow',
      input: { room: 'den', on: false, until: null },
      caller: { type: 'direct' },
    }
    const replies = [{ content: [call] }, { text: 'Done.' }]
    const t = await testApp({
      plugins: [zorbulon([glow])],
      respond: () => replies.shift() ?? { text: 'Done.' },
    })
    await t.assistant.ask(
      'hub',
      'hub',
      'what is the den zorbulon glow',
      new AbortController().signal,
    )
    const sent = t.fakeAi.requests[0]?.tools?.find((x) => 'name' in x && x.name === 'zorbulon_glow')
    expect(sent).toEqual(toStrictTool(glow.contract))
    const results = t.fakeAi.requests[1]?.messages.at(-1)?.content as
      Anthropic.ToolResultBlockParam[] | undefined
    expect(results?.[0]?.is_error).toBeUndefined()
    expect(JSON.parse(results?.[0]?.content as string)).toEqual({
      got: { room: 'den', on: false },
    })
  })
})

describe('every real portal’s tools', () => {
  const { groups, action } = everyPortal(PLUGINS, { plan: true })
  const contracts = groups.flatMap((g) =>
    g.tools.flatMap((t) => {
      const a = action(t.action)
      return a === undefined ? [] : [a.contract]
    }),
  )
  /** The lists a turn can send: every portal, and each portal with core's own tools. */
  const lists = [
    groups,
    ...groups
      .filter((g) => g.key !== ASSISTANT_PLUGIN)
      .map((g) => groups.filter((x) => x.key === g.key || x.key === ASSISTANT_PLUGIN)),
  ]

  it('never sends a strict tool that can fall into the order trap', () => {
    expect(contracts.length).toBeGreaterThan(100)
    let strict = 0
    for (const list of lists) {
      const sent = claudeTools(list, action).filter((t) => t.strict === true)
      strict += sent.length
      expect(sent.filter((t) => hasOrderTrap(t.input_schema)).map((t) => t.name)).toEqual([])
      const cost = sent.map((t) => strictCost(t.input_schema))
      expect(cost.reduce((n, c) => n + c.optional, 0)).toBeLessThanOrEqual(MAX_STRICT_OPTIONAL)
      expect(cost.reduce((n, c) => n + c.unions, 0)).toBeLessThanOrEqual(MAX_STRICT_UNIONS)
    }
    expect(strict).toBeGreaterThan(0)
  })

  it('gives every tool a strict form with the trap closed, or none', () => {
    const closed = contracts.filter((c) => hasOrderTrap(toClaudeTool(c).input_schema))
    // The trap is real in the portals as they are: this check is not vacuous.
    expect(closed.length).toBeGreaterThan(10)
    for (const contract of closed) {
      const safe = toStrictTool(contract)
      if (safe !== null) expect(hasOrderTrap(safe.input_schema), contract.name).toBe(false)
    }
  })

  it('reads every null a strict tool must write as a field left out', () => {
    for (const contract of contracts) {
      const fields = (toStrictTool(contract)?.input_schema.properties ?? {}) as Record<
        string,
        { description?: unknown }
      >
      const nulled = Object.keys(fields).filter((k) => fields[k]?.description === NULL_NOTE)
      const got = toolInput(contract, Object.fromEntries(nulled.map((k) => [k, null])))
      expect(got, contract.name).toEqual({})
    }
  })
})
