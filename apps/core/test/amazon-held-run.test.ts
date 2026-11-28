// Rung 2 of O43's ladder (#1330): a cart ask through core to a filled Amazon Fresh cart, with the
// real Amazon portal on a test app and the stateful fake browser over the portal's fixture pages
// (acts.json's local-market store: a press of a Fresh product page's own add puts one in the
// fake's cart, whose page the confirm's read-back reads). The owner's Run on a held
// `amazon.basketConfirm`, and a Telegram message through a scripted fake-AI turn. Invented
// products, ids and prices only; nothing is bought and no act reaches a checkout.
//
// The shared set-up is for the issues after this one too (#1331, #1332, #1334, #1338): `shop()`
// makes the home, `press()` is the owner's Run, `fillEnded()` waits for the fill wherever it runs
// (inside the call today, as core's handed-over work once #1332 moves it) and answers the fake
// cart, the basket and the Telegram messages since, and `say()` sends a Telegram message.
import type Anthropic from '@anthropic-ai/sdk'
import { inArray } from 'drizzle-orm'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import amazon from '../../../plugins/amazon/server/index.ts'
import { lines } from '../../../plugins/amazon/server/schema.ts'
import type { FakeReply, FakeResponder } from '../src/ai/fake-client.ts'
import { heldHandler, heldPayload } from '../src/confirm/held.ts'
import { FakeBrowser, type FakeSwitches } from '../src/plugins/browser-fake.ts'
import { toolName } from '../src/plugins/tools.ts'
import { silentLogger, testApp, type TestApp } from './helpers.ts'

const DIR = fileURLToPath(new URL('../../../plugins/amazon/fixtures/pages/', import.meta.url))
const STORE = 'www.amazon.com'
/** Amazon Fresh's brand id, as the store's own add form and cart name it. */
const FRESH = 'QW1hem9uIEZyZXNo'
const CHAT = 4343
const BROCCOLI = 'B0EXFRESH1'
const PEAS = 'B0EXFRESH2'
/** Its page has no Fresh row (product-local-none.html). */
const WATER = 'B0EXFRESH0'
const OAT = 'B0EXAMPLE1'

/** The owner's past orders: one main-store product and three from Amazon Fresh. */
const CSV = [
  'Website,Order ID,Order Date,Currency,Unit Price,ASIN,Quantity,Order Status,Product Name',
  `Amazon.com,111-0000001-0000001,2026-03-01T15:00:00Z,USD,4.99,${OAT},2,Closed,Example Oat Drink 1 L`,
  `Amazon.com,111-0000001-0000001,2026-03-01T15:00:00Z,USD,1.99,${BROCCOLI},2,Closed,Example Broccoli Crowns`,
  `Amazon.com,111-0000001-0000001,2026-03-01T15:00:00Z,USD,2.49,${PEAS},1,Closed,Example Frozen Peas`,
  `Amazon.com,111-0000001-0000001,2026-03-01T15:00:00Z,USD,5.49,${WATER},1,Closed,Example Sparkling Water`,
  '',
].join('\n')

interface Line {
  asin: string
  quantity: number
  state: string
}
interface Confirmed {
  lines: Line[]
  inCart?: { lines: { asin: string; quantity: number }[]; subtotal: unknown }[]
  missing?: { asin: string; why: string }[]
  note?: string
}

let running: TestApp[] = []
afterEach(async () => {
  for (const t of running) await t.telegram.stop()
  running = []
})

let ids = 0
const use = (action: string, input: unknown): Anthropic.ToolUseBlock => ({
  type: 'tool_use',
  id: `toolu_${String(++ids)}`,
  name: toolName(action),
  input,
  caller: { type: 'direct' },
})
/** Silas's replies in turn; a router's request (JSON out) gets none it can read. */
const script =
  (...replies: FakeReply[]): FakeResponder =>
  (req) => {
    if (req.output_config?.format !== undefined) return { text: 'not json' }
    return replies.shift() ?? { text: 'Done.' }
  }

/**
 * A home with the Amazon portal on, its orders read (the Fresh products from Amazon Fresh), and
 * the fake browser linked and connected with acting on for the store, then `switches`.
 */
async function shop(opts: { switches?: Partial<FakeSwitches>; respond?: FakeResponder } = {}) {
  const fake = new FakeBrowser({
    dir: DIR,
    log: silentLogger(),
    drawnSites: [STORE],
    actSites: [STORE],
  })
  const t = await testApp({
    plugins: [amazon],
    browserSource: fake,
    ...(opts.respond === undefined ? {} : { respond: opts.respond }),
  })
  running.push(t)
  const call = async (name: string, input: unknown): Promise<unknown> => {
    const out = await t.host.call(name, input)
    if (!out.ok) throw new Error(`${name} answered ${out.error}`)
    return out.output
  }
  await call('amazon.import', { csv: CSV })
  await t.db.plugins
    .update(lines)
    .set({ almBrand: FRESH })
    .where(inArray(lines.asin, [BROCCOLI, PEAS, WATER]))
  fake.set(opts.switches ?? {})
  const run = heldHandler({ host: t.host, may: () => Promise.resolve('ask'), log: silentLogger() })
  let told = 0
  let started = false
  return {
    t,
    fake,
    /** The basket's lines as the owner sets them. */
    basket: async (amounts: Record<string, number>) => {
      for (const [asin, quantity] of Object.entries(amounts)) {
        await call('amazon.basketSet', { asin, quantity })
      }
    },
    /** The owner's Run on a held `amazon.basketConfirm`: Telegram's answer. */
    press: (): Promise<string> =>
      run(
        heldPayload([
          {
            tool: toolName('amazon.basketConfirm'),
            action: 'amazon.basketConfirm',
            label: 'Confirm the cart',
            input: {},
          },
        ]),
        'run',
        { chat: CHAT, signal: new AbortController().signal },
      ),
    /** The confirm called as Silas's tool, for its whole answer. */
    confirm: () =>
      t.host.call(
        'amazon.basketConfirm',
        {},
        { via: 'assistant', caller: { kind: 'assistant', id: 'test' } },
      ),
    /**
     * Waits until the fill has ended, wherever it runs, then answers the fake Fresh cart, the
     * basket's lines and the Telegram messages sent since the last time this was asked.
     */
    fillEnded: async () => {
      await t.host.afterIdle()
      const sent = t.fakeTelegram.delivered.slice(told).map((m) => m.text)
      told = t.fakeTelegram.delivered.length
      const basket = (await call('amazon.basket', {})) as { lines: Line[] }
      return {
        cart: Object.fromEntries(fake.cart(FRESH)),
        lines: Object.fromEntries(basket.lines.map((l) => [l.asin, l])),
        sent,
      }
    },
    /** A context of the portal's in a chain the owner's message to Silas began. */
    owners: () =>
      t.host.context('amazon', new AbortController().signal, {
        action: 'amazon.basketConfirm',
        via: 'assistant',
      }),
    /**
     * The owner's Telegram message, through the fake Telegram client and Silas's scripted turn:
     * answers once the turn is answered. Starts the bot on its first use.
     */
    say: async (text: string) => {
      if (!started) {
        started = true
        await t.telegramStore.update({ mode: 'on', chatId: CHAT })
        await t.telegram.start()
        await vi.waitFor(() => {
          expect(t.telegram.caughtUp()).toBe(true)
        })
      }
      const polls = () => t.fakeTelegram.calls.filter((c) => c.method === 'getUpdates').length
      const before = polls()
      t.fakeTelegram.push({
        update_id: ++update,
        message: {
          message_id: update,
          chat: { id: CHAT, type: 'private' },
          text,
          date: Math.floor(Date.now() / 1000),
        },
      })
      await vi.waitFor(
        () => {
          expect(polls()).toBeGreaterThan(before)
        },
        { timeout: 10_000 },
      )
      await t.telegram.idle()
    },
  }
}

let update = 7000

/** Each line's state, by product. */
const states = (lines: Record<string, Line>) =>
  Object.fromEntries(Object.entries(lines).map(([asin, l]) => [asin, l.state]))

describe('a held confirm pressed Run fills the fake Fresh cart (#1330)', () => {
  it('puts two Fresh lines, one at 3, in the cart: 4 units, both sent', async () => {
    const s = await shop()
    await s.basket({ [BROCCOLI]: 3, [PEAS]: 1 })
    const answer = await s.press()
    expect(answer).toContain('✅ Confirm the cart')
    expect(answer).toContain('Nothing was ordered')
    const end = await s.fillEnded()
    expect(end.cart).toEqual({ [BROCCOLI]: 3, [PEAS]: 1 })
    expect(states(end.lines)).toEqual({ [BROCCOLI]: 'sent', [PEAS]: 'sent' })
  })

  it('answers fewer when the cart reads back fewer, and leaves the rest waiting', async () => {
    const s = await shop({ switches: { stock: { [BROCCOLI]: 2 } } })
    await s.basket({ [BROCCOLI]: 3, [PEAS]: 1 })
    expect(await s.press()).toContain('2 of 3 in the cart')
    const end = await s.fillEnded()
    expect(end.cart).toEqual({ [BROCCOLI]: 2, [PEAS]: 1 })
    expect(states(end.lines)).toEqual({ [BROCCOLI]: 'added', [PEAS]: 'sent' })
    // Only the one the cart lacks waits for the next confirm, so nothing is doubled.
    expect(end.lines[BROCCOLI]?.quantity).toBe(1)
  })

  it('stops only the line whose page has no Fresh button, and the other goes in', async () => {
    const s = await shop()
    await s.basket({ [WATER]: 1, [BROCCOLI]: 1 })
    const out = await s.confirm()
    if (!out.ok) throw new Error(out.error)
    // Its unit stopped at the wait (control-not-found): the portal names it not on the store.
    expect((out.output as Confirmed).missing).toEqual([
      expect.objectContaining({ asin: WATER, why: 'not-on-store' }),
    ])
    const end = await s.fillEnded()
    expect(end.cart).toEqual({ [BROCCOLI]: 1 })
    expect(states(end.lines)).toEqual({ [WATER]: 'added', [BROCCOLI]: 'sent' })
  })

  it.each(['sign-in.html', 'robot-check.html'])(
    'stops the act at %s with nothing pressed after it, and the lines wait',
    async (wall) => {
      const s = await shop({ switches: { wall } })
      await s.basket({ [BROCCOLI]: 2, [PEAS]: 1 })
      const out = await s.confirm()
      if (!out.ok) throw new Error(out.error)
      // The act stopped at the first page: the sign-in is the owner's, and nothing more went.
      expect((out.output as Confirmed).note).toMatch(/Sign in to Amazon/)
      const end = await s.fillEnded()
      expect(end.cart).toEqual({})
      expect(states(end.lines)).toEqual({ [BROCCOLI]: 'added', [PEAS]: 'added' })
    },
  )

  it('refuses the confirm while the extension is paused, and sends nothing', async () => {
    const s = await shop({ switches: { paused: true } })
    await s.basket({ [BROCCOLI]: 1, [PEAS]: 1 })
    expect(await s.confirm()).toMatchObject({ ok: false, error: 'browser_paused' })
    const end = await s.fillEnded()
    expect(end.cart).toEqual({})
    expect(states(end.lines)).toEqual({ [BROCCOLI]: 'added', [PEAS]: 'added' })
  })

  it("still fills the cart with the act's tab hidden and its timers throttled to once a second", async () => {
    const s = await shop({ switches: { hidden: true } })
    await s.basket({ [BROCCOLI]: 3, [PEAS]: 1 })
    await s.press()
    const end = await s.fillEnded()
    expect(end.cart).toEqual({ [BROCCOLI]: 3, [PEAS]: 1 })
    expect(states(end.lines)).toEqual({ [BROCCOLI]: 'sent', [PEAS]: 'sent' })
    // Each of the act's 12 steps waited a whole throttled second at least, inside its 90 s.
    expect(s.fake.clockMs).toBeGreaterThanOrEqual(12_000)
    expect(s.fake.clockMs).toBeLessThan(90_000)
  })
})

describe('the shared set-up (#1330)', () => {
  it("ends the fake's away at a fake launch, one launch for two wakes, and none past the wait", async () => {
    const s = await shop({ switches: { away: true, helloAfterMs: 30_000 } })
    const ctx = s.owners()
    expect(await ctx.browser.state()).toMatchObject({ linked: true, away: true })
    const [one, two] = await Promise.all([ctx.browser.wake(), ctx.browser.wake()])
    expect([one, two, s.fake.launches]).toEqual([true, true, 1])
    expect(await ctx.browser.state()).toMatchObject({ away: false, acting: [STORE] })
    // The browser is up: a Run fills the cart.
    await s.basket({ [PEAS]: 1 })
    await s.press()
    expect((await s.fillEnded()).cart).toEqual({ [PEAS]: 1 })

    const silent = await shop({ switches: { away: true, helloAfterMs: null } })
    expect(await silent.owners().browser.wake()).toBe(false)
    expect(silent.fake.clockMs).toBeGreaterThanOrEqual(90_000)
  })

  it('sends a Telegram message through a scripted fake-AI turn', async () => {
    const s = await shop({
      respond: script(
        {
          content: [
            use('amazon.basketAdd', { items: [{ query: 'Example Oat Drink', quantity: 3 }] }),
          ],
        },
        { text: 'Three are in the basket.' },
      ),
    })
    await s.say('Example Oat Drink x3')
    const end = await s.fillEnded()
    expect(end.sent).toEqual(['Three are in the basket.'])
    expect(end.lines[OAT]).toMatchObject({ quantity: 3, state: 'added' })
  })
})
