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
 * A call's shape (ADR-0056): its fields, ops and switches, with every text and number blanked. A
 * later call runs by name only when a call of the same shape ran first, so "make A and B optional"
 * never lets a remove of B, or a switch the other way, through.
 */
function shape(value: unknown, key = ''): unknown {
  if (typeof value === 'string') return key === 'op' ? value : ''
  if (typeof value === 'number') return 0
  if (Array.isArray(value)) return value.map((v) => shape(v))
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, shape(v, k)]),
    )
  }
  return value
}

/** The action and the shape of its input, as one key: what "the same kind of change" means. */
export const callShape = (action: string, input: unknown): string =>
  `${action}\n${JSON.stringify(shape(input))}`

/**
 * Whether the owner's words of this message name every text and number of a call's input (an op's
 * name aside). An input with neither names nothing: such a call is never run by name.
 */
export function namedBy(message: readonly string[], input: unknown): boolean {
  const values = inputValues(input)
  return values.length > 0 && values.every((v) => named(message, v))
}

/** Every text and number of an input at any depth, an op's name included. */
const everyValue = (input: unknown): string[] => {
  if (typeof input === 'string') return [input]
  if (typeof input === 'number') return [String(input)]
  if (Array.isArray(input)) return input.flatMap(everyValue)
  if (typeof input === 'object' && input !== null) return Object.values(input).flatMap(everyValue)
  return []
}

/**
 * As `namedBy`, with an op's name counted too (#306). `namedBy` leaves an op out because a call
 * runs by name only after one of the same shape, op and all, already ran. A first change has no
 * such call before it, so while the chat's memory holds outside text the owner's words must name
 * the op as well ("remove" is never run on a thing the message only asked to tick).
 */
export function namedWholly(message: readonly string[], input: unknown): boolean {
  const values = everyValue(input)
  return values.length > 0 && values.every((v) => named(message, v))
}
