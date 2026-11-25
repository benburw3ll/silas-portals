// JSON Schemas for action contracts (GET /v1/actions) and the Claude tools made from them.
// Tools take the subset of JSON Schema strict tools accept, so the first tools that fit can be
// sent strict (prompt.ts `claudeTools`) and Claude's input then fits the schema (the same rules
// apply to the schemas behind structured outputs in ai/service.ts). Limits strict mode can't express
// (lengths, ranges, defaults, patterns) move into the field's description, and the server
// re-checks every input with zod either way. Strict mode writes optional fields in order, so
// only a tool with at most one optional field per object is ever sent strict (`toStrictTool`).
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

/**
 * A tool input's JSON Schema with what can be closed of the order trap closed (`hasOrderTrap`),
 * for a strict tool's schema only: the contract, `GET /v1/actions` and every other caller keep
 * their fields. In an object with two or more optional fields, a field with a default becomes
 * required: the model always writes it, and the default (named in its description) still holds
 * for every other caller. Nothing else changes, so an object that still has two optional fields
 * keeps its trap, and its tool is never sent strict (`toStrictTool`). Follows an object's fields
 * and an array's items; an object inside a union or a `$defs` stays as it is.
 *
 * Not done, on purpose: making the other optional fields required and nullable. Tried on the
 * real model (2026-11-25), it closed the trap for 40 of the 44 tools that had it, and the API
 * then refused a turn's tool list as "the compiled grammar is too large". That limit can't be
 * checked here, and a refused list loses the whole turn.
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
  out.required = Object.keys(fields).filter((k) => required.has(k))
  return out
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
 * The action as a strict Claude tool, its schema as `orderSafe` leaves it, or null when an object
 * in it still has two optional fields: such a tool is only ever sent plain, where no order is
 * forced and the action's own schema checks the input.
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
