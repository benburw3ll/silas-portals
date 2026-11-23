// Whether the owner's own words name a call's input (ADR-0056): a plain Telegram message runs a
// later change of an action that already ran when the message names what it changes ("tick Food
// A, Food B and Food C"). Deterministic and with no AI, and it fails towards holding: a call
// whose input holds anything the message doesn't say is held, as ADR-0050 holds it.
import { inputValues } from '../confirm/plan.ts'
import { hasExactTerm, words } from './select.ts'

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
  forms(value).some((f) => hasExactTerm(message, words(f)))

/**
 * Whether the owner's words of this message name every text and number of a call's input (an op's
 * name aside). An input with neither names nothing: such a call is never run by name.
 */
export function namedBy(message: readonly string[], input: unknown): boolean {
  const values = inputValues(input)
  return values.length > 0 && values.every((v) => named(message, v))
}
