// The owner's own carts on Amazon (#1133), with the fake browser serving hand-written cart pages
// and a fake clock: the reader keeps only the active cart's rows, an empty local cart says so, a
// page it doesn't know is read once more drawn and else sets "Amazon changed its pages" with its
// skeleton, and a stop reads nothing more. Invented products, ids and prices only.
import type { ActionContract, PluginContext } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { asc, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { cart, importOrders, overview } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { amazonPlugin } from '../server/index.ts'
import { pageKind, parseCart } from '../server/pages.ts'
import { STOP_TEXT } from '../server/reading.ts'
import { basket, lines, prices } from '../server/schema.ts'
import type { SkeletonKind } from '../server/skeleton.ts'
import { setState } from '../server/state.ts'
import { fixture } from './fixtures.ts'

const NOW = new Date('2026-04-02T12:00:00.000Z')
const HOST = 'www.amazon.com'
const FRESH = 'QW1hem9uIEZyZXNo'
const MAIN = `https://${HOST}/gp/cart/view.html`
const LOCAL = `https://${HOST}/cart/localmarket?almBrandId=${FRESH}`

const skeletons: { kind: SkeletonKind; text: string }[] = []
const plugin = amazonPlugin({
  fetchPicture: () => Promise.reject(new Error('no pictures here')),
  writeSkeleton: (_ctx, kind, text) => {
    skeletons.push({ kind, text })
    return Promise.resolve()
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
  'Amazon.com,111-0000001-0000001,2026-03-01T15:00:00Z,USD,2.29,B0EXAMPLE1,1,Closed,Example Oat Drink 1 L',
  'Amazon.com,111-0000001-0000001,2026-03-01T15:00:00Z,USD,1.99,B0EXFRESH1,2,Closed,Example Broccoli Crowns',
  '',
].join('\n')

type Browser = NonNullable<FakeContextOptions['browser']>

/**
 * A home with two products bought, the broccoli from Amazon Fresh, and the browser linked. A page
 * is a fixture's name, or one the browser ended up at another address for (`at`, a redirect).
 */
async function home(
  pages: Record<string, string | { file: string; at: string }>,
  state: Browser['state'] = {},
) {
  skeletons.length = 0
  const fake = fakeContext({
    now: NOW,
    db: testDb(plugin.migrations),
    browser: {
      state: { linked: true, allowed: [HOST], ...state },
      page: (url, how) => {
        const file = pages[`${how.drawn ? 'drawn:' : ''}${url}`] ?? pages[url]
        if (file === undefined) return { url, status: 404 }
        return typeof file === 'string'
          ? { url, html: fixture(file) }
          : { url: file.at, html: fixture(file.file) }
      },
    },
  })
  await run(importOrders, { csv: CSV }, fake.ctx)
  await fake.ctx.db.update(lines).set({ almBrand: FRESH }).where(eq(lines.asin, 'B0EXFRESH1'))
  return fake
}

describe('parseCart', () => {
  it("reads the active cart's rows and subtotal, never Saved for later", () => {
    const html = fixture('cart-main.html')
    expect(pageKind(html)).toBe('cart')
    const read = parseCart(html, 'USD')
    expect(read).toEqual({
      kind: 'cart',
      subtotal: 1997,
      lines: [
        {
          asin: 'B0EXAMPLE1',
          name: 'Example Oat Drink 1 L',
          quantity: 2,
          priceMinor: 249,
          inStock: true,
        },
        {
          asin: 'B0EXAMPLE2',
          name: 'Example Phone Stand',
          quantity: 1,
          priceMinor: 999,
          inStock: true,
        },
        {
          asin: 'B0EXAMPLE3',
          name: 'Example Dish Soap',
          quantity: 1,
          priceMinor: 500,
          inStock: false,
        },
      ],
    })
  })

  it('reads an empty local cart, the guessed local rows, and nothing from a page it does not know', () => {
    expect(pageKind(fixture('cart-local-empty.html'))).toBe('cart')
    expect(parseCart(fixture('cart-local-empty.html'), 'USD')).toEqual({ kind: 'empty' })
    // A thing sold by weight is one; with no subtotal block, the rows' sum.
    expect(parseCart(fixture('cart-local.html'), 'USD')).toMatchObject({
      kind: 'cart',
      subtotal: 3 * 199 + 79,
      lines: [
        { asin: 'B0EXFRESH1', quantity: 3, priceMinor: 199 },
        { asin: 'B0EXFRESH2', quantity: 1, priceMinor: 79 },
      ],
    })
    expect(parseCart(fixture('changed.html'), 'USD')).toEqual({ kind: 'unknown' })
    // The other readers' pages keep their kinds.
    expect(pageKind(fixture('buy-again.html'))).toBe('buy-again')
    expect(pageKind(fixture('search.html'))).toBe('search')
  })
})

describe('amazon.cart', () => {
  it('reads the main cart and the Fresh cart, each with its link, and keeps the prices of things bought', async () => {
    const fake = await home({ [MAIN]: 'cart-main.html', [LOCAL]: 'cart-local-empty.html' })
    const out = await run(cart, {}, fake.ctx)
    expect(fake.fetched).toEqual([MAIN, LOCAL])
    expect(out.note).toBeNull()
    expect(out.carts.map((c) => [c.store?.name ?? null, c.state, c.lines.length, c.link])).toEqual([
      [null, 'items', 3, MAIN],
      ['Amazon Fresh', 'empty', 0, LOCAL],
    ])
    expect(out.carts[0]?.subtotal).toEqual({ minor: 1997, currency: 'USD' })
    expect(out.carts[0]?.lines[0]).toEqual({
      asin: 'B0EXAMPLE1',
      name: 'Example Oat Drink 1 L',
      quantity: 2,
      price: { minor: 249, currency: 'USD' },
      inStock: true,
    })
    // Today's price of the one product the owner bought that a cart showed.
    const kept = await fake.ctx.db
      .select({ asin: prices.asin, minor: prices.priceMinor })
      .from(prices)
    expect(kept).toEqual([{ asin: 'B0EXAMPLE1', minor: 249 }])
    // Only the local carts when asked.
    const local = await home({ [LOCAL]: 'cart-local-empty.html' })
    expect((await run(cart, { which: 'local' }, local.ctx)).carts).toHaveLength(1)
    expect(local.fetched).toEqual([LOCAL])
  })

  it('reads a page it does not know once more drawn, and else sets the attention and writes its skeleton', async () => {
    const drawn = await home(
      { [MAIN]: 'cart-main.html', [LOCAL]: 'changed.html', [`drawn:${LOCAL}`]: 'cart-local.html' },
      { drawn: [HOST] },
    )
    const out = await run(cart, { which: 'local' }, drawn.ctx)
    expect(drawn.drawnReads).toEqual([LOCAL])
    expect(out.carts[0]?.state).toBe('items')
    expect(skeletons).toEqual([])

    const off = await home({ [MAIN]: 'cart-main.html', [LOCAL]: 'changed.html' })
    const unknown = await run(cart, {}, off.ctx)
    expect(off.drawnReads).toEqual([])
    expect(unknown.carts.map((c) => c.state)).toEqual(['items', 'unknown'])
    expect(unknown.carts[1]?.link).toBe(LOCAL)
    expect(unknown.note).toBe('Amazon changed its pages')
    expect((await run(overview, {}, off.ctx)).source.attention).toBe('Amazon changed its pages')
    expect(skeletons.map((s) => s.kind)).toEqual(['cart'])
    // Structure only: the page's words never reach the skeleton.
    expect(skeletons[0]?.text).not.toContain('Oat Drink')
  })

  it("never gives the main cart's rows as the Fresh cart's when Amazon redirects there (#1136)", async () => {
    const fake = await home({
      [MAIN]: 'cart-main.html',
      [LOCAL]: { file: 'cart-main.html', at: MAIN },
    })
    const out = await run(cart, {}, fake.ctx)
    expect(out.carts.map((c) => [c.store?.name ?? null, c.state, c.lines.length])).toEqual([
      [null, 'items', 3],
      ['Amazon Fresh', 'unknown', 0],
    ])
    expect(out.note).toBe(
      "Amazon showed another page instead of your Amazon Fresh cart, so that cart wasn't read: open it on Amazon.",
    )
    // Not a changed page: no attention, no skeleton.
    expect((await run(overview, {}, fake.ctx)).source.attention).toBeNull()
    expect(skeletons).toEqual([])
  })

  it('reads nothing with the browser closed, and nothing more after a sign-in', async () => {
    const closed = await home({ [MAIN]: 'cart-main.html' }, { away: true })
    const away = await run(cart, {}, closed.ctx)
    expect(away).toMatchObject({ carts: [], note: STOP_TEXT.away })
    expect(closed.fetched).toEqual([])

    const signIn = await home({ [MAIN]: 'sign-in.html', [LOCAL]: 'cart-local-empty.html' })
    const stopped = await run(cart, {}, signIn.ctx)
    expect(stopped).toMatchObject({ carts: [], note: 'Sign in to Amazon in your browser' })
    expect(signIn.fetched).toEqual([MAIN])
  })

  it('re-opens a sent line its cart no longer holds, never one an order since holds (#1331)', async () => {
    const fake = await home({ [MAIN]: 'cart-main.html', [LOCAL]: 'cart-local-empty.html' })
    // The peas were ordered again on the day they went in the Fresh cart.
    await run(
      importOrders,
      {
        csv: [
          'Website,Order ID,Order Date,Currency,Unit Price,ASIN,Quantity,Order Status,Product Name',
          'Amazon.com,111-0000002-0000002,2026-04-01T18:00:00Z,USD,2.49,B0EXFRESH2,1,Closed,Example Frozen Peas',
          '',
        ].join('\n'),
      },
      fake.ctx,
    )
    await fake.ctx.db.update(lines).set({ almBrand: FRESH }).where(eq(lines.asin, 'B0EXFRESH2'))
    const sentAt = '2026-04-01T10:00:00.000Z'
    const row = (asin: string, name: string) => ({
      asin,
      name,
      quantity: 1,
      state: 'sent',
      sentAt,
      createdAt: sentAt,
      updatedAt: sentAt,
    })
    await fake.ctx.db
      .insert(basket)
      .values([
        row('B0EXAMPLE1', 'Example Oat Drink 1 L'),
        row('B0EXFRESH1', 'Example Broccoli Crowns'),
        row('B0EXFRESH2', 'Example Frozen Peas'),
      ])
    const states = async () =>
      Object.fromEntries(
        (await fake.ctx.db.select().from(basket).orderBy(asc(basket.asin))).map((b) => [
          b.asin,
          b.state,
        ]),
      )
    // The orders weren't read since they went in: an order may hold them, so they stay sent.
    await setState(fake.ctx, 'ordersAt', '2026-04-01T09:00:00.000Z')
    await run(cart, {}, fake.ctx)
    expect(await states()).toEqual({ B0EXAMPLE1: 'sent', B0EXFRESH1: 'sent', B0EXFRESH2: 'sent' })
    // Read since: the broccoli the empty Fresh cart doesn't hold goes again; the peas an order
    // holds, and the oat drink the main cart holds, stay.
    await setState(fake.ctx, 'ordersAt', '2026-04-02T07:40:00.000Z')
    await run(cart, {}, fake.ctx)
    expect(await states()).toEqual({
      B0EXAMPLE1: 'sent',
      B0EXFRESH1: 'linked',
      B0EXFRESH2: 'sent',
    })
  })

  it('is a tool that reads only, never automatable, and "cart" brings it into a message', () => {
    expect(cart.tool).not.toBe(false)
    expect(cart.mutates).toBe(false)
    expect(cart.automatable).toBe(false)
    expect(manifest.keywords).toContain('cart')
    expect(cart.description).toContain('Fresh cart')
  })
})

describe('/amazon cart', () => {
  it('lists each cart by name, a line per product, its subtotal and its link', async () => {
    const fake = await home({ [MAIN]: 'cart-main.html', [LOCAL]: 'cart-local-empty.html' })
    const command = plugin.commands.find((c) => c.command === 'amazon')
    const reply = await command?.run('cart', fake.ctx)
    expect(reply?.text.split('\n')).toEqual([
      '**Amazon:** Your carts on Amazon now:',
      'Amazon cart:',
      '2x Example Oat Drink 1 L · $2.49',
      '1x Example Phone Stand · $9.99',
      '1x Example Dish Soap · $5.00 · out of stock',
      `Subtotal $19.97: ${MAIN}`,
      `Amazon Fresh cart: empty. ${LOCAL}`,
    ])
  })
})
