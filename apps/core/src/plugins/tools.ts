// JSON Schemas for action contracts (GET /v1/actions) and the Claude tools made from them.
// Tools are strict, so Claude's input always fits the schema (the same rules apply to the
// schemas behind structured outputs in ai/service.ts). Limits strict mode can't express
// (lengths, ranges, defaults, patterns) move into the field's description, and the server
// re-checks every input with zod either way.
import type Anthropic from '@anthropic-ai/sdk'
import type { ActionContract } from '@widgetbutler/sdk'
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

export function toClaudeTool(contract: ActionContract): Anthropic.Tool {
  return {
    name: toolName(contract.name),
    description: contract.description,
    input_schema: strictSchema(actionSchemas(contract).input) as Anthropic.Tool.InputSchema,
    strict: true,
  }
}
