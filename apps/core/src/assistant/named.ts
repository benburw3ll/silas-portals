// Whether the owner's own words name a call's input (ADR-0056): a plain Telegram message runs a
// later change of an action that already ran when the message names what it changes ("tick Food
// A, Food B and Food C"). Deterministic and with no AI, and it fails towards holding: a call
// whose input holds anything the message doesn't say is held, as ADR-0050 holds it.
import { inputValues } from '../confirm/plan.ts'
import { words } from './select.ts'

const singular = (w: string): string => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w)

/** The message's words contain these words in order, next to each other; a plural counts. */
function hasRun(message: readonly string[], run: readonly string[]): boolean {
  if (run.length === 0) return false
  const same = (a: string, b: string) => a === b || singular(a) === singular(b)
  for (let i = 0; i + run.length <= message.length; i++) {
    if (run.every((w, k) => same(message[i + k] ?? '', w))) return true
  }
  return false
}

/**
 * The ways a text may be named: whole, without its amount in brackets ("Rice (1 cup)" as
 * "Rice"), and without a folder before a colon ("Meal 2: Rice" as "Rice").
 */
function forms(text: string): string[] {
  const bare = text.replace(/\s*[([][^)\]]*[)\]]/g, ' ').trim()
  const colon = bare.lastIndexOf(':')
  return [text, bare, colon < 0 ? '' : bare.slice(colon + 1).trim()]
}

/** Whether the message's words name this text or number. */
const named = (message: readonly string[], value: string): boolean =>
  forms(value).some((f) => hasRun(message, words(f)))

/**
 * Whether the owner's words of this message name every text and number of a call's input (an op's
 * name aside). An input with neither names nothing: such a call is never run by name.
 */
export function namedBy(message: readonly string[], input: unknown): boolean {
  const values = inputValues(input)
  return values.length > 0 && values.every((v) => named(message, v))
}
