// The owner's own cart ask (ADR-0080, #1338): the one exemption from the hold on outside text. The
// owner sends "<item> x3" from their phone and isn't at the PC to press Run, but the cart ask
// itself makes the hold: `amazon.basketAdd` answers with Amazon's product names, which are outside
// text (ADR-0059), so the `amazon.basketConfirm` after it would wait for Run.
//
// The exemption is decided by code from where the words came from, never by the model, and it
// fails towards holding. It covers one action, named here and nowhere else (no contract flag can
// open it), with empty input: the confirm fills the cart with what the basket holds and places
// nothing (ADR-0054, ADR-0079). It applies only when every condition holds:
//   - the turn's message is one the owner typed at a door (the caller says so: never a forward, a
//     quote, a photo's words, a voice note's transcript, chat memory, a held call's Run, an old
//     message or a turn core started);
//   - those words ask for the cart: an amount in the owner's shape ("x3", "3x", "3 of") or the cart
//     named ("put it in my cart", "add to my Amazon cart"), by a fixed pattern;
//   - `amazon.basketAdd` came back ok in an earlier round of this turn, so the confirm follows the
//     add the words asked for. An add that was held (an outside read came first) leaves the
//     confirm held too, and so does a confirm asked in the same round as the add. "Put it in my
//     cart" with no add this turn gets no exemption: the pattern only counts beside an add;
//   - every outside result the turn read so far came from an Amazon action;
//   - it wasn't granted already this turn: a second confirm is held.
// It lifts, for this one call, the holds that outside text made, the turn's own (ADR-0059
// decision 3) and the ten minutes after one (ADR-0061), and the plain message's hold on a later
// change of another action (ADR-0056, ADR-0062), which the confirm after the add is and whose
// empty input names nothing (ADR-0080 decision 6). `may` (`never` stays never), the AI caps,
// consent, an old message's and a plan's holds and a turn Silas started decide as before. Logs
// hold the action, the rule's name and counts, never the words.
import { ownerOf } from '@silas/sdk'

/** The rule's name, as the log gives it. */
export const OWN_CART_ASK = 'own-cart-ask'

/** The one action the exemption covers, and only with empty input. */
export const OWN_CART_ASK_ACTION = 'amazon.basketConfirm'

/** The add that must have come back ok in an earlier round of the turn for the confirm to pass. */
export const OWN_CART_ADD_ACTION = 'amazon.basketAdd'

/** The one portal whose outside text the turn may have read (ADR-0080 decision 3). */
const CART_PORTAL = 'amazon'

/** A count of one or two digits, never 0: what a basket line takes. */
const COUNT = String.raw`[1-9]\d?`
/** What may not touch an amount's number: a letter, a digit, a currency sign or a decimal part. */
const NOT_BEFORE = String.raw`(?<![\p{L}\p{N}$£€¥.,:/])`

/**
 * An amount in the owner's usual shape, each a fixed pattern:
 *   - "x3", "×3": the sign, then the count, touching ("x-ray" and "3 x 4" are not);
 *   - "3x": the count, then the sign, touching ("3xl" and "$3x" are not);
 *   - "3 of" before a word that isn't a pronoun ("3 of us went" is not).
 */
const AMOUNTS: readonly RegExp[] = [
  new RegExp(String.raw`(?<![\p{L}\p{N}])[x×]${COUNT}(?!\p{L}|\p{N}|[.,:]\p{N})`, 'iu'),
  new RegExp(String.raw`${NOT_BEFORE}${COUNT}[x×](?![\p{L}\p{N}])`, 'iu'),
  new RegExp(
    String.raw`${NOT_BEFORE}${COUNT}\s+of\s+` +
      String.raw`(?!(?:us|them|you|we|they|those|these|which|whom|it|me|him|her|his|hers|mine|yours|ours|theirs)\b)\p{L}`,
    'iu',
  ),
]

/**
 * The cart named with a word that puts something in it: "put it in my cart", "add Example Rice
 * Cakes to my Amazon cart", "pop two in the Fresh cart". "What's in my cart" puts nothing in, and
 * "the basket" is Silas's own list, not the cart.
 */
const NAMES_CART = new RegExp(
  String.raw`\b(?:put|add|pop|stick|throw|chuck|get|load)\b[^.!?\n]{0,60}?` +
    String.raw`\b(?:in|into|to|onto)\s+(?:(?:my|the|our)\s+)?` +
    String.raw`(?:(?:amazon\s+fresh|amazon|fresh|whole\s+foods|grocery)\s+)?cart\b`,
  'iu',
)

/** Whether the owner's own words ask for the cart: an amount in their shape, or the cart named. */
export const asksForCart = (text: string): boolean => {
  const plain = text.normalize('NFKC')
  return AMOUNTS.some((p) => p.test(plain)) || NAMES_CART.test(plain)
}

/** An input with nothing in it: `{}`, never a field, a default spelled out or anything else. */
const emptyInput = (input: unknown): boolean =>
  typeof input === 'object' &&
  input !== null &&
  !Array.isArray(input) &&
  Object.getPrototypeOf(input) === Object.prototype &&
  Reflect.ownKeys(input).length === 0

/** What the turn knows of where its words came from, for the exemption. */
export interface OwnAskTurn {
  /**
   * The owner's own words of this message, as they typed them at a door; null for any other turn
   * (a forward, a quote's words, a photo, a voice note, an old message, a turn core started).
   */
  typed: string | null
  /** The actions whose outside results the turn read so far. */
  outsideFrom: ReadonlySet<string>
  /** OWN_CART_ADD_ACTION came back ok in an earlier round of this turn. */
  added: boolean
}

/**
 * Whether this call is the owner's own cart ask's confirm (ADR-0080): `amazon.basketConfirm`
 * with empty input, after this turn's add came back ok, in a turn whose typed words ask for the
 * cart and whose outside text so far is all Amazon's. Pure, with no AI: the caller grants it once
 * a turn and decides which holds it lifts.
 */
export function ownCartAsk(action: string, input: unknown, turn: OwnAskTurn): boolean {
  return (
    action === OWN_CART_ASK_ACTION &&
    emptyInput(input) &&
    turn.added &&
    turn.typed !== null &&
    asksForCart(turn.typed) &&
    [...turn.outsideFrom].every((a) => ownerOf(a) === CART_PORTAL)
  )
}
