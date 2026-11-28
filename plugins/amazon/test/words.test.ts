// What the tools tell Silas about the basket and Amazon's own carts (#1137): a cart question
// reaches amazon.cart, a basket question amazon.basket, a line Silas called wrong is never
// confirmed, and amazon.shop says what the owner's Save will do. Contract words only.
import { describe, expect, it } from 'vitest'
import { basket, basketConfirm, cart, shop } from '../contract.ts'
import { manifest } from '../manifest.ts'

describe("Silas's words for the basket and Amazon's carts (#1137)", () => {
  it('brings both tools into "my Fresh cart" and "my basket", and names which is which', () => {
    // A word of the message names the portal, so its tools, amazon.cart among them, come along.
    expect(manifest.keywords).toEqual(expect.arrayContaining(['cart', 'basket']))
    expect(cart.tool).toBe(true)
    expect(cart.description).toContain('their Fresh cart ("what\'s in my Fresh cart")')
    expect(basket.description).toContain(
      '"My cart", "my Amazon cart" and "my Fresh cart" mean Amazon\'s own carts: call amazon.cart for those.',
    )
    expect(basket.description).toContain('the list Silas keeps before anything goes to Amazon')
    // Nothing in the basket's words sends a cart question to the wishes.
    expect(basket.description).not.toMatch(/wish/i)
  })

  it('tells Silas what to say for a fill, every refusal and checkout, and never to invent the result (#1332, #1333, #1334, ADR-0080)', () => {
    const words = basketConfirm.description
    for (const w of [
      // The fill: under way, it reports by itself, nothing ordered, and right after basketAdd.
      '`note` says "Filling your Amazon Fresh cart…"; say that it is under way',
      'It sends the owner one message by itself when it ends',
      'never guess or make up its result',
      "Run it straight after amazon.basketAdd when the owner's own message asked for things in their cart, with no input at all: `{}`.",
      // An input with its defaults filled in is 32 characters, and an owner's own ask runs empty (#1340).
      "Its fields are the body's, and `checkout` is only for an explicit ask to go to checkout.",
      'Say plainly that nothing was ordered',
      // Each refusal, and what the owner hears for it.
      '(`all_in_cart`): say what its words say each cart holds, with its link, and that nothing was ordered',
      'an empty basket is `nothing_to_confirm`',
      '(`fill_running`)',
      "(`acting_off`): say that the switch is off, that turning it on is the owner's own press at the PC",
      'the lines wait for their next ask',
      '(`browser_paused`)',
      'say its words and its one next step',
      // Checkout only on the owner's explicit ask.
      'Set `checkout` only when the owner asks to go to checkout',
    ]) {
      expect(words).toContain(w)
    }
    expect(basketConfirm.input.shape.checkout.description).toMatch(/^True only when the owner asks/)
    expect(basketConfirm.input.parse({})).toEqual({ via: 'silas', checkout: false })
  })

  it("never confirms a line Silas called wrong, and says what shop's Save will do", () => {
    expect(basketConfirm.description).toContain(
      "Don't confirm a line you told the owner is wrong: take it out first (amazon.basketSet with quantity 0) or ask.",
    )
    expect(shop.description).toContain(
      'say for each item what the Save will do: put their usual (name it) in the basket, or search for it',
    )
    // The charter names both kinds of cart, and the local-market ones.
    const knows = (manifest.master?.knows?.catalog ?? []).join('; ')
    expect(knows).toContain('A basket line is only a proposal')
    expect(knows).toContain("Amazon's carts: main, Fresh, Whole Foods")
  })
})
