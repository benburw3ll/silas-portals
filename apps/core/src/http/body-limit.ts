// How large a /v1 request's body may be, past the token check: refused from its Content-Length
// before any of it is read, or once a streamed one passes the limit. Every route takes a little
// JSON, so 1 MB; /v1/findings keeps its own 8 MB (findings.ts). An action's limit is its own,
// read from its input schema: as large as that schema lets a body be, so a portal's files (base64
// in its input) still fit, and 1 MB for the many actions whose input is a few fields.
import type { ActionContract } from '@silas/sdk'
import type { Context, MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { toJsonSchema, type JsonSchema } from '../plugins/tools.ts'

const MB = 1024 * 1024

/** The most a /v1 request's body may be, and every action's least. */
export const MAX_BODY_BYTES = MB

/**
 * The most any action's body may be: `physique.addCheckin` takes up to 12 whole photos, each up to
 * core's 25 MB blob cap (about 430 MB as base64). A longer body than this could never be parsed
 * anyway: it is near the longest string V8 makes.
 */
export const MAX_ACTION_BODY_BYTES = 512 * MB

/** JSON's longest escape (`\u001f`) is six bytes: the most one UTF-16 unit of a string takes. */
const UNIT_BYTES = 6
/** Longer than any number JSON.stringify writes (`-1.7976931348623157e+308`). */
const NUMBER_BYTES = 32
/** Room for the whitespace of a client that pretty-prints its JSON. */
const SLACK_BYTES = 64 * 1024
/**
 * The string formats zod checks with a pattern of one fixed (or short, bounded) length, which a
 * schema states without a maxLength: `z.uuid()` and `z.guid()` (uuid), `z.iso.date()`, `z.ulid()`,
 * `z.nanoid()` and `z.ipv4()`. Without these, an id beside a portal's file would leave the whole
 * input unbounded and lift its limit to the largest (`photos.send`).
 */
const FORMAT_LENGTHS: ReadonlyMap<unknown, number> = new Map([
  ['uuid', 36],
  ['date', 10],
  ['ulid', 26],
  ['nanoid', 21],
  ['ipv4', 15],
])

const limits = new Map<number, MiddlewareHandler>()

/** A body over `max` bytes: `413 too_large`, saying the limit in MB. */
export function limitBody(max: number): MiddlewareHandler {
  let limit = limits.get(max)
  if (limit === undefined) {
    limit = bodyLimit({
      maxSize: max,
      onError: (c: Context) =>
        c.json(
          {
            error: 'too_large',
            message: `The request is over ${String(+(max / MB).toFixed(1))} MB.`,
          },
          413,
        ),
    })
    limits.set(max, limit)
  }
  return limit
}

const isSchema = (v: unknown): v is JsonSchema =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const isFile = (s: JsonSchema) => s.contentEncoding === 'base64' || s.format === 'base64'

/** The longest a fixed value is as JSON, every unit escaped (`undefined` writes nothing). */
const fixedBytes = (v: unknown) =>
  ((JSON.stringify(v) as string | undefined) ?? 'null').length * UNIT_BYTES

/** One JSON type's bound; Infinity where the schema sets none. */
function typeBound(s: JsonSchema, type: unknown): number {
  switch (type) {
    case 'string': {
      const fixed = FORMAT_LENGTHS.get(s.format)
      if (fixed !== undefined) return fixed * UNIT_BYTES + 2
      if (typeof s.maxLength !== 'number') return Infinity
      // Base64's alphabet is never escaped: a byte a character.
      return s.maxLength * (isFile(s) ? 1 : UNIT_BYTES) + 2
    }
    case 'number':
    case 'integer':
      return NUMBER_BYTES
    case 'boolean':
      return 5
    case 'null':
      return 4
    case 'array': {
      const n = typeof s.maxItems === 'number' ? s.maxItems : Infinity
      const prefix = Array.isArray(s.prefixItems) ? s.prefixItems : []
      const fixed = prefix.slice(0, n).reduce<number>((sum, p) => sum + jsonBytesBound(p) + 1, 0)
      const rest = Math.max(0, n - prefix.length)
      if (s.items === false || rest === 0) return 2 + fixed
      return 2 + fixed + rest * (jsonBytesBound(s.items) + 1)
    }
    case 'object': {
      // A record, or an object that keeps keys it doesn't name: no bound.
      const open = s.additionalProperties !== undefined && s.additionalProperties !== false
      if (open || s.propertyNames !== undefined || s.patternProperties !== undefined) {
        return Infinity
      }
      const props = isSchema(s.properties) ? Object.entries(s.properties) : []
      return props.reduce<number>(
        (sum, [key, value]) => sum + fixedBytes(key) + 2 + jsonBytesBound(value),
        2,
      )
    }
    default:
      return Infinity
  }
}

/**
 * The most bytes a value of `schema` takes as JSON, or Infinity where the schema sets no bound (a
 * string with no maxLength, an array with no maxItems, a record, a keyword not read here). Every
 * keyword a schema has must hold, so the bound is the least of theirs; one not read here says
 * nothing. A key the schema doesn't name isn't counted: no caller sends one, and the action's
 * zod check drops it.
 */
export function jsonBytesBound(schema: unknown): number {
  if (schema === false) return 0
  if (!isSchema(schema)) return Infinity
  const bounds: number[] = []
  if ('const' in schema) bounds.push(fixedBytes(schema.const))
  if (Array.isArray(schema.enum)) bounds.push(Math.max(0, ...schema.enum.map(fixedBytes)))
  for (const key of ['anyOf', 'oneOf'] as const) {
    const options = schema[key]
    if (Array.isArray(options)) bounds.push(Math.max(0, ...options.map(jsonBytesBound)))
  }
  if (Array.isArray(schema.allOf)) bounds.push(...schema.allOf.map(jsonBytesBound))
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    bounds.push(Math.max(0, ...types.map((t) => typeBound(schema, t))))
  }
  return Math.min(Infinity, ...bounds)
}

/** Whether a string anywhere in `schema` is base64: a portal's file rides in it. */
function carriesFile(schema: unknown): boolean {
  if (Array.isArray(schema)) return schema.some(carriesFile)
  if (!isSchema(schema)) return false
  return isFile(schema) || Object.values(schema).some(carriesFile)
}

const caps = new WeakMap<ActionContract, number>()

/**
 * An action's body limit: what its input schema allows, at least MAX_BODY_BYTES and at most
 * MAX_ACTION_BODY_BYTES. An input with no bound gets MAX_BODY_BYTES, unless it carries a file,
 * which gets MAX_ACTION_BODY_BYTES (`physique.addCheckin`'s photos have no length set).
 */
export function actionBodyLimit(contract: ActionContract): number {
  let cap = caps.get(contract)
  if (cap !== undefined) return cap
  let schema: JsonSchema | null = null
  try {
    schema = toJsonSchema(contract.input, 'input')
  } catch {
    // An input zod can't write as JSON Schema: the small limit.
  }
  const bound = schema === null ? Infinity : jsonBytesBound(schema)
  if (Number.isFinite(bound)) {
    cap = Math.min(MAX_ACTION_BODY_BYTES, Math.max(MAX_BODY_BYTES, bound + SLACK_BYTES))
  } else cap = schema !== null && carriesFile(schema) ? MAX_ACTION_BODY_BYTES : MAX_BODY_BYTES
  caps.set(contract, cap)
  return cap
}
