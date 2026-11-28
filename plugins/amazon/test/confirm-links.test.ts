// The confirm with "Let Silas click and type on this site" off (#1135): the add page's link holds
// the main store's lines only, a local-market store's lines get that store's own cart and product
// pages, the answer says how to let Silas fill the cart, and no word says a link adds anything.
// Invented products, ids and prices only.
import type { ActionContract, PluginContext } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { inArray } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { Basket, basket, basketAdd, basketConfirm, importOrders } from '../contract.ts'
import { amazonPlugin } from '../server/index.ts'
import { lines } from '../server/schema.ts'

const NOW = new Date('2026-04-02T12:00:00.000Z')
const HOST = 'www.amazon.com'
const FRESH = 'QW1hem9uIEZyZXNo'
const plugin = amazonPlugin({ fetchPicture: () => Promise.reject(new Error('no pictures here')) })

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
  'Amazon.com,111-0000001-0000001,2026-03-01T15:00:00Z,USD,2.49,B0EXAMPLE1,1,Closed,Example Oat Drink 1 L',
  'Amazon.com,111-0000001-0000001,2026-03-01T15:00:00Z,USD,1.99,B0EXFRESH1,2,Closed,Example Broccoli Crowns',
  'Amazon.com,111-0000001-0000001,2026-03-01T15:00:00Z,USD,0.79,B0EXFRESH2,1,Closed,Example Bananas',
  '',
].join('\n')

const said: string[] = []
const log = {
  info: (fields: object, msg?: string) => said.push(JSON.stringify([fields, msg])),
  warn: (fields: object, msg?: string) => said.push(JSON.stringify([fields, msg])),
  error: (fields: object, msg?: string) => said.push(JSON.stringify([fields, msg])),
  debug: () => undefined,
  child: () => log,
} as unknown as NonNullable<FakeContextOptions['log']>

type BrowserState = NonNullable<NonNullable<FakeContextOptions['browser']>['state']>
const HERE: BrowserState = { linked: true, allowed: [HOST], drawn: [HOST] }

/** One main-store product and two Amazon Fresh ones in the basket; acting off for the store. */
async function home(state: BrowserState = HERE, db = testDb(plugin.migrations)) {
  said.length = 0
  const fake = fakeContext({ now: NOW, log, db, browser: { state } })
  await run(importOrders, { csv: CSV }, fake.ctx)
  await fake.ctx.db
    .update(lines)
    .set({ almBrand: FRESH })
    .where(inArray(lines.asin, ['B0EXFRESH1', 'B0EXFRESH2']))
  await run(
    basketAdd,
    {
      items: [
        { query: 'oat drink', quantity: 1 },
        { query: 'broccoli', quantity: 2 },
        { query: 'bananas', quantity: 1 },
      ],
    },
    fake.ctx,
  )
  return fake
}

describe('the confirm with acting off (#1135)', () => {
  it('links the add page for the main line only, the Fresh cart and its products, and says how to let Silas act', async () => {
    const fake = await home()
    const sent = await run(basketConfirm, {}, fake.ctx)
    expect(sent.cartUrl).toBe(`https://${HOST}/gp/aws/cart/add.html?ASIN.1=B0EXAMPLE1&Quantity.1=1`)
    expect(sent.localLinks).toEqual([
      {
        store: { brand: FRESH, name: 'Amazon Fresh' },
        cartUrl: `https://${HOST}/cart/localmarket?almBrandId=${FRESH}`,
        products: [
          {
            asin: 'B0EXFRESH1',
            name: 'Example Broccoli Crowns',
            quantity: 2,
            url: `https://${HOST}/dp/B0EXFRESH1?almBrandId=${FRESH}&fpw=alm`,
          },
          {
            asin: 'B0EXFRESH2',
            name: 'Example Bananas',
            quantity: 1,
            url: `https://${HOST}/dp/B0EXFRESH2?almBrandId=${FRESH}&fpw=alm`,
          },
        ],
      },
    ])
    expect(sent.acting).toBe(false)
    expect(sent.howToAct).toContain('“Let Silas click and type on this site” for amazon.com')
    expect(sent.howToAct).toContain('the Checkout line in the Amazon portal’s Connection tab')
    expect(sent.checkout).toBeUndefined()
    // Only links went (#1331): every line is linked, and the basket gives the same links.
    expect(sent.lines.map((l) => l.state)).toEqual(['linked', 'linked', 'linked'])
    const after = await run(basket, {}, fake.ctx)
    expect([after.cartUrl, after.localLinks]).toEqual([sent.cartUrl, sent.localLinks])
    // One log line says why no checkout started, with no product, page or link in any line.
    expect(said.filter((l) => l.includes('checkout not started'))).toEqual([
      JSON.stringify([{ why: 'acting-off' }, 'checkout not started']),
    ])
    expect(said.join('\n')).not.toMatch(/Example|Broccoli|https?:/)
    // No cart is known to hold them: the next confirm takes the same lines again.
    const again = await run(basketConfirm, {}, fake.ctx)
    expect(again.lines.map((l) => [l.asin, l.quantity])).toEqual(
      sent.lines.map((l) => [l.asin, l.quantity]),
    )
    expect(again.cartUrl).toBe(sent.cartUrl)
  })

  it('never says a link will add items: the contract, the Telegram answer and the basket', async () => {
    const fake = await home()
    const command = plugin.commands.find((c) => c.command === 'amazon')
    const reply = await command?.run('confirm', fake.ctx)
    const text = reply?.text ?? ''
    expect(text.split('\n')).toEqual([
      '**Amazon:** Confirmed 4 items.',
      `Amazon's add page shows them: press Add to cart there. https://${HOST}/gp/aws/cart/add.html?ASIN.1=B0EXAMPLE1&Quantity.1=1`,
      "Amazon Fresh: on each product's page, press Add to cart in its Amazon Fresh box.",
      `2x Example Broccoli Crowns: https://${HOST}/dp/B0EXFRESH1?almBrandId=${FRESH}&fpw=alm`,
      `1x Example Bananas: https://${HOST}/dp/B0EXFRESH2?almBrandId=${FRESH}&fpw=alm`,
      `Your Amazon Fresh cart: https://${HOST}/cart/localmarket?almBrandId=${FRESH}`,
      expect.stringContaining('Let Silas click and type on this site'),
    ])
    const after = (await command?.run('', fake.ctx))?.text ?? ''
    const words = [
      basketConfirm.description,
      JSON.stringify(z.toJSONSchema(basketConfirm.output)),
      JSON.stringify(z.toJSONSchema(Basket)),
      text,
      after,
    ]
    for (const w of words) expect(w).not.toMatch(/will add|adds (?:it|them|the)/i)
  })

  it("gives the owner's Run on a held confirm the same links and next step (#306)", async () => {
    const fake = await home()
    const sent = await run(basketConfirm, {}, fake.ctx)
    const told = plugin.actions.find((a) => a.contract === basketConfirm)?.told?.(sent) ?? ''
    expect(told.split('\n')).toEqual([
      `Amazon's add page shows them: press Add to cart there. ${sent.cartUrl ?? ''}`,
      "Amazon Fresh: on each product's page, press Add to cart in its Amazon Fresh box.",
      `2x Example Broccoli Crowns: https://${HOST}/dp/B0EXFRESH1?almBrandId=${FRESH}&fpw=alm`,
      `1x Example Bananas: https://${HOST}/dp/B0EXFRESH2?almBrandId=${FRESH}&fpw=alm`,
      `Your Amazon Fresh cart: https://${HOST}/cart/localmarket?almBrandId=${FRESH}`,
      sent.howToAct,
    ])
  })
})

describe('the confirm with the browser closed or paused', () => {
  it.each([
    ['away', { ...HERE, away: true }],
    ['paused', { ...HERE, paused: true }],
  ] as const)(
    'sends nothing while it is %s, so the next confirm sends the lines',
    async (why, state) => {
      const db = testDb(plugin.migrations)
      const shut = await home(state, db)
      await expect(run(basketConfirm, {}, shut.ctx)).rejects.toMatchObject({
        code: `browser_${why}`,
      })
      const waiting = await run(basket, {}, shut.ctx)
      expect(waiting.lines.map((l) => l.state)).not.toContain('sent')
      expect(said).toContain(JSON.stringify([{ why, lines: 3 }, 'cart not confirmed']))
      // The browser back: the same three lines go.
      const open = fakeContext({ now: NOW, log, db, browser: { state: HERE } })
      const sent = await run(basketConfirm, {}, open.ctx)
      expect(sent.lines.map((l) => l.state)).toEqual(['linked', 'linked', 'linked'])
    },
  )
})
