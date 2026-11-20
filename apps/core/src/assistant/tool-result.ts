// What Claude gets back from a tool (#206): the action's output, or one error shape for every
// tool, and never more than MAX_RESULT_CHARS of either. A longer result stays valid JSON: long
// texts and lists are cut short and marked, and the result says it was trimmed.
import { NOT_SET_UP } from '@silas/sdk'
import type { ActionOutcome } from '../plugins/host.ts'

/** The most of a tool's result Claude gets, as in v0.1. */
export const MAX_RESULT_CHARS = 8000

/** Where a value was wrong, and how: zod's path and message, never the value. */
export interface ToolIssue {
  path: (string | number)[]
  message: string
}

/**
 * Every way a tool can fail, as Claude gets it:
 * - `not_set_up`: the portal needs the owner to set it up first; `step` says how;
 * - `invalid_input`: Claude's input didn't fit the tool, with the issues; nothing ran;
 * - `invalid_output`: the action's result didn't fit its contract, with the issues; a write
 *   may have happened;
 * - `failed`: anything else, with the action's code and, for an expected failure, its message.
 */
export type ToolError =
  | { error: typeof NOT_SET_UP; step: string }
  | { error: 'invalid_input' | 'invalid_output'; issues: ToolIssue[] }
  | { error: 'failed'; code: string; message?: string }

const issuesOf = (issues: readonly { path: readonly PropertyKey[]; message: string }[]) =>
  issues.map((i) => ({
    path: i.path.map((p) => (typeof p === 'symbol' ? String(p) : p)),
    message: i.message,
  }))

/** The error shape for a call the plugin host didn't answer with an output. */
export function toolError(outcome: Extract<ActionOutcome, { ok: false }>): ToolError {
  if (outcome.error === NOT_SET_UP) {
    return { error: NOT_SET_UP, step: outcome.message ?? 'The portal needs setting up first.' }
  }
  if (outcome.error === 'invalid_input' || outcome.error === 'invalid_output') {
    return { error: outcome.error, issues: issuesOf(outcome.issues ?? []) }
  }
  return {
    error: 'failed',
    code: outcome.error,
    ...(outcome.message === undefined ? {} : { message: outcome.message }),
  }
}

/** Texts and lists cut ever shorter until the result fits: [longest text, most items]. */
const LEVELS: readonly (readonly [number, number])[] = [
  [4000, 100],
  [1000, 50],
  [300, 20],
  [100, 10],
  [40, 5],
  [10, 2],
]

/**
 * The first `n` UTF-16 units of `s`, one fewer when the cut would split an emoji in two: a lone
 * half isn't valid JSON to the API, which refuses the whole request.
 */
function head(s: string, n: number): string {
  const last = n > 0 ? s.charCodeAt(n - 1) : 0
  return s.slice(0, last >= 0xd800 && last <= 0xdbff ? n - 1 : n)
}

/** `value` with every text cut to `text` characters and every list to `items` items. */
function shrink(value: unknown, text: number, items: number): unknown {
  if (typeof value === 'string') return value.length > text ? `${head(value, text)}…` : value
  if (Array.isArray(value)) {
    const kept = value.slice(0, items).map((v) => shrink(v, text, items))
    return value.length > items ? [...kept, `…${String(value.length - items)} more`] : kept
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shrink(v, text, items)]))
  }
  return value
}

/**
 * A tool's result as Claude gets it: JSON of at most `max` characters. A longer one becomes
 * `{ trimmed, result }`, its texts and lists cut short and marked with "…"; one that still
 * doesn't fit becomes `{ trimmed, start }`, the start of its JSON as text. Either way it parses,
 * and `trimmed` says what was cut.
 */
export function resultText(value: unknown, max = MAX_RESULT_CHARS): string {
  const full = JSON.stringify(value ?? null)
  if (full.length <= max) return full
  const size = `The result had ${String(full.length)} characters, more than the ${String(max)} you get`
  for (const [text, items] of LEVELS) {
    const out = JSON.stringify({
      trimmed: `${size}, so long texts and lists are cut short (marked with …).`,
      result: shrink(value, text, items),
    })
    if (out.length <= max) return out
  }
  const trimmed = `${size}; this is the start of its JSON, cut off.`
  let keep = max
  for (;;) {
    const out = JSON.stringify({ trimmed, start: head(full, keep) })
    if (out.length <= max || keep === 0) return out
    keep = Math.max(0, keep - (out.length - max))
  }
}
