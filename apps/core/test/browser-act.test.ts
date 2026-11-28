// ctx.browser.act, place and release through the extension (ADR-0054, #1047), with a fake
// extension on the socket: an act leaves only for a portal that declares the host for acting, in a
// chain the owner started, to an extension that can act and says acting is on there; a place
// leaves only for the owner's press, under a ticket that portal's own act was given. The audit
// holds the portal, the host, the result and the step count, never a selector or a typed value.
// Synthetic hosts and invented products only.
import { BrowserError, type ActResult, type ActStep } from '@silas/sdk'
import { fileURLToPath } from 'node:url'
import { pino } from 'pino'
import { describe, expect, it } from 'vitest'
import {
  ACT_PROTOCOL,
  BrowserService,
  OPEN_PROTOCOL,
  UNATTENDED_PROTOCOL,
  type ActGrant,
  type BrowserFetchRow,
  type ToExtension,
} from '../src/plugins/browser.ts'
import { actGrantOf } from '../src/plugins/host.ts'
import { freshCause, deeper } from '../src/events/cause.ts'
import { piecesOf } from '../src/tools/browser-host.ts'
import { FakeBrowser } from '../src/plugins/browser-fake.ts'
import { cartSteps, NEVER, SELECTORS } from '../../../plugins/amazon/server/checkout.ts'

const HOST = 'shop.example.com'
const REVIEW = '<html><body><span class="total">$12.34</span>Zorbulon lamp</body></html>'
const SECRET_TEXT = 'zorbulon-typed-words'
const STEPS: ActStep[] = [
  { kind: 'open', url: `https://${HOST}/add?item=1` },
  { kind: 'click', selector: 'input[name=add]' },
  { kind: 'type', selector: '#note', text: SECRET_TEXT },
  { kind: 'read' },
]
const OWNERS: ActGrant = { hosts: [HOST], owners: true, pressed: false }
const PRESSED: ActGrant = { hosts: [HOST], owners: true, pressed: true }

function setUp(
  opts: {
    protocol?: number
    acting?: string[]
    paused?: boolean
    /** The extension's act stops with this code after one step (ADR-0079's `not-confirmed`). */
    stop?: string
  } = {},
) {
  const lines: string[] = []
  const rows: BrowserFetchRow[] = []
  const service = new BrowserService({
    log: pino({ level: 'info' }, { write: (s: string) => lines.push(s) }),
    linked: () => true,
    record: (row) => {
      rows.push(row)
      return Promise.resolve()
    },
    sleep: () => Promise.resolve(),
  })
  const sent: ToExtension[] = []
  const handle = { current: null as ReturnType<BrowserService['attach']> | null }
  const say = (m: object) => {
    queueMicrotask(() => handle.current?.receive(JSON.stringify(m)))
  }
  handle.current = service.attach({
    send: (m: ToExtension) => {
      sent.push(m)
      if (m.type === 'act' && opts.stop !== undefined) {
        say({
          type: 'acted',
          id: m.id,
          ran: 1,
          end: 'closed',
          ticket: null,
          code: opts.stop,
          page: false,
        })
      } else if (m.type === 'act') {
        const held = m.end === 'hold'
        say({
          type: 'acted',
          id: m.id,
          ran: m.steps.length,
          end: held ? 'held' : 'closed',
          ticket: held ? 'ticket-1' : null,
          code: null,
          page: true,
        })
        for (const p of piecesOf({
          type: 'page',
          id: m.id,
          status: 200,
          url: `https://${HOST}/checkout`,
          html: REVIEW,
        })) {
          say(p)
        }
      } else if (m.type === 'place') {
        say({
          type: 'acted',
          id: m.id,
          ran: 1,
          end: 'handed-over',
          ticket: null,
          code: null,
          page: false,
        })
      } else if (m.type === 'release') {
        say({
          type: 'acted',
          id: m.id,
          ran: 0,
          end: 'closed',
          ticket: null,
          code: null,
          page: false,
        })
      }
    },
    close: () => undefined,
  })
  handle.current.receive(
    JSON.stringify({
      type: 'hello',
      version: '0.4.0',
      protocol: opts.protocol ?? ACT_PROTOCOL,
      allowed: [HOST],
      drawn: [HOST],
      acting: opts.acting ?? [HOST],
      paused: opts.paused ?? false,
    }),
  )
  const browserOf = (grant: ActGrant, id = 'example') =>
    service.forPlugin(id, [HOST], new AbortController().signal, 'cause-1', [HOST], grant)
  return { service, sent, rows, lines, browserOf }
}

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p
    return 'ok'
  } catch (err) {
    return err instanceof BrowserError ? err.code : String(err)
  }
}

describe('an act through the extension (ADR-0054)', () => {
  it('leaves for a declared host in the owner’s chain, and answers how far it got with its page', async () => {
    const t = setUp()
    const out: ActResult = await t.browserOf(OWNERS).act(STEPS, { end: 'hold', never: ['#buy'] })
    expect(out).toEqual({
      ran: 4,
      end: 'held',
      ticket: 'ticket-1',
      stop: null,
      page: { status: 200, url: `https://${HOST}/checkout`, html: REVIEW },
    })
    expect(t.sent.filter((m) => m.type === 'act')).toEqual([
      {
        type: 'act',
        id: expect.any(String) as string,
        steps: STEPS,
        never: ['#buy'],
        end: 'hold',
        onStop: 'close',
      },
    ])
    expect(await t.browserOf(OWNERS).state()).toMatchObject({ acting: [HOST], actOld: false })
  })

  it('refuses an undeclared host, a switch that is off, a chain not the owner’s, an old or paused extension', async () => {
    const cases: [ReturnType<typeof setUp>, ActGrant, string][] = [
      [setUp(), { ...OWNERS, hosts: [] }, 'act-not-declared'],
      [setUp({ acting: [] }), OWNERS, 'act-not-granted'],
      [setUp(), { ...OWNERS, owners: false }, 'not-owners'],
      [setUp({ protocol: OPEN_PROTOCOL }), OWNERS, 'extension-too-old'],
      [setUp({ paused: true }), OWNERS, 'paused'],
    ]
    for (const [t, grant, code] of cases) {
      expect(await codeOf(t.browserOf(grant).act(STEPS)), code).toBe(code)
      expect(t.sent.some((m) => m.type === 'act')).toBe(false)
    }
    // An old extension's hello that claims acting sites is taken as acting nowhere.
    expect(await setUp({ protocol: OPEN_PROTOCOL }).browserOf(OWNERS).state()).toMatchObject({
      acting: [],
      actOld: true,
    })
    // Steps the extension wouldn't take never leave either.
    const t = setUp()
    const bad: ActStep[][] = [
      [],
      [{ kind: 'read' }],
      [{ kind: 'open', url: 'http://shop.example.com/' }],
    ]
    for (const steps of bad) expect(await codeOf(t.browserOf(OWNERS).act(steps))).toBe('bad-step')
    expect(t.sent.some((m) => m.type === 'act')).toBe(false)
  })

  it('audits the portal, host, result and step count, and never a typed value or a selector', async () => {
    const t = setUp()
    await t.browserOf(OWNERS).act(STEPS, { end: 'hold' })
    await codeOf(t.browserOf({ ...OWNERS, owners: false }).act(STEPS))
    expect(t.rows).toEqual([
      expect.objectContaining({ plugin: 'example', host: HOST, kind: 'act', outcome: 'held 4/4' }),
      expect.objectContaining({
        plugin: 'example',
        host: HOST,
        kind: 'act',
        outcome: 'not-owners',
      }),
    ])
    const kept = JSON.stringify([t.rows, t.lines])
    for (const secret of [SECRET_TEXT, 'input[name=add]', '#note', 'Zorbulon', '/add?item']) {
      expect(kept).not.toContain(secret)
    }
  })

  it('places only for the owner’s press, under a ticket the same portal’s act was given', async () => {
    const t = setUp()
    const { ticket } = await t.browserOf(OWNERS).act(STEPS, { end: 'hold' })
    expect(ticket).toBe('ticket-1')
    const opts = { control: '#placeOrder', expect: [{ selector: '.total', text: '$12.34' }] }
    // Not from chat text or a job: only the owner's press.
    expect(await codeOf(t.browserOf(OWNERS).place('ticket-1', opts))).toBe('not-pressed')
    // Not another portal's, nor a ticket no act was given.
    expect(await codeOf(t.browserOf(PRESSED, 'other').place('ticket-1', opts))).toBe('not-held')
    expect(await codeOf(t.browserOf(PRESSED).place('ticket-9', opts))).toBe('not-held')
    expect(t.sent.some((m) => m.type === 'place')).toBe(false)
    expect(await t.browserOf(PRESSED).place('ticket-1', opts)).toEqual({ page: null })
    expect(t.sent.filter((m) => m.type === 'place')).toHaveLength(1)
    // Spent: a second press sends nothing.
    expect(await codeOf(t.browserOf(PRESSED).place('ticket-1', opts))).toBe('not-held')
    expect(t.rows.at(-2)).toMatchObject({ kind: 'place', outcome: 'placed' })
  })

  it('sends ADR-0079’s steps and pace only to protocol 5, and takes not-confirmed as a stop (#1334)', async () => {
    const fill: ActStep[] = [
      { kind: 'open', url: `https://${HOST}/item/1` },
      { kind: 'wait', selector: '#add', unseen: true },
      { kind: 'click', selector: '#add', or: ['form.add input'], expect: '#added' },
    ]
    const old = setUp()
    expect(await codeOf(old.browserOf(OWNERS).act(fill))).toBe('extension-too-old')
    expect(await codeOf(old.browserOf(OWNERS).act(STEPS, { pace: 2_500 }))).toBe(
      'extension-too-old',
    )
    expect(old.sent.some((m) => m.type === 'act')).toBe(false)
    // An act with none of them still runs on protocol 4, with no pace on the wire.
    expect((await old.browserOf(OWNERS).act(STEPS)).stop).toBeNull()
    expect(old.sent.find((m) => m.type === 'act')).not.toHaveProperty('pace')

    const now = setUp({ protocol: UNATTENDED_PROTOCOL, stop: 'not-confirmed' })
    expect(await now.browserOf(OWNERS).act(fill, { pace: 2_500 })).toEqual({
      ran: 1,
      end: 'closed',
      ticket: null,
      page: null,
      stop: 'not-confirmed',
    })
    expect(now.sent.find((m) => m.type === 'act')).toMatchObject({ steps: fill, pace: 2_500 })
    expect(await codeOf(now.browserOf(OWNERS).act(fill, { pace: 6_000 }))).toBe('bad-step')
  })

  it('releases a hold for the owner, and answers false once it is gone', async () => {
    const t = setUp()
    await t.browserOf(OWNERS).act(STEPS, { end: 'hold' })
    expect(
      await codeOf(t.browserOf({ ...OWNERS, owners: false }).release('ticket-1', 'close')),
    ).toBe('not-owners')
    expect(await t.browserOf(OWNERS).release('ticket-1', 'close')).toBe(true)
    expect(await t.browserOf(OWNERS).release('ticket-1', 'close')).toBe(false)
  })
})

describe('who may act and who may place (the plugin host)', () => {
  const grant = (
    chain: ReturnType<typeof freshCause>,
    ...rest: Parameters<typeof actGrantOf>[2][]
  ) => actGrantOf([HOST], chain, rest[0], undefined, undefined)

  it('lets the owner’s press, command or message act, and never a job, automation or listener', () => {
    expect(grant(freshCause('http'), { action: 'example.go', via: 'http' }).owners).toBe(true)
    expect(grant(freshCause('command')).owners).toBe(true)
    expect(grant(freshCause('assistant'), { action: 'example.go', via: 'assistant' }).owners).toBe(
      true,
    )
    for (const kind of ['job', 'automation', 'mcp'] as const) {
      expect(grant(freshCause(kind)).owners, kind).toBe(false)
    }
    expect(grant(deeper(freshCause('http'), 'other:topic')).owners).toBe(false)
  })

  it('lets only a press place: a body’s HTTP call, or a button under the portal’s own alert', () => {
    const http = { action: 'example.buy', via: 'http' as const }
    expect(actGrantOf([HOST], freshCause('http'), http, undefined, undefined).pressed).toBe(true)
    expect(
      actGrantOf([HOST], freshCause('command'), undefined, undefined, 'example.ready.button')
        .pressed,
    ).toBe(true)
    // A typed command, a message to Silas, a job, another portal's ctx.call: never.
    expect(
      actGrantOf([HOST], freshCause('command'), undefined, undefined, '/example').pressed,
    ).toBe(false)
    expect(
      actGrantOf(
        [HOST],
        freshCause('assistant'),
        { action: 'example.buy', via: 'assistant' },
        undefined,
        undefined,
      ).pressed,
    ).toBe(false)
    expect(
      actGrantOf([HOST], freshCause('job'), undefined, freshCause('job'), 'example.x.button')
        .pressed,
    ).toBe(false)
    expect(
      actGrantOf([HOST], { ...freshCause('http'), depth: 1 }, http, undefined, undefined).pressed,
    ).toBe(false)
  })
})

describe('the dev fake browser acts over the Amazon fixture pages (ADR-0054)', () => {
  const dir = fileURLToPath(new URL('../../../plugins/amazon/fixtures/pages/', import.meta.url))
  const store = 'www.amazon.com'
  const grant: ActGrant = { hosts: [store], owners: true, pressed: true }
  const fake = () => new FakeBrowser({ dir, log: pino({ level: 'silent' }), actSites: [store] })

  it('takes a cart to its checkout, holds it, and places nothing but a page on Buy now', async () => {
    const b = fake().forPlugin('amazon', [store], undefined, undefined, [store], grant)
    const add = `https://${store}/gp/aws/cart/add.html?ASIN.1=B0EXAMPLE1&Quantity.1=2`
    const out = await b.act(cartSteps(store, add), {
      never: NEVER,
      end: 'hold',
      onStop: 'hand-over',
    })
    expect(out).toMatchObject({ ran: 8, end: 'held', stop: null })
    expect(out.page?.html).toContain('grand-total-price')
    const placed = await b.place(out.ticket ?? '', { control: SELECTORS.place, expect: [] })
    expect(placed.page?.html).toContain('113-0000009-0000009')
    // Never for a chat message, and never twice.
    const chat = fake().forPlugin('amazon', [store], undefined, undefined, [store], {
      ...grant,
      pressed: false,
    })
    expect(await codeOf(chat.place('x', { control: SELECTORS.place, expect: [] }))).toBe(
      'not-pressed',
    )
    expect(await codeOf(b.place(out.ticket ?? '', { control: SELECTORS.place, expect: [] }))).toBe(
      'not-held',
    )
  })

  it("stops a wait on a page without its selector once the wait's time ran out (#1330)", async () => {
    const f = fake()
    const b = f.forPlugin('amazon', [store], undefined, undefined, [store], grant)
    const page = `https://${store}/dp/B0EXFRESH0?almBrandId=QW1hem9uIEZyZXNo&fpw=alm`
    // That product's page has no store button: the wait runs its 20 s on the fake clock.
    const out = await b.act([
      { kind: 'open', url: page },
      { kind: 'wait', selector: '#add-to-cart-button-grocery' },
      { kind: 'click', selector: '#add-to-cart-button-grocery' },
    ])
    expect(out).toMatchObject({ ran: 1, stop: 'control-not-found', end: 'closed' })
    expect(f.clockMs).toBeGreaterThanOrEqual(20_000)
    // The buy box's own add is there, and a never selector still refuses it.
    const refused = await b.act(
      [
        { kind: 'open', url: page },
        { kind: 'wait', selector: '#add-to-cart-button' },
        { kind: 'click', selector: '#add-to-cart-button' },
      ],
      { never: ['form#addToCart'] },
    )
    expect(refused).toMatchObject({ ran: 2, stop: 'buy-control' })
  })
})
