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

/** A number as an input holds it: digits, a point and more digits, perhaps a sign. */
const NUMBER = /^-?\d+(?:\.\d+)?$/

/**
 * The numbers a message holds (#1182), each a whole number of the text: a unit or a bracket may
 * touch it ("82kg", "(82)", "82,"), but no other digit, and no point or comma followed by a digit
 * ("182" and "8.2" are not 82). A comma between digits reads as a decimal point when one or two
 * digits follow it ("82,5"); "1,000" names no number, which holds rather than guesses.
 */
export function numbersIn(text: string): number[] {
  const plain = text.normalize('NFKC')
  const found: number[] = []
  for (const m of plain.matchAll(/\d+(?:[.,]\d+)?/g)) {
    const end = m.index + m[0].length
    // The regex never starts inside a run of digits; a point or comma between digits on either
    // side means this is part of a longer number.
    if (/\d[.,]$/.test(plain.slice(0, m.index)) || /^[.,]\d/.test(plain.slice(end))) continue
    const [whole = '', comma] = m[0].split(',')
    if (comma !== undefined && comma.length > 2) continue
    found.push(Number(comma === undefined ? whole : `${whole}.${comma}`))
  }
  return found
}

/**
 * Whether the message names this text or number: a text by its words in order, a number by its
 * value as a whole number of the message ("82.50" names 82.5), its sign aside.
 */
function named(message: string, said: readonly string[], value: string): boolean {
  if (NUMBER.test(value)) {
    const n = Math.abs(Number(value))
    return numbersIn(message).includes(n)
  }
  return forms(value).some((f) => hasExactTerm(said, words(f)))
}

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
 * Whether the owner's words of this message, as typed, name every text and number of a call's
 * input (an op's name aside). An input with neither names nothing: such a call is never run by name.
 */
export function namedBy(message: string, input: unknown): boolean {
  const values = inputValues(input)
  const said = words(message)
  return values.length > 0 && values.every((v) => named(message, said, v))
}
