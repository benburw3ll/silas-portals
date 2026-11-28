// Shopping (#1019) with a fake browser serving the hand-written search page and a fake clock:
// a known thing goes into the cart, a new one becomes a wish with candidates, the confirm is the
// one gate. Invented products and prices only; the add-to-cart link is never opened.
import type { ActionContract, PluginContext } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  basket,
  basketAdd,
  basketClear,
  basketConfirm,
  basketSet,
  importOrders,
  shop,
  wishDrop,
  wishes,
  wishPick,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { amazonPlugin } from '../server/index.ts'
import { basket as basketRows } from '../server/schema.ts'
import { setState } from '../server/state.ts'
import { fixture } from './fixtures.ts'

const NOW = new Date('2026-04-02T12:00:00.000Z')
// A PNG's signature and a few bytes: enough for ctx.blobs to tell its type.
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72])
const pictures: string[] = []
const plugin = amazonPlugin({
  fetchPicture: (url) => {
    pictures.push(url)
    return Promise.resolve(new Response(PNG, { headers: { 'content-type': 'image/png' } }))
  },
})

const run = async <I extends z.ZodType, O extends z.ZodType>(
  contract: ActionContract<I, O>,
  input: z.input<I>,
  ctx: PluginContext,
): Promise<z.output<O>> => {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error(`no action ${contract.name}`)
  return contract.output.parse(await found.run(contract.input.parse(input), ctx))
}

const CSV = [
  'Website,Order ID,Order Date,Currency,Unit Price,ASIN,Quantity,Order Status,Product Name',
  'Amazon.com,111-0000001-0000001,2026-03-01T15:00:00Z,USD,2.49,B0EXAMPLE1,2,Closed,Example Oat Drink 1 L',
  '',
].join('\n')

const SEARCH = fixture('search.html')

/** A home with one order, a browser linked and allowed, the search page for every search. */
const home = async (browser: FakeContextOptions['browser'] = {}, csv = CSV) => {
  const fake = fakeContext({
    now: NOW,
    db: testDb(plugin.migrations),
    browser: {
      state: { linked: true, allowed: ['www.amazon.com'] },
      page: (url) => ({ url, html: SEARCH }),
      ...browser,
    },
  })
  await run(importOrders, { csv }, fake.ctx)
  return fake
}

describe('amazon.shop', () => {
  it('carts a known thing and finds candidates for a new one, without sponsored or too dear', async () => {
    const fake = await home()
    const out = await run(
      shop,
      { items: [{ query: 'oat drink' }, { query: 'phone stand', maxPrice: 20 }] },
      fake.ctx,
    )
    expect(out.carted.map((l) => [l.asin, l.state, l.why])).toEqual([
      ['B0EXAMPLE1', 'proposed', 'usual'],
    ])
    expect(out.wishes).toHaveLength(1)
    const wish = out.wishes[0]
    expect(wish?.state).toBe('pick')
    expect(wish?.candidates.map((c) => [c.asin, c.price?.minor, c.rating, c.ratings])).toEqual([
      ['B0EXSTAND1', 1299, 4.6, 1234],
      ['B0EXSTAND4', 849, 4.1, 87],
    ])
    expect(wish?.candidates.every((c) => c.image !== null)).toBe(true)
    // The struck price, the deal badge and the delivery line (#1040); the second card has none.
    expect(wish?.candidates.map((c) => [c.listPrice?.minor ?? null, c.deal, c.delivery])).toEqual([
      [1999, 'Limited time deal', 'Delivery Example day'],
      [null, null, null],
    ])
    // Answering Silas, the kept pictures go to the chat, each with its number, name and price.
    expect(out.chatPhotos?.map((p) => [p.type, p.caption])).toEqual([
      ['image/png', '1. Example Aluminium Phone Stand, Adjustable · $12.99'],
      ['image/png', '2. Example Mini Phone Stand, 2 Pack · $8.49'],
    ])
    expect(Buffer.from(out.chatPhotos?.[0]?.data ?? '', 'base64')).toEqual(Buffer.from(PNG))
    expect((await run(wishes, {}, fake.ctx)).chatPhotos).toHaveLength(2)
    expect((await run(wishes, { via: 'widget' }, fake.ctx)).chatPhotos).toBeUndefined()
    expect(fake.fetched).toEqual(['https://www.amazon.com/s?k=phone+stand'])
    expect(pictures.every((u) => u.startsWith('https://m.media-amazon.com/images/I/'))).toBe(true)
    // The cart has no link until the owner confirms.
    expect((await run(basket, {}, fake.ctx)).cartUrl).toBeNull()
  })

  it('leaves a wish looking while the browser is closed, and refuses the 11th search of a day', async () => {
    const away = await home({ state: { linked: true, away: true, allowed: ['www.amazon.com'] } })
    const waited = await run(shop, { items: [{ query: 'phone stand' }] }, away.ctx)
    expect(waited.wishes[0]?.state).toBe('looking')
    expect(waited.wishes[0]?.waiting).toBe(
      'The browser is closed: it searches when you press Refresh.',
    )
    expect(away.fetched).toEqual([])

    const busy = await home()
    await setState(busy.ctx, 'searches:2026-04-02', 10)
    const refused = await run(shop, { items: [{ query: 'phone stand' }] }, busy.ctx)
    expect(refused.wishes[0]?.state).toBe('looking')
    expect(refused.wishes[0]?.waiting).toBe(
      'Amazon was searched 10 times today: it searches again tomorrow.',
    )
    expect(busy.fetched).toEqual([])
  })

  it('searches for words that only begin a word of something bought, and never carts it (#1132)', async () => {
    const fake = await home(
      {},
      [
        'Website,Order ID,Order Date,Currency,Unit Price,ASIN,Quantity,Order Status,Product Name',
        'Amazon.com,111-0000002-0000002,2026-03-01T15:00:00Z,USD,3.29,B0EXRICE01,1,Closed,Example Lightly Salted Rice Cakes',
        '',
      ].join('\n'),
    )
    const out = await run(shop, { items: [{ query: 'salt' }] }, fake.ctx)
    expect(out.carted).toEqual([])
    expect(out.wishes.map((w) => w.words)).toEqual(['salt'])
    expect(fake.fetched).toEqual(['https://www.amazon.com/s?k=salt'])
    expect((await run(basket, {}, fake.ctx)).lines).toEqual([])
    // Added by words, it is unmatched, with the rice cakes as the closest thing bought.
    const added = await run(
      basketAdd,
      { items: [{ query: 'salt' }, { query: 'rice cakes' }] },
      fake.ctx,
    )
    expect(added.unmatched).toEqual(['salt'])
    expect(added.closest).toEqual([
      { query: 'salt', name: 'Example Lightly Salted Rice Cakes', asin: 'B0EXRICE01' },
    ])
    expect(added.lines.map((l) => l.asin)).toEqual(['B0EXRICE01'])
  })
})

describe('amazon.wishPick and amazon.basketConfirm', () => {
  it('picks only a candidate, then confirms exactly the unsent lines', async () => {
    const fake = await home()
    const found = await run(shop, { items: [{ query: 'phone stand', maxPrice: 20 }] }, fake.ctx)
    const id = found.wishes[0]?.id ?? 0
    await expect(run(wishPick, { id, asin: 'B0EXSPON01' }, fake.ctx)).rejects.toMatchObject({
      code: 'not_a_candidate',
    })
    const picked = await run(wishPick, { id, asin: 'B0EXSTAND4' }, fake.ctx)
    expect(picked.basket.lines.map((l) => [l.asin, l.state, l.why, l.from])).toEqual([
      ['B0EXSTAND4', 'proposed', 'picked', 2],
    ])
    expect((await run(wishes, {}, fake.ctx)).wishes).toEqual([])

    // No browser to fill the cart with: the confirm hands over links (#1331, #1334).
    const links = { ...fake.ctx, browser: fakeContext().ctx.browser }
    const sent = await run(basketConfirm, {}, links)
    const link = new URL(sent.cartUrl ?? '')
    expect(link.host).toBe('www.amazon.com')
    expect(link.pathname).toBe('/gp/aws/cart/add.html')
    expect(link.search).toBe('?ASIN.1=B0EXSTAND4&Quantity.1=1')
    expect(sent.estimate).toEqual({ minor: 849, currency: 'USD' })
    // Only its link went: the next confirm takes it again, with a line added since (#1331).
    await run(basketAdd, { items: [{ query: 'oat drink', quantity: 1 }] }, fake.ctx)
    const next = await run(basketConfirm, {}, links)
    expect(next.lines.map((l) => l.asin)).toEqual(['B0EXAMPLE1', 'B0EXSTAND4'])
    const after = await run(basket, {}, fake.ctx)
    expect(after.lines.every((l) => l.state === 'linked')).toBe(true)
    expect(after.cartUrl).toBe(
      'https://www.amazon.com/gp/aws/cart/add.html?ASIN.1=B0EXAMPLE1&Quantity.1=1&ASIN.2=B0EXSTAND4&Quantity.2=1',
    )
  })

  it('answers every line in a cart with what the carts hold, and only an empty basket with nothing_to_confirm (#1331)', async () => {
    const fake = await home()
    await run(basketAdd, { items: [{ query: 'oat drink', quantity: 2 }] }, fake.ctx)
    // A cart on Amazon holds it (a fill read it back).
    await fake.ctx.db.update(basketRows).set({ state: 'sent', sentAt: NOW.toISOString() })
    const held = run(basketConfirm, {}, fake.ctx)
    await expect(held).rejects.toMatchObject({
      code: 'all_in_cart',
      status: 409,
      next: 'Open your cart on Amazon to look it over and buy there.',
    })
    // The cart's page didn't read here: the lines say what went in, with the cart's link.
    await expect(held).rejects.toMatchObject({
      message: [
        'Everything in the basket is in your carts on Amazon already; nothing was ordered.',
        'Your Amazon cart: 2x Example Oat Drink 1 L. https://www.amazon.com/gp/cart/view.html',
      ].join('\n'),
    })
    expect((await run(basket, {}, fake.ctx)).lines.map((l) => l.state)).toEqual(['sent'])
    await run(basketClear, {}, fake.ctx)
    await expect(run(basketConfirm, {}, fake.ctx)).rejects.toMatchObject({
      code: 'nothing_to_confirm',
      next: 'Add things to the basket first, then confirm.',
    })
  })

  it('says a held basket line or wish by its name, never its id (#1117)', async () => {
    const fake = await home()
    const found = await run(shop, { items: [{ query: 'phone stand', maxPrice: 20 }] }, fake.ctx)
    const id = found.wishes[0]?.id ?? 0
    const line = async (contract: ActionContract, input: unknown) => {
      const a = plugin.actions.find((x) => x.contract === contract)
      return await a?.describe?.(contract.input.parse(input), fake.ctx)
    }
    expect(await line(basketSet, { asin: 'B0EXAMPLE1', quantity: 3 })).toBe(
      'Set Example Oat Drink 1 L to 3 in the basket',
    )
    expect(await line(basketSet, { asin: 'B0EXAMPLE1', quantity: 0 })).toBe(
      'Set Example Oat Drink 1 L to 0 in the basket, which takes it out',
    )
    expect(await line(wishPick, { id, asin: 'B0EXSTAND4' })).toBe(
      'Put Example Mini Phone Stand, 2 Pack in the basket for phone stand',
    )
    expect(await line(wishPick, { id, asin: 'B0EXSPON01' })).toBeNull()
    expect(await line(wishDrop, { id })).toBe('Drop the wish for phone stand')
  })

  it('starts a sent line again from the new amount, so the next link holds only that', async () => {
    const fake = await home({ state: {} })
    await run(basketAdd, { items: [{ query: 'oat drink', quantity: 2 }] }, fake.ctx)
    expect((await run(basketConfirm, {}, fake.ctx)).cartUrl).toContain('Quantity.1=2')
    // A cart on Amazon holds those two now.
    await fake.ctx.db.update(basketRows).set({ state: 'sent' })
    const again = await run(shop, { items: [{ query: 'oat drink' }] }, fake.ctx)
    expect(again.carted.map((l) => l.quantity)).toEqual([1])
    expect((await run(basketConfirm, {}, fake.ctx)).cartUrl).toBe(
      'https://www.amazon.com/gp/aws/cart/add.html?ASIN.1=B0EXAMPLE1&Quantity.1=1',
    )
  })

  it('starts a linked line again from the new amount: a second x3 after a links-only confirm is 3, not 6 (#1331)', async () => {
    const fake = await home({ state: {} })
    await run(basketAdd, { items: [{ query: 'oat drink', quantity: 3 }] }, fake.ctx)
    await run(basketConfirm, {}, fake.ctx)
    expect((await run(basket, {}, fake.ctx)).lines.map((l) => [l.state, l.quantity])).toEqual([
      ['linked', 3],
    ])
    await run(basketAdd, { items: [{ query: 'oat drink', quantity: 3 }] }, fake.ctx)
    const [line] = await fake.ctx.db.select().from(basketRows)
    expect([line?.state, line?.quantity, line?.why, line?.sentAt]).toEqual([
      'added',
      3,
      'owner',
      null,
    ])
    expect((await run(basketConfirm, {}, fake.ctx)).cartUrl).toBe(
      'https://www.amazon.com/gp/aws/cart/add.html?ASIN.1=B0EXAMPLE1&Quantity.1=3',
    )
  })

  it('marks the confirm never automatable, risky with money, and shipped as ask', () => {
    // An automation can't call it (#109), and a nudge's steps (message, cue, lock, voice) call no
    // portal's action: the confirm runs only on the owner's own say-so.
    expect(basketConfirm.automatable).toBe(false)
    expect(basketConfirm.risk).toBe('money')
    expect(manifest.master?.may?.['amazon.basketConfirm']).toBe('ask')
    // Its one nudge (amazon.priceRose, #1039) only sends a message; no check-in runs a command.
    const nudges = manifest.master?.nudges ?? []
    expect(nudges.some((n) => 'checkIn' in n)).toBe(false)
    expect(
      nudges.flatMap((n) => ('ladder' in n ? (n.ladder ?? []) : [])).map((s) => s.kind),
    ).toEqual(['message'])
  })
})

describe('/amazon', () => {
  it('shows the cart with its confirm button and a wish with a pick button per candidate', async () => {
    const fake = await home()
    await run(
      shop,
      { items: [{ query: 'oat drink' }, { query: 'phone stand', maxPrice: 20 }] },
      fake.ctx,
    )
    const command = plugin.commands.find((c) => c.command === 'amazon')
    const reply = await command?.run('', fake.ctx)
    expect(reply?.text).toContain('1x Example Oat Drink 1 L (your usual)')
    expect(reply?.text).toContain('1. Example Aluminium Phone Stand, Adjustable · $12.99 · ★4.6')
    const buttons = (reply?.buttons ?? []).flat()
    expect(buttons).toContainEqual({ text: 'Confirm and open', command: '/amazon confirm' })
    const picks = buttons.filter((b) => b.command.startsWith('/amazon pick '))
    expect(picks.map((b) => b.text)).toEqual(['Pick 1', 'Pick 2'])
    const confirmed = await command?.run('confirm', {
      ...fake.ctx,
      browser: fakeContext().ctx.browser,
    })
    expect(confirmed?.text).toContain(
      'https://www.amazon.com/gp/aws/cart/add.html?ASIN.1=B0EXAMPLE1',
    )
  })
})
