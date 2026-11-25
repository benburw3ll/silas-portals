// JSON Schemas for action contracts (GET /v1/actions) and the Claude tools made from them.
// Tools take the subset of JSON Schema strict tools accept, so the first tools that fit can be
// sent strict (prompt.ts `claudeTools`) and Claude's input then fits the schema (the same rules
// apply to the schemas behind structured outputs in ai/service.ts). Limits strict mode can't express
// (lengths, ranges, defaults, patterns) move into the field's description, and the server
// re-checks every input with zod either way. A strict tool's schema also keeps at most one
// optional field per object (`orderSafe`), because strict mode writes optional fields in order.
import type Anthropic from '@anthropic-ai/sdk'
import type { ActionContract } from '@silas/sdk'
import { z } from 'zod'

export type JsonSchema = Record<string, unknown>

/** Claude tool names allow letters, digits, "_" and "-", so "weight.log" becomes "weight_log". */
export const toolName = (action: string): string => action.replace('.', '_')

export function toJsonSchema(schema: z.ZodType, io: 'input' | 'output'): JsonSchema {
  // Inline reuse: only true cycles become $refs (strict tools refuse recursive schemas anyway).
  const out: JsonSchema = { ...z.toJSONSchema(schema, { io, reused: 'inline' }) }
  delete out.$schema
  return out
}

/** What callers send (input) and get back (output). Throws if zod can't express a schema. */
export function actionSchemas(contract: ActionContract): { input: JsonSchema; output: JsonSchema } {
  return {
    input: toJsonSchema(contract.input, 'input'),
    output: toJsonSchema(contract.output, 'output'),
  }
}

/** String formats strict tools accept. */
const STRICT_FORMATS: ReadonlySet<unknown> = new Set([
  'date-time',
  'time',
  'date',
  'duration',
  'email',
  'hostname',
  'uri',
  'ipv4',
  'ipv6',
  'uuid',
])
/** Keywords strict tools keep as they are. */
const KEPT: ReadonlySet<string> = new Set([
  'type',
  'description',
  'title',
  'required',
  'enum',
  'const',
  '$ref',
])

const isSchema = (v: unknown): v is JsonSchema =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const mapSchemas = (v: unknown): JsonSchema =>
  Object.fromEntries(Object.entries(isSchema(v) ? v : {}).map(([k, s]) => [k, strictSchema(s)]))

/**
 * Rewrites a JSON Schema into the subset strict tools support: every object closed with
 * `additionalProperties: false`, oneOf as anyOf, and any other limit appended to the
 * description as text, the same way the Anthropic SDK's transformJSONSchema does. That one
 * isn't used because it also moves `enum` and `const` into the description, which would drop
 * the guarantee strict tools give for them. An open record (z.record) can't be strict and ends
 * up a closed, empty object, so tool inputs should name their fields.
 */
export function strictSchema(schema: unknown): JsonSchema {
  if (!isSchema(schema)) return {}
  const out: JsonSchema = {}
  const moved: string[] = []
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'properties' || key === '$defs') out[key] = mapSchemas(value)
    else if (key === 'items') out.items = strictSchema(value)
    else if (key === 'anyOf' || key === 'oneOf' || key === 'allOf') {
      out[key === 'allOf' ? 'allOf' : 'anyOf'] = (Array.isArray(value) ? value : []).map(
        strictSchema,
      )
    } else if (key === 'format' && STRICT_FORMATS.has(value)) out.format = value
    else if (key === 'minItems' && (value === 0 || value === 1)) out.minItems = value
    else if (key === 'additionalProperties') continue
    else if (KEPT.has(key)) out[key] = value
    else moved.push(`${key}: ${JSON.stringify(value)}`)
  }
  if (schema.type === 'object') {
    out.properties ??= {}
    out.additionalProperties = false
  }
  if (moved.length > 0) {
    const note = `{${moved.join(', ')}}`
    out.description = typeof out.description === 'string' ? `${out.description}\n\n${note}` : note
  }
  return out
}

const props = (schema: JsonSchema): JsonSchema =>
  isSchema(schema.properties) ? schema.properties : {}
const requiredOf = (schema: JsonSchema): Set<unknown> =>
  new Set(Array.isArray(schema.required) ? schema.required : [])
/** An object schema's optional fields, in the schema's order. */
const optionalKeys = (schema: JsonSchema): string[] => {
  const required = requiredOf(schema)
  return Object.keys(props(schema)).filter((k) => !required.has(k))
}

/**
 * Whether null fits the schema. A field where it does can't use null for "left out": null there
 * is a value of its own (an update's "clear this"). Unknown shapes count as taking it.
 */
export function acceptsNull(schema: unknown): boolean {
  if (!isSchema(schema)) return true
  if ('const' in schema) return schema.const === null
  if (Array.isArray(schema.enum)) return schema.enum.includes(null)
  const any = schema.anyOf ?? schema.oneOf
  if (Array.isArray(any)) return any.some(acceptsNull)
  if (Array.isArray(schema.allOf)) return schema.allOf.every(acceptsNull)
  if (Array.isArray(schema.type)) return schema.type.includes('null')
  return typeof schema.type === 'string' ? schema.type === 'null' : true
}

/**
 * Whether a strict tool with this schema can fall into the optional-field order trap: some
 * object in it has two or more optional fields. Strict mode writes an object's required fields
 * first and then its optional ones in the schema's order, so a model that starts with a later
 * optional field can no longer write an earlier one, and the call goes out without it (seen on
 * the real model, 2026-11-25: `{"date": …}` six calls running, never the `failed: false` before
 * it). One optional field is safe: nothing can be skipped on the way to it.
 */
export function hasOrderTrap(schema: unknown): boolean {
  if (!isSchema(schema)) return false
  if (optionalKeys(schema).length >= 2) return true
  const listed = (key: string): unknown[] => {
    const v = schema[key]
    return Array.isArray(v) ? (v as unknown[]) : []
  }
  const inside: unknown[] = [
    ...Object.values(props(schema)),
    ...Object.values(isSchema(schema.$defs) ? schema.$defs : {}),
    schema.items,
    ...listed('anyOf'),
    ...listed('oneOf'),
    ...listed('allOf'),
  ]
  return inside.some(hasOrderTrap)
}

/** What a field made required-and-nullable says about its null. */
export const NULL_NOTE = 'Null leaves it out.'

/**
 * A tool input's JSON Schema with the order trap closed (`hasOrderTrap`), for the tool's schema
 * only: the contract, `GET /v1/actions` and every other caller keep the fields optional. An
 * object with two or more optional fields changes, and no other:
 * - a field with a default becomes required: the model always writes it, and the default (named
 *   in its description) still holds for every other caller;
 * - of the fields still optional, all but one become required and take null, which
 *   `withoutNulls` drops again before the action sees the input. The one left optional is a
 *   field where null already means something (it can't be told from "left out"), or else the
 *   last, which keeps a union off the strict limits.
 * Objects inside a union or a `$defs` stay as they are, and so does an object with two fields
 * that take null already: `hasOrderTrap` is still true for those, and the tool isn't sent strict.
 */
export function orderSafe(schema: unknown): JsonSchema {
  if (!isSchema(schema)) return {}
  const out: JsonSchema = { ...schema }
  if (isSchema(schema.items)) out.items = orderSafe(schema.items)
  if (!isSchema(schema.properties)) return out
  const fields = Object.fromEntries(
    Object.entries(schema.properties).map(([k, v]) => [k, orderSafe(v)]),
  )
  out.properties = fields
  const optional = optionalKeys(schema)
  if (optional.length < 2) return out
  const required = requiredOf(schema)
  for (const k of optional) if ('default' in (fields[k] ?? {})) required.add(k)
  const left = optional.filter((k) => !required.has(k))
  const open = left.filter((k) => !acceptsNull(fields[k]))
  const stays = open.length === left.length ? open.at(-1) : undefined
  if (left.length >= 2) {
    for (const k of open) {
      if (k === stays) continue
      fields[k] = { description: NULL_NOTE, anyOf: [fields[k], { type: 'null' }] }
      required.add(k)
    }
  }
  out.required = Object.keys(fields).filter((k) => required.has(k))
  return out
}

/**
 * A tool call's input without the nulls that stand for "left out": a null in a field the
 * action's own schema makes optional and that doesn't take null there (`orderSafe` asks a strict
 * tool for exactly those). `schema` is the action's input schema as `actionSchemas` gives it.
 * Follows the same paths as `orderSafe`: an object's fields and an array's items.
 */
export function withoutNulls(schema: unknown, input: unknown): unknown {
  if (!isSchema(schema)) return input
  if (Array.isArray(input)) {
    return isSchema(schema.items) ? input.map((v) => withoutNulls(schema.items, v)) : input
  }
  if (!isSchema(input) || !isSchema(schema.properties)) return input
  const fields = schema.properties
  const required = requiredOf(schema)
  return Object.fromEntries(
    Object.entries(input).flatMap(([k, v]): [string, unknown][] => {
      if (!(k in fields)) return [[k, v]]
      if (v === null && !required.has(k) && !acceptsNull(fields[k])) return []
      return [[k, withoutNulls(fields[k], v)]]
    }),
  )
}

const inputSchemas = new WeakMap<ActionContract, JsonSchema | null>()

/**
 * What the assistant's tool loop hands on from a tool call: Claude's input with the nulls a
 * strict tool wrote for the fields it left out dropped (`withoutNulls`), so the action's own
 * schema reads them as missing and fills its defaults.
 */
export function toolInput(contract: ActionContract, input: unknown): unknown {
  let schema = inputSchemas.get(contract)
  if (schema === undefined) {
    try {
      schema = actionSchemas(contract).input
    } catch {
      // A schema zod can't express never became a tool.
      schema = null
    }
    inputSchemas.set(contract, schema)
  }
  return schema === null ? input : withoutNulls(schema, input)
}

/** The action as a plain Claude tool: its input schema in the strict subset, fields as the contract has them. */
export function toClaudeTool(contract: ActionContract): Anthropic.Tool {
  return {
    name: toolName(contract.name),
    description: contract.description,
    input_schema: strictSchema(actionSchemas(contract).input) as Anthropic.Tool.InputSchema,
  }
}

/**
 * The action as a strict Claude tool, its schema made safe from the order trap (`orderSafe`), or
 * null when it can't be: such a tool is only ever sent plain, where no order is forced.
 */
export function toStrictTool(contract: ActionContract): Anthropic.Tool | null {
  const schema = strictSchema(orderSafe(actionSchemas(contract).input))
  if (hasOrderTrap(schema)) return null
  return {
    name: toolName(contract.name),
    description: contract.description,
    input_schema: schema as Anthropic.Tool.InputSchema,
    strict: true,
  }
}
