// The confirm with "Let Silas click and type on this site" off (#1135): the add page's link holds
// the main store's lines only, a local-market store's lines get that store's own cart and product
// pages, the answer says how to let Silas fill the cart, and no word says a link adds anything.
// Invented products, ids and prices only.
import { ActionError, type ActionContract, type PluginContext } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { inArray } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { Basket, basket, basketAdd, basketConfirm, importOrders } from '../contract.ts'
import { amazonPlugin } from '../server/index.ts'
import { fillUnderWay } from './fill-held.ts'
import { basket as basketRows, lines } from '../server/schema.ts'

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
/** No browser linked: the confirm hands over links (#1135, #1331). */
const NONE: BrowserState = {}
type Browser = NonNullable<FakeContextOptions['browser']>

/** One main-store product and two Amazon Fresh ones in the basket; no browser linked. */
async function home(
  state: BrowserState = NONE,
  db = testDb(plugin.migrations),
  browser: Omit<Browser, 'state'> = {},
) {
  said.length = 0
  const fake = fakeContext({ now: NOW, log, db, browser: { ...browser, state } })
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

describe('the confirm with no browser linked (#1135, #1331)', () => {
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
      JSON.stringify([{ why: 'not-linked' }, 'checkout not started']),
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

describe('the confirm with acting off, the browser paused or closed (#1334)', () => {
  it.each([[{}], [{ via: 'widget' as const }]])(
    'with acting off opens the switch’s page, sends nothing and says the switch is the owner’s press (%o)',
    async (input) => {
      const fake = await home(HERE)
      const refused = run(basketConfirm, input, fake.ctx)
      await expect(refused).rejects.toMatchObject({
        code: 'acting_off',
        status: 409,
        message:
          '“Let Silas click and type on this site” is off for amazon.com in the Silas extension, so nothing went to Amazon and the lines wait for your next ask. Turning it on is your own press, at the PC: its page is open there now.',
        next: 'At the PC, turn it on on the Silas extension’s page for your store, then ask again.',
      })
      // The extension's page at the switch waits for the owner; nothing was marked or acted.
      expect(fake.switchOpens).toEqual([HOST])
      expect([fake.acts.length, fake.handed.length]).toEqual([0, 0])
      expect((await run(basket, {}, fake.ctx)).lines.map((l) => l.state)).toEqual([
        'added',
        'added',
        'added',
      ])
      expect(said).toContain(
        JSON.stringify([{ why: 'acting-off', lines: 3 }, 'cart not confirmed']),
      )
    },
  )

  it('sends nothing while the extension is paused, so the next confirm sends the lines', async () => {
    const db = testDb(plugin.migrations)
    const shut = await home({ ...HERE, paused: true }, db)
    await expect(run(basketConfirm, {}, shut.ctx)).rejects.toMatchObject({
      code: 'browser_paused',
      next: 'Press Resume reading on the Silas extension’s page, then confirm again.',
    })
    expect((await run(basket, {}, shut.ctx)).lines.map((l) => l.state)).toEqual([
      'added',
      'added',
      'added',
    ])
    expect(said).toContain(JSON.stringify([{ why: 'paused', lines: 3 }, 'cart not confirmed']))
    // No browser at all now: the same three lines go, as links.
    const open = fakeContext({ now: NOW, log, db })
    const sent = await run(basketConfirm, {}, open.ctx)
    expect(sent.lines.map((l) => l.state)).toEqual(['linked', 'linked', 'linked'])
  })

  it('with the browser closed starts the fill, which starts the browser first; with no hello it reports browser_away and the lines wait', async () => {
    const fake = await home({ ...HERE, away: true, acting: [HOST] }, undefined, {
      wake: () => null,
    })
    const answer = await run(basketConfirm, {}, fake.ctx)
    expect(answer.note).toMatch(/^Filling your Amazon Fresh and Amazon carts…/)
    await fake.runAfter()
    expect([fake.wakes.count, fake.acts.length]).toEqual([1, 0])
    expect(fake.raised.map((r) => [r.alert, r.message.text])).toEqual([
      [
        'amazon.cartFilled',
        '**Amazon:** Silas couldn’t start your browser on the PC, so nothing went in and the basket still waits. Open the browser on your PC, then ask again.',
      ],
    ])
    expect((await run(basket, {}, fake.ctx)).lines.map((l) => l.state)).toEqual([
      'added',
      'added',
      'added',
    ])
    // "Take it to checkout" runs in the call: with the browser closed it is refused at once.
    await expect(run(basketConfirm, { checkout: true }, fake.ctx)).rejects.toMatchObject({
      code: 'browser_away',
      next: 'Open the browser on your PC, then confirm again.',
    })
  })

  it('reports acting_off when the started browser says the switch is off, with its page opened', async () => {
    const fake = await home({ ...HERE, away: true }, undefined, { wake: () => ({ acting: [] }) })
    await run(basketConfirm, {}, fake.ctx)
    await fake.runAfter()
    expect(fake.switchOpens).toEqual([HOST])
    expect(fake.raised[0]?.message.text).toBe(
      '**Amazon:** “Let Silas click and type on this site” is off for amazon.com in the Silas extension: turning it on is your own press, at the PC. The lines wait for your next ask.',
    )
  })
})

describe("the confirm's refusals and its Run text (#1333)", () => {
  it('gives every refusal its one next step, never inside its message, and /amazon confirm says both', async () => {
    const refusals: { code: string; message: string; next: string | null }[] = []
    const refusedBy = async (
      ctx: PluginContext,
      input: z.input<typeof basketConfirm.input> = {},
    ) => {
      try {
        await run(basketConfirm, input, ctx)
      } catch (err) {
        if (!(err instanceof ActionError)) throw err
        refusals.push({ code: err.code, message: err.message, next: err.next })
        return
      }
      throw new Error('the confirm was not refused')
    }
    const empty = fakeContext({ now: NOW, log, db: testDb(plugin.migrations) })
    await refusedBy(empty.ctx)
    await refusedBy((await home({ ...HERE, paused: true })).ctx)
    await refusedBy((await home(HERE)).ctx)
    await refusedBy((await home({ ...HERE, away: true })).ctx, { checkout: true })
    // A confirm while a fill is under way.
    const running = await home({ ...HERE, acting: [HOST] })
    await fillUnderWay(run, running.ctx)
    await refusedBy(running.ctx)
    const held = await home()
    await held.ctx.db.update(basketRows).set({ state: 'sent', sentAt: NOW.toISOString() })
    await refusedBy(held.ctx)
    expect(refusals.map((r) => r.code)).toEqual([
      'nothing_to_confirm',
      'browser_paused',
      'acting_off',
      'browser_away',
      'fill_running',
      'all_in_cart',
    ])
    for (const r of refusals) {
      expect(r.next, r.code).toMatch(/^[A-Z].+\.$/)
      expect(r.message, r.code).not.toContain(r.next ?? '')
    }
    // With no Silas in between, /amazon confirm puts the step after the words.
    const command = plugin.commands.find((c) => c.command === 'amazon')
    expect((await command?.run('confirm', empty.ctx))?.text).toBe(
      [
        '**Amazon:** The basket is empty: nothing waits for a confirm.',
        'Add things to the basket first, then confirm.',
      ].join('\n'),
    )
  })

  it("shows the owner's Run on a held confirm that the fill is under way (#306, #1332)", async () => {
    const fake = await home({ ...HERE, acting: [HOST] })
    const sent = await run(basketConfirm, {}, fake.ctx)
    const told = plugin.actions.find((a) => a.contract === basketConfirm)?.told?.(sent) ?? ''
    expect(told).toBe(
      'Filling your Amazon Fresh and Amazon carts… A message says what went in once it’s done; nothing is ordered.',
    )
  })
})
