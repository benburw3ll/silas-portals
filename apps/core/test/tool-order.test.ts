// The optional-field order trap stays closed for every strict tool. Strict mode writes an
// object's optional fields in the schema's order, so a model that starts with a later one can't
// write an earlier one (seen on the real model, 2026-11-25). Only a tool with at most one
// optional field per object is sent strict, its fields with a default made required where that
// leaves one (tools.ts `orderSafe`, `toStrictTool`); any other is sent plain. The last block
// runs over every real portal's tools: it fails when one could be sent strict with the trap.
// No tool is sent strict since #1387, so these tests turn strict mode on (STRICT_TOOLS_LIMIT).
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
  STRICT_TOOLS_LIMIT,
  strictCost,
  toolGroups,
} from '../src/assistant/prompt.ts'
import { defaultSettings } from '../src/assistant/settings.ts'
import { PLUGINS } from '../src/plugins/plugins.gen.ts'
import {
  actionSchemas,
  hasOrderTrap,
  orderSafe,
  toClaudeTool,
  toStrictTool,
} from '../src/plugins/tools.ts'

const raw = (schema: z.ZodType) => z.toJSONSchema(schema, { io: 'input', reused: 'inline' })

/** A synthetic portal's action, "zorbulon.<name>". */
const zorb = (name: string, input: z.ZodObject): ActionImpl =>
  implement(
    defineAction({
      name: `zorbulon.${name}`,
      description: `The zorbulon's ${name}.`,
      input,
      output: z.unknown(),
    }),
    () => null,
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
    const defaulted = z.object({ a: z.number().default(1), b: z.string().optional() })
    expect(hasOrderTrap(raw(defaulted))).toBe(true)
  })
})

describe('orderSafe', () => {
  it('leaves an object with at most one optional field as it is', () => {
    const schema = raw(z.object({ room: z.string(), level: z.number().default(3) }))
    expect(orderSafe(schema)).toEqual(schema)
  })

  it('makes a field with a default required in an object with two or more optional fields', () => {
    const schema = raw(
      z.object({
        room: z.string(),
        on: z.boolean().default(true),
        limit: z.number().int().default(20),
        day: z.string().optional(),
      }),
    )
    const safe = orderSafe(schema)
    expect(safe.required).toEqual(['room', 'on', 'limit'])
    expect(safe.properties).toEqual(schema.properties)
    expect(hasOrderTrap(safe)).toBe(false)
  })

  it('does the same in the objects of an array and of a field', () => {
    const spot = z.object({
      room: z.string(),
      level: z.number().default(3),
      color: z.string().optional(),
    })
    const safe = orderSafe(raw(z.object({ spots: z.array(spot), first: spot })))
    expect(hasOrderTrap(safe)).toBe(false)
    expect(safe).toMatchObject({
      properties: {
        spots: { items: { required: ['room', 'level'] } },
        first: { required: ['room', 'level'] },
      },
    })
  })

  it('leaves the trap where two fields without a default stay optional', () => {
    const schema = raw(
      z.object({
        from: z.string().optional(),
        to: z.string().optional(),
        limit: z.number().default(20),
      }),
    )
    const safe = orderSafe(schema)
    expect(safe.required).toEqual(['limit'])
    expect(hasOrderTrap(safe)).toBe(true)
  })
})

describe('toStrictTool', () => {
  const input = z.object({
    room: z.string().describe('The room.'),
    on: z.boolean().default(true).describe('On or off.'),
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
          level: { type: 'integer', description: '{minimum: 0, maximum: 9}' },
        },
        required: ['room', 'on'],
        additionalProperties: false,
      },
    })
    const plain = toClaudeTool(contract)
    expect(plain).not.toHaveProperty('strict')
    expect(plain.input_schema.required).toEqual(['room'])
    expect(plain.input_schema.properties).toEqual(toStrictTool(contract)?.input_schema.properties)
    // What `GET /v1/actions` serves and every other caller sends.
    expect(actionSchemas(contract).input.required).toEqual(['room'])
    expect(contract.input.parse({ room: 'den' })).toEqual({ room: 'den', on: true })
  })

  it('is null for a tool whose trap stays: two optional fields without a default, or in a union', () => {
    const day = z.object({ from: z.string().optional(), to: z.string().optional() })
    expect(toStrictTool(contractOf(day))).toBeNull()
    expect(toStrictTool(contractOf(z.object({ spots: z.array(day) })))).toBeNull()
    expect(toStrictTool(contractOf(z.object({ spot: z.union([day, z.string()]) })))).toBeNull()
  })
})

describe('claudeTools and the order trap', () => {
  const day = z.object({ from: z.string().optional(), to: z.string().optional() })
  const paged = z.object({ limit: z.number().default(20), offset: z.number().default(0) })
  const send = (actions: readonly ActionImpl[]) => {
    const groups = toolGroups({
      plugins: [zorbulon(actions)],
      actions,
      settings: defaultSettings('2026-11-03'),
    })
    // With strict mode on (it is off by default since #1387), so the trap's handling is tested.
    return claudeTools(
      groups,
      (name) => actions.find((a) => a.contract.name === name),
      STRICT_TOOLS_LIMIT,
    )
  }

  it('sends a tool with the trap plain, and one whose defaults close it strict', () => {
    const [history, list] = send([zorb('history', day), zorb('list', paged)])
    expect(history).toEqual(toClaudeTool(zorb('history', day).contract))
    expect(history).not.toHaveProperty('strict')
    expect(list).toEqual(toStrictTool(zorb('list', paged).contract))
    expect(list?.input_schema.required).toEqual(['limit', 'offset'])
  })

  it('gives the strict places a trapped tool would have taken to the tools after it', () => {
    const plain = (i: number) => zorb(`set_${String(i)}`, z.object({ value: z.string() }))
    const actions = [
      ...Array.from({ length: 5 }, (_, i) => zorb(`history_${String(i)}`, day)),
      ...Array.from({ length: STRICT_TOOLS_LIMIT + 2 }, (_, i) => plain(i)),
    ]
    const tools = send(actions)
    expect(tools.map((t) => t.name)).toEqual(actions.map((a) => a.contract.name.replace('.', '_')))
    expect(tools.map((t) => t.strict === true)).toEqual([
      ...Array<boolean>(5).fill(false),
      ...Array<boolean>(STRICT_TOOLS_LIMIT).fill(true),
      false,
      false,
    ])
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
  /** Lists a turn can send: every portal, each portal alone, and each pair, with core's own. */
  const portals = groups.filter((g) => g.key !== ASSISTANT_PLUGIN)
  const withCore = (keys: readonly string[]) =>
    groups.filter((g) => keys.includes(g.key) || g.key === ASSISTANT_PLUGIN)
  const lists = [
    groups,
    ...portals.map((g) => withCore([g.key])),
    ...portals.flatMap((a, i) => portals.slice(i + 1).map((b) => withCore([a.key, b.key]))),
  ]

  it('never sends a strict tool that can fall into the order trap', () => {
    expect(contracts.length).toBeGreaterThan(100)
    let strict = 0
    for (const list of lists) {
      const sent = claudeTools(list, action, STRICT_TOOLS_LIMIT).filter((t) => t.strict === true)
      strict += sent.length
      expect(sent.filter((t) => hasOrderTrap(t.input_schema)).map((t) => t.name)).toEqual([])
      const cost = sent.map((t) => strictCost(t.input_schema))
      expect(cost.reduce((n, c) => n + c.optional, 0)).toBeLessThanOrEqual(MAX_STRICT_OPTIONAL)
      expect(cost.reduce((n, c) => n + c.unions, 0)).toBeLessThanOrEqual(MAX_STRICT_UNIONS)
    }
    expect(strict).toBeGreaterThan(0)
  })

  it('has a strict form only for a tool without the trap', () => {
    const trapped = contracts.filter((c) => hasOrderTrap(toClaudeTool(c).input_schema))
    // The trap is real in the portals as they are: this check is not vacuous.
    expect(trapped.length).toBeGreaterThan(10)
    for (const contract of contracts) {
      const safe = toStrictTool(contract)
      if (safe !== null) expect(hasOrderTrap(safe.input_schema), contract.name).toBe(false)
    }
    // Some of them are closed by their defaults alone.
    expect(trapped.some((c) => toStrictTool(c) !== null)).toBe(true)
  })
})
