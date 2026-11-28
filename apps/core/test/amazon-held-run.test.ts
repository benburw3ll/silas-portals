// Rung 2 of O43's ladder (#1330): a cart ask through core to a filled Amazon cart, with the real
// Amazon portal on a test app and the stateful fake browser over the portal's fixture pages
// (acts.json's stores: a press of a product page's own add puts one in the fake's cart, whose page
// the fill's read-back reads). The confirm answers at once and the fill runs after it as core's
// handed-over work (#1332), ending with one Telegram report. The owner's Run on a held
// `amazon.basketConfirm`, on Telegram and on the hub, and a Telegram message through a scripted
// fake-AI turn. Invented products, ids and prices only; nothing is bought and no act reaches a
// checkout.
//
// The shared set-up: `shop()` makes the home, `press()` is the owner's Run, `pressOnTelegram()`
// and `confirmOnHub()` the same through those doors, `fillEnded()` waits for the fill and answers
// the fake carts, the basket and the Telegram messages since, and `say()` sends a Telegram message.
import type Anthropic from '@anthropic-ai/sdk'
import { eq, inArray } from 'drizzle-orm'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { amazonPlugin } from '../../../plugins/amazon/server/index.ts'
import { basket as basketRows, fills, lines } from '../../../plugins/amazon/server/schema.ts'
import { KEYS, setState } from '../../../plugins/amazon/server/state.ts'
import type { FakeReply, FakeResponder } from '../src/ai/fake-client.ts'
import {
  HELD_KIND,
  HUB_HELD_KIND,
  heldHandler,
  heldPayload,
  NOTHING_RAN_HEAD,
  RAN_HEAD,
} from '../src/confirm/held.ts'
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
const OAT = 'B0EXFRESH4'
/** From the main store: its page is product.html, whose main row fills the main cart. */
const STAND = 'B0EXSTAND1'
const FRESH_ONES = [BROCCOLI, PEAS, WATER, OAT]

/** The owner's past orders: four products from Amazon Fresh and one from the main store. */
const CSV = [
  'Website,Order ID,Order Date,Currency,Unit Price,ASIN,Quantity,Order Status,Product Name',
  `Amazon.com,111-0000001-0000001,2026-03-01T15:00:00Z,USD,3.29,${OAT},2,Closed,Example Oat Drink 1 L`,
  `Amazon.com,111-0000001-0000001,2026-03-01T15:00:00Z,USD,1.99,${BROCCOLI},2,Closed,Example Broccoli Crowns`,
  `Amazon.com,111-0000001-0000001,2026-03-01T15:00:00Z,USD,2.49,${PEAS},1,Closed,Example Frozen Peas`,
  `Amazon.com,111-0000001-0000001,2026-03-01T15:00:00Z,USD,5.49,${WATER},1,Closed,Example Sparkling Water`,
  `Amazon.com,111-0000001-0000001,2026-03-01T15:00:00Z,USD,18.99,${STAND},1,Closed,Example Aluminium Phone Stand`,
  '',
].join('\n')

const confirmCall = [
  {
    tool: toolName('amazon.basketConfirm'),
    action: 'amazon.basketConfirm',
    label: 'Confirm the cart',
    input: {},
  },
]

/**
 * How much faster the clock runs in the cases that need real time to pass: every time limit of
 * 30 s or more (the Telegram turn's 120 s, a hub press's 30 s, the fill's own) and the fake's
 * waits, so a 200 s act takes 2 s and still outlasts a turn of 1.2 s.
 */
const SPEED = 100
const TURN_MS = 120_000

/** From here, every time limit of 30 s or more runs SPEED times faster. */
function hurry() {
  const real = AbortSignal.timeout.bind(AbortSignal)
  return vi
    .spyOn(AbortSignal, 'timeout')
    .mockImplementation((ms: number) => real(ms >= 30_000 ? Math.ceil(ms / SPEED) : ms))
}

interface Line {
  asin: string
  quantity: number
  state: string
}

let running: TestApp[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const t of running) {
    await t.host.afterIdle(5_000)
    await t.telegram.stop()
  }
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

let update = 7000

/** The fill's reports among the chat's messages: each says nothing was ordered, or why not. */
const reportsIn = (sent: readonly string[]) => sent.filter((s) => s.includes('Amazon:'))

/** Each line's state, by product. */
const states = (lines: Record<string, Line>) =>
  Object.fromEntries(Object.entries(lines).map(([asin, l]) => [asin, l.state]))

/**
 * A home with the Amazon portal on (a portal of its own, so no fill is shared between homes), its
 * orders read (the Fresh products from Amazon Fresh), the owner's Telegram chat on for the
 * reports, and the fake browser linked and connected with acting on for the store, then
 * `switches`.
 */
async function shop(opts: { switches?: Partial<FakeSwitches>; respond?: FakeResponder } = {}) {
  const fake = new FakeBrowser({
    dir: DIR,
    log: silentLogger(),
    drawnSites: [STORE],
    actSites: [STORE],
  })
  const portal = amazonPlugin({
    fetchPicture: () => Promise.reject(new Error('no pictures here')),
    writeSkeleton: () => Promise.resolve(),
  })
  const t = await testApp({
    plugins: [portal],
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
  await t.db.plugins.update(lines).set({ almBrand: FRESH }).where(inArray(lines.asin, FRESH_ONES))
  await t.telegramStore.update({ mode: 'on', chatId: CHAT })
  fake.set(opts.switches ?? {})
  const run = heldHandler({ host: t.host, may: () => Promise.resolve('ask'), log: silentLogger() })
  let told = 0
  let started = false
  const polls = () => t.fakeTelegram.calls.filter((c) => c.method === 'getUpdates').length
  /** Starts the bot once, so the chat's messages and presses reach core. */
  const bot = async () => {
    if (started) return
    started = true
    await t.telegram.start()
    await vi.waitFor(() => {
      expect(t.telegram.caughtUp()).toBe(true)
    })
  }
  /** Sends one update to the bot, and waits until it is answered. */
  const send = async (u: Record<string, unknown>) => {
    await bot()
    const before = polls()
    t.fakeTelegram.push({ update_id: ++update, ...u })
    await vi.waitFor(
      () => {
        expect(polls()).toBeGreaterThan(before)
      },
      { timeout: 10_000 },
    )
    await t.telegram.idle()
  }
  return {
    t,
    fake,
    /** The basket's lines as the owner sets them. */
    basket: async (amounts: Record<string, number>) => {
      for (const [asin, quantity] of Object.entries(amounts)) {
        await call('amazon.basketSet', { asin, quantity })
      }
    },
    /** The owner's Run on a held `amazon.basketConfirm`: its answer. */
    press: (): Promise<string> =>
      run(heldPayload(confirmCall), 'run', { chat: CHAT, signal: new AbortController().signal }),
    /** The same Run pressed under its Telegram question, in the turn's lane: its answer. */
    pressOnTelegram: async (): Promise<string> => {
      const { id } = await t.confirms.question(HELD_KIND, heldPayload(confirmCall))
      await send({
        callback_query: {
          id: `cb${String(update)}`,
          data: `wc:${String(id)}:run`,
          message: { message_id: 90, chat: { id: CHAT, type: 'private' } },
        },
      })
      const edits = t.fakeTelegram.calls.flatMap((c) =>
        c.method === 'editMessage' ? [c.body.text] : [],
      )
      return edits.at(-1) ?? ''
    },
    /** The hub's Confirm on the same held call (/v1/confirms): its answer. */
    confirmOnHub: async (): Promise<string> => {
      const { id } = await t.confirms.question(HUB_HELD_KIND, heldPayload(confirmCall))
      const res = await t.call('POST', `/v1/confirms/${String(id)}/press`, {
        token: t.admin,
        body: { button: 'confirm' },
      })
      expect(res.status).toBe(200)
      return ((await res.json()) as { result: string }).result
    },
    /** The confirm called as Silas's tool, for its whole answer. */
    confirm: () =>
      t.host.call(
        'amazon.basketConfirm',
        {},
        { via: 'assistant', caller: { kind: 'assistant', id: 'test' } },
      ),
    /** The basket's lines now, by product. */
    lines: async () => {
      const view = (await call('amazon.basket', {})) as { lines: Line[] }
      return Object.fromEntries(view.lines.map((l) => [l.asin, l]))
    },
    /**
     * Waits until the fill has ended (core's handed-over work, #1332), then answers the fake
     * Fresh and main carts, the basket's lines and the Telegram messages sent since the last time
     * this was asked.
     */
    fillEnded: async () => {
      await t.host.afterIdle()
      const sent = t.fakeTelegram.delivered.slice(told).map((m) => m.text)
      told = t.fakeTelegram.delivered.length
      const view = (await call('amazon.basket', {})) as { lines: Line[]; checkout?: unknown }
      return {
        cart: Object.fromEntries(fake.cart(FRESH)),
        main: Object.fromEntries(fake.cart(null)),
        lines: Object.fromEntries(view.lines.map((l) => [l.asin, l])),
        checkout: view.checkout,
        sent,
        reports: reportsIn(sent),
      }
    },
    /** A context of the portal's in a chain the owner's message to Silas began. */
    owners: () =>
      t.host.context('amazon', new AbortController().signal, {
        action: 'amazon.basketConfirm',
        via: 'assistant',
      }),
    /** The owner's Telegram message, through the fake Telegram client and Silas's scripted turn. */
    say: (text: string) =>
      send({
        message: {
          message_id: update,
          chat: { id: CHAT, type: 'private' },
          text,
          date: Math.floor(Date.now() / 1000),
        },
      }),
  }
}

describe('a held confirm pressed Run fills the fake Fresh cart (#1330)', () => {
  it('puts two Fresh lines, one at 3, in the cart: 4 units, both sent', async () => {
    const s = await shop()
    await s.basket({ [BROCCOLI]: 3, [PEAS]: 1 })
    const answer = await s.press()
    expect(answer).toContain(RAN_HEAD)
    expect(answer).toContain('Filling your Amazon Fresh cart')
    const end = await s.fillEnded()
    expect(end.cart).toEqual({ [BROCCOLI]: 3, [PEAS]: 1 })
    expect(states(end.lines)).toEqual({ [BROCCOLI]: 'sent', [PEAS]: 'sent' })
    expect(end.reports).toHaveLength(1)
    expect(end.reports[0]).toContain('In your Amazon Fresh cart: 4 items, $9.66')
    expect(end.reports[0]).toContain('Nothing was ordered')
  })

  it('answers fewer when the cart reads back fewer, and leaves the rest waiting', async () => {
    const s = await shop({ switches: { stock: { [BROCCOLI]: 2 } } })
    await s.basket({ [BROCCOLI]: 3, [PEAS]: 1 })
    await s.press()
    const end = await s.fillEnded()
    expect(end.reports[0]).toContain('Example Broccoli Crowns (2 of 3 in the cart)')
    expect(end.cart).toEqual({ [BROCCOLI]: 2, [PEAS]: 1 })
    expect(states(end.lines)).toEqual({ [BROCCOLI]: 'added', [PEAS]: 'sent' })
    // Only the one the cart lacks waits for the next confirm, so nothing is doubled.
    expect(end.lines[BROCCOLI]?.quantity).toBe(1)
  })

  it('stops only the line whose page has no Fresh button, and the other goes in', async () => {
    const s = await shop()
    await s.basket({ [WATER]: 1, [BROCCOLI]: 1 })
    await s.press()
    const end = await s.fillEnded()
    // Its unit stopped at the wait (control-not-found): the portal names it not sold there.
    expect(end.reports[0]).toContain('Example Sparkling Water (not sold there now)')
    expect(end.cart).toEqual({ [BROCCOLI]: 1 })
    expect(states(end.lines)).toEqual({ [WATER]: 'added', [BROCCOLI]: 'sent' })
  })

  it.each(['sign-in.html', 'robot-check.html'])(
    'stops the act at %s with nothing pressed after it, and the lines wait',
    async (wall) => {
      const s = await shop({ switches: { wall } })
      await s.basket({ [BROCCOLI]: 2, [PEAS]: 1 })
      await s.press()
      const end = await s.fillEnded()
      // The act stopped at the first page: the sign-in is the owner's, and nothing more went.
      expect(end.reports).toHaveLength(1)
      expect(end.reports[0]).toContain('Amazon wants you to sign in')
      expect(end.cart).toEqual({})
      expect(states(end.lines)).toEqual({ [BROCCOLI]: 'added', [PEAS]: 'added' })
    },
  )

  it('refuses the confirm while the extension is paused, and sends nothing', async () => {
    const s = await shop({ switches: { paused: true } })
    await s.basket({ [BROCCOLI]: 1, [PEAS]: 1 })
    expect(await s.confirm()).toMatchObject({ ok: false, error: 'browser_paused' })
    expect(await s.press()).toMatch(new RegExp(`^${NOTHING_RAN_HEAD}`))
    const end = await s.fillEnded()
    expect(end.cart).toEqual({})
    expect(end.reports).toEqual([])
    expect(states(end.lines)).toEqual({ [BROCCOLI]: 'added', [PEAS]: 'added' })
  })

  it("still fills the cart with the act's tab hidden and its timers throttled to once a second (#1335)", async () => {
    const s = await shop({ switches: { hidden: true } })
    await s.basket({ [BROCCOLI]: 3, [PEAS]: 1 })
    await s.press()
    const end = await s.fillEnded()
    expect(end.cart).toEqual({ [BROCCOLI]: 3, [PEAS]: 1 })
    expect(states(end.lines)).toEqual({ [BROCCOLI]: 'sent', [PEAS]: 'sent' })
    expect(end.reports).toHaveLength(1)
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

describe('a line is sent only once a cart holds it (#1331)', () => {
  it('fills the same lines on the Run after a confirm that only gave links', async () => {
    const s = await shop({ switches: { linked: false } })
    await s.basket({ [BROCCOLI]: 2, [PEAS]: 1 })
    const links = await s.press()
    expect(links).toContain(`/cart/localmarket?almBrandId=${FRESH}`)
    expect(states(await s.lines())).toEqual({ [BROCCOLI]: 'linked', [PEAS]: 'linked' })
    expect(s.fake.cart(FRESH).size).toBe(0)
    // The browser linked, with acting on: the next Run fills the cart with the same lines.
    s.fake.set({ linked: true })
    expect(await s.press()).toContain('Filling your Amazon Fresh cart')
    const end = await s.fillEnded()
    expect(end.cart).toEqual({ [BROCCOLI]: 2, [PEAS]: 1 })
    expect(states(end.lines)).toEqual({ [BROCCOLI]: 'sent', [PEAS]: 'sent' })
    expect(end.reports).toHaveLength(1)
  })

  it('re-opens a sent line the cart no longer holds, and the next Run puts it in again', async () => {
    const s = await shop()
    await s.basket({ [BROCCOLI]: 1, [PEAS]: 1 })
    await s.press()
    await s.fillEnded()
    // The owner took the peas out on Amazon; the orders were read since, and hold none.
    s.fake.setCart(FRESH, PEAS, 0)
    await setState(s.owners(), KEYS.ordersAt, new Date(Date.now() + 1_000).toISOString())
    expect(await s.press()).toContain('Filling your Amazon Fresh cart')
    const end = await s.fillEnded()
    expect(end.cart).toEqual({ [BROCCOLI]: 1, [PEAS]: 1 })
    expect(states(end.lines)).toEqual({ [BROCCOLI]: 'sent', [PEAS]: 'sent' })
  })
})

describe('the fill runs after the turn and reports on Telegram (#1332)', () => {
  it.each(['Telegram', 'the hub'])(
    'fills the cart with a 200 s act past the 120 s turn, from a Run on %s, and reports once',
    async (door) => {
      const s = await shop({ switches: { actDelayMs: 200_000, scale: 1 / SPEED } })
      await s.basket({ [BROCCOLI]: 2, [PEAS]: 1 })
      hurry()
      const t0 = Date.now()
      const answer = door === 'Telegram' ? await s.pressOnTelegram() : await s.confirmOnHub()
      // The door answered while the fill still ran, and the fill went on past the turn's deadline.
      expect(answer).toContain('Filling your Amazon Fresh cart')
      expect(reportsIn(s.t.fakeTelegram.delivered.map((m) => m.text))).toEqual([])
      await vi.waitFor(
        () => {
          expect(reportsIn(s.t.fakeTelegram.delivered.map((m) => m.text))).toHaveLength(1)
        },
        { timeout: 10_000 },
      )
      expect(Date.now() - t0).toBeGreaterThan(TURN_MS / SPEED)
      vi.restoreAllMocks()
      const end = await s.fillEnded()
      expect(s.fake.clockMs).toBeGreaterThanOrEqual(200_000)
      expect(end.cart).toEqual({ [BROCCOLI]: 2, [PEAS]: 1 })
      expect(states(end.lines)).toEqual({ [BROCCOLI]: 'sent', [PEAS]: 'sent' })
      expect(end.reports).toHaveLength(1)
      expect(end.reports[0]).toContain('In your Amazon Fresh cart: 3 items')
    },
  )

  it('starts no second fill while one runs', async () => {
    const s = await shop({ switches: { actDelayMs: 100_000, scale: 1 / SPEED } })
    await s.basket({ [BROCCOLI]: 2, [PEAS]: 1 })
    expect(await s.press()).toContain('Filling your Amazon Fresh cart')
    expect(await s.confirm()).toMatchObject({ ok: false, error: 'fill_running' })
    const again = await s.press()
    expect(again).toMatch(new RegExp(`^${NOTHING_RAN_HEAD}`))
    expect(again).toContain('right now')
    const end = await s.fillEnded()
    expect(end.cart).toEqual({ [BROCCOLI]: 2, [PEAS]: 1 })
    expect(end.reports).toHaveLength(1)
    expect(await s.t.db.plugins.select().from(fills)).toHaveLength(1)
  })

  it('reports what went in when core stops under a fill', async () => {
    const s = await shop({ switches: { actDelayMs: 100_000, scale: 1 / SPEED } })
    await s.basket({ [BROCCOLI]: 1, [STAND]: 1 })
    await s.press()
    // The Fresh store goes first: once its line is in, core stops during the main store's act.
    await vi.waitFor(
      async () => {
        expect((await s.lines())[BROCCOLI]?.state).toBe('sent')
      },
      { timeout: 10_000 },
    )
    s.t.host.stop()
    expect(await s.t.host.afterIdle(5_000)).toBe(true)
    const reports = reportsIn(s.t.fakeTelegram.delivered.map((m) => m.text))
    expect(reports).toHaveLength(1)
    expect(reports[0]).toContain('In your Amazon Fresh cart: 1 item')
    expect(reports[0]).toContain('Example Aluminium Phone Stand')
    const rows = await s.t.db.plugins.select().from(basketRows)
    expect(Object.fromEntries(rows.map((r) => [r.asin, r.state]))).toEqual({
      [BROCCOLI]: 'sent',
      [STAND]: 'added',
    })
    // The main store's act was cut before it pressed anything: the stand waits.
    expect(reports[0]).toContain('Example Aluminium Phone Stand (not added)')
    expect(s.fake.cart(null).size).toBe(0)
  })

  it('reports a fill a stopped core left running at the next start, with what went in', async () => {
    const s = await shop()
    await s.basket({ [BROCCOLI]: 1, [PEAS]: 1 })
    // What a core killed mid-fill leaves: the Fresh cart read back with the broccoli, the fill
    // still recorded as running, and no report sent.
    s.fake.setCart(FRESH, BROCCOLI, 1)
    const at = new Date().toISOString()
    await s.t.db.plugins
      .update(basketRows)
      .set({ state: 'sent', sentAt: at })
      .where(eq(basketRows.asin, BROCCOLI))
    await s.t.db.plugins.insert(fills).values({
      state: 'running',
      via: 'telegram',
      lines: JSON.stringify([
        { asin: BROCCOLI, quantity: 1, brand: FRESH },
        { asin: PEAS, quantity: 1, brand: FRESH },
      ]),
      settled: JSON.stringify([BROCCOLI]),
      // Another core start's token: this start never made it, so it is stale at once.
      start: 'an-earlier-start',
      startedAt: at,
      day: at.slice(0, 10),
    })
    // The next ask finds it: marked stopped, reported, and the rest goes in.
    expect(await s.press()).toContain('Filling your Amazon Fresh cart')
    const end = await s.fillEnded()
    expect(end.reports).toHaveLength(2)
    expect(end.reports[0]).toContain('stopped when Silas restarted')
    expect(end.reports[0]).toContain('1x Example Broccoli Crowns')
    expect(end.cart).toEqual({ [BROCCOLI]: 1, [PEAS]: 1 })
    expect(states(end.lines)).toEqual({ [BROCCOLI]: 'sent', [PEAS]: 'sent' })
    const kept = await s.t.db.plugins.select().from(fills)
    expect(kept.map((f) => [f.state, f.ended])).toEqual([
      ['stopped', 'stopped'],
      ['done', null],
    ])
  })
})

describe("a Run's answer says what happened (#1333)", () => {
  it('answers what the cart holds and its link when every line is in it, and never "Ran"', async () => {
    const s = await shop()
    await s.basket({ [BROCCOLI]: 1, [PEAS]: 1 })
    await s.press()
    await s.fillEnded()
    const answer = await s.press()
    expect(answer).toMatch(new RegExp(`^${NOTHING_RAN_HEAD}`))
    expect(answer).not.toContain(RAN_HEAD)
    expect(answer).toContain('Amazon Fresh cart')
    expect(answer).toContain(`/cart/localmarket?almBrandId=${FRESH}`)
    const end = await s.fillEnded()
    expect(end.reports).toEqual([])
    expect(end.cart).toEqual({ [BROCCOLI]: 1, [PEAS]: 1 })
  })
})

describe('a cart ask starts the closed browser, and says the switch is off (#1334)', () => {
  it('starts the closed browser, waits for its hello, then fills the cart', async () => {
    const s = await shop({ switches: { away: true, helloAfterMs: 30_000 } })
    await s.basket({ [BROCCOLI]: 2, [PEAS]: 1 })
    expect(await s.press()).toContain('Filling your Amazon Fresh cart')
    const end = await s.fillEnded()
    expect(s.fake.launches).toBe(1)
    expect(end.cart).toEqual({ [BROCCOLI]: 2, [PEAS]: 1 })
    expect(states(end.lines)).toEqual({ [BROCCOLI]: 'sent', [PEAS]: 'sent' })
    expect(end.reports).toHaveLength(1)
  })

  it('reports browser_away when no hello comes within the wait, and the lines wait', async () => {
    const s = await shop({ switches: { away: true, helloAfterMs: null } })
    await s.basket({ [BROCCOLI]: 2, [PEAS]: 1 })
    expect(await s.press()).toContain('Filling your Amazon Fresh cart')
    const end = await s.fillEnded()
    expect(s.fake.launches).toBe(1)
    expect(end.reports).toHaveLength(1)
    expect(end.reports[0]).toContain('couldn’t start your browser')
    expect(end.cart).toEqual({})
    expect(states(end.lines)).toEqual({ [BROCCOLI]: 'added', [PEAS]: 'added' })
    const [fill] = await s.t.db.plugins.select().from(fills)
    expect(fill?.ended).toBe('browser_away')
  })

  it('refuses acting_off, opens the switch’s page, and sends or marks nothing', async () => {
    const s = await shop({ switches: { actingOff: [STORE] } })
    await s.basket({ [BROCCOLI]: 2, [PEAS]: 1 })
    expect(await s.confirm()).toMatchObject({ ok: false, error: 'acting_off' })
    const answer = await s.press()
    expect(answer).toMatch(new RegExp(`^${NOTHING_RAN_HEAD}`))
    expect(answer).toContain('your own press, at the PC')
    expect(s.fake.switchOpens).toEqual([STORE, STORE])
    const end = await s.fillEnded()
    expect(end.cart).toEqual({})
    expect(end.reports).toEqual([])
    expect(states(end.lines)).toEqual({ [BROCCOLI]: 'added', [PEAS]: 'added' })
  })

  it('opens the switch’s page once the closed browser said hello with acting off', async () => {
    const s = await shop({ switches: { away: true, helloAfterMs: 30_000, actingOff: [STORE] } })
    await s.basket({ [BROCCOLI]: 1 })
    expect(await s.press()).toContain('Filling your Amazon Fresh cart')
    const end = await s.fillEnded()
    expect(s.fake.switchOpens).toEqual([STORE])
    expect(end.reports).toHaveLength(1)
    expect(end.reports[0]).toContain('your own press, at the PC')
    expect(end.cart).toEqual({})
    expect(states(end.lines)).toEqual({ [BROCCOLI]: 'added' })
  })
})

describe("the owner's own cart ask confirms with no Run press (#1338)", () => {
  // Silas sends the confirm with no input, or with its two fields at their defaults (#1340).
  it.each([
    ['no input', {}],
    ['its defaults spelled out', { via: 'silas', checkout: false }],
  ])(
    'fills the Fresh cart from "Example Oat Drink x3" on Telegram, confirm with %s, and one report follows',
    async (_, input) => {
      const s = await shop({
        respond: script(
          {
            content: [
              use('amazon.basketAdd', { items: [{ query: 'Example Oat Drink', quantity: 3 }] }),
            ],
          },
          { content: [use('amazon.basketConfirm', input)] },
          { text: 'Filling your Amazon Fresh cart now.' },
        ),
      })
      await s.say('Example Oat Drink x3')
      const end = await s.fillEnded()
      expect(end.cart).toEqual({ [OAT]: 3 })
      expect(states(end.lines)).toEqual({ [OAT]: 'sent' })
      expect(end.reports).toHaveLength(1)
      expect(end.reports[0]).toContain('In your Amazon Fresh cart: 3 items')
      // No question with Run and Cancel was sent: nothing waited for a press.
      expect(JSON.stringify(s.t.fakeTelegram.sent)).not.toContain('wc:')
    },
  )
})

describe('a main-store line goes in by its product page (#1332)', () => {
  it('stops at the main cart: no checkout, no held tab', async () => {
    const s = await shop()
    await s.basket({ [STAND]: 1, [BROCCOLI]: 1 })
    expect(await s.press()).toContain('Filling your Amazon Fresh and Amazon carts')
    const end = await s.fillEnded()
    expect(end.main).toEqual({ [STAND]: 1 })
    expect(end.cart).toEqual({ [BROCCOLI]: 1 })
    expect(states(end.lines)).toEqual({ [STAND]: 'sent', [BROCCOLI]: 'sent' })
    expect(end.checkout).toBeUndefined()
    expect(end.reports).toHaveLength(1)
    expect(end.reports[0]).toContain('In your Amazon cart: 1 item, $19.99')
  })
})
