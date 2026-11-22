// The Gmail source (ADR-0047) against a fake Gmail: synthetic emails, invented products and order
// ids, made-up tokens. No network.
import { createHash } from 'node:crypto'
import { type ActionContract } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { importOrders, mail, mailConnect, mailDisconnect, orders, usual } from '../contract.ts'
import { SCOPE, TOKEN_URL, type Fetch } from '../server/gmail.ts'
import { amazonPlugin, CONNECT_STEP, RECONNECT_CAUSE, STORE_CLIENT_STEP } from '../server/index.ts'
import { confirmation, gmailAuth, orderRow, page, product } from './emails.ts'

const NOW = new Date('2026-02-10T12:00:00.000Z')
const fake = (what: string) => ['fake', what, 'value'].join('-')
const CLIENT = JSON.stringify({
  installed: { client_id: 'test-client.example', client_secret: fake('client') },
})
const tokens = (expiresAt: Date) =>
  JSON.stringify({
    access_token: fake('access'),
    refresh_token: fake('refresh'),
    expires_at: expiresAt.toISOString(),
  })
const FAR = new Date('2026-12-31T00:00:00.000Z')

const CONFIRM = '"Amazon.com" <auto-confirm@amazon.com>'
const SHIP = '"Amazon.com" <shipment-tracking@amazon.com>'
const CROWNS = 'Example Organic Broccoli Crowns 12 oz'
const OAT = 'Example Oat Milk Original 64 fl oz'

interface Mail {
  id: string
  from: string
  subject: string
  html: string
  at: string
  dmarc?: 'pass' | 'fail'
}

/**
 * Gmail's list and get, and Google's token endpoint; every URL asked for is kept. `flaky` says
 * how many more times Gmail answers 403 for a message before it serves it.
 */
function fakeGmail(mails: Mail[], opts: { refuse?: boolean; flaky?: Map<string, number> } = {}) {
  const asked: string[] = []
  const forms: URLSearchParams[] = []
  const http: Fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    asked.push(url)
    if (url === TOKEN_URL) {
      const form = new URLSearchParams(typeof init?.body === 'string' ? init.body : '')
      forms.push(form)
      if (opts.refuse === true) {
        return Promise.resolve(new Response('{"error":"invalid_grant"}', { status: 400 }))
      }
      const code = form.get('grant_type') === 'authorization_code'
      return Promise.resolve(
        Response.json({
          access_token: fake('access2'),
          expires_in: 3600,
          ...(code ? { refresh_token: fake('refresh2') } : {}),
        }),
      )
    }
    const u = new URL(url)
    if (u.pathname.endsWith('/messages')) {
      const newest = [...mails].sort((a, b) => b.at.localeCompare(a.at))
      return Promise.resolve(Response.json({ messages: newest.map((m) => ({ id: m.id })) }))
    }
    const id = decodeURIComponent(u.pathname.split('/').at(-1) ?? '')
    const refusals = opts.flaky?.get(id) ?? 0
    if (refusals > 0) {
      opts.flaky?.set(id, refusals - 1)
      return Promise.resolve(new Response('{"error":{"code":403}}', { status: 403 }))
    }
    const m = mails.find((x) => x.id === id)
    if (m === undefined) return Promise.resolve(new Response('', { status: 404 }))
    const domain = /@([^>]+)>/.exec(m.from)?.[1] ?? ''
    return Promise.resolve(
      Response.json({
        id,
        internalDate: String(Date.parse(m.at)),
        payload: {
          mimeType: 'multipart/alternative',
          headers: [
            { name: 'Authentication-Results', value: gmailAuth(domain, m.dmarc) },
            { name: 'From', value: m.from },
            { name: 'Subject', value: m.subject },
          ],
          parts: [
            { mimeType: 'text/plain', body: { data: Buffer.from('plain').toString('base64url') } },
            {
              mimeType: 'text/html',
              headers: [{ name: 'Content-Type', value: 'text/html; charset=UTF-8' }],
              body: { data: Buffer.from(m.html).toString('base64url') },
            },
          ],
        },
      }),
    )
  }
  return { http, asked, forms, mails }
}

function setup(
  gmail: ReturnType<typeof fakeGmail>,
  seed: Record<string, string> = { 'gmail-client': CLIENT, 'gmail-tokens': tokens(FAR) },
  more: Pick<FakeContextOptions, 'loopback'> = {},
) {
  const plugin = amazonPlugin({ fetch: gmail.http, retryMs: [0, 0] })
  const db = testDb(plugin.migrations)
  const secrets = new Map(Object.entries(seed))
  const make = () => fakeContext({ now: NOW, db, secrets, ...more })
  const run = async <I extends z.ZodType, O extends z.ZodType>(
    contract: ActionContract<I, O>,
    input: z.input<I>,
    c = make(),
  ): Promise<z.output<O>> => {
    const found = plugin.actions.find((a) => a.contract === contract)
    if (found === undefined) throw new Error(contract.name)
    return contract.output.parse(await found.run(contract.input.parse(input), c.ctx))
  }
  const readMail = async () => {
    const job = plugin.jobs.find((j) => j.name === 'amazon.readMail')
    if (job === undefined) throw new Error('amazon.readMail')
    const c = make()
    await job.run(c.job)
    return c
  }
  const status = () => plugin.status?.(make().ctx)
  return { plugin, secrets, make, run, readMail, status }
}

const CSV = [
  'Website,Order ID,Order Date,Currency,Unit Price,ASIN,Quantity,Order Status,Product Name',
  `Amazon.com,111-0000001-0000001,2026-01-01T15:00:00Z,USD,3.49,B0BROCCO01,2,Closed,${CROWNS}`,
].join('\n')

describe('amazon orders from Gmail', () => {
  it("adds the lines of Amazon's order emails once, and only from emails Gmail vouches for", async () => {
    const gmail = fakeGmail([
      {
        id: 'm1',
        from: CONFIRM,
        subject: 'Ordered: "Example Organic Broccoli…" and 1 more item',
        html: confirmation(
          '111-0000002-0000002',
          product('B0BROCCO01', CROWNS, 3, '$3.49'),
          product('B0OATMILK1', OAT, 1, '$4.29'),
        ),
        at: '2026-02-08T18:00:00.000Z',
      },
      {
        id: 'm2',
        from: CONFIRM,
        subject: 'Ordered: "Example Gadget"',
        html: confirmation('111-0000666-0000666', product('B0SPOOFED1', 'Example Gadget', 1, '$1')),
        at: '2026-02-09T18:00:00.000Z',
        dmarc: 'fail',
      },
      {
        id: 'm3',
        from: SHIP,
        subject: 'Delivered: "Example Oat Milk…"',
        html: page(orderRow('111-0000002-0000002'), product('B0OATMILK1', OAT, 1, '$4.29')),
        at: '2026-02-09T20:00:00.000Z',
      },
    ])
    const { run, readMail, status } = setup(gmail)
    expect(await status()).toMatchObject({ state: 'needs-setup' })

    const first = await readMail()
    const got = await run(orders, {})
    expect(got.lines.map((l) => [l.orderId, l.asin, l.quantity, l.status])).toEqual([
      ['111-0000002-0000002', 'B0BROCCO01', 3, 'Ordered'],
      ['111-0000002-0000002', 'B0OATMILK1', 1, 'Ordered'],
    ])
    expect(got.lines[0]?.day).toBe('2026-02-08')
    expect(first.emitted).toContainEqual({
      topic: 'amazon.imported',
      payload: { added: 2, orders: 1, at: NOW.toISOString() },
    })
    expect(await status()).toEqual({ state: 'ready' })
    expect(await run(mail, {})).toEqual({
      connected: true,
      client: true,
      step: null,
      checkedAt: NOW.toISOString(),
      added: 2,
      error: null,
      emails: 1,
    })

    // A second check lists the mail again but fetches none of it.
    const fetched = () => gmail.asked.filter((u) => u.includes('/messages/')).length
    expect(fetched()).toBe(3)
    await readMail()
    expect(fetched()).toBe(3)
  })

  it('never overwrites the export, and moves a line on to Shipped or Cancelled', async () => {
    const gmail = fakeGmail([
      {
        id: 'm1',
        from: CONFIRM,
        subject: 'Your Amazon.com order',
        html: confirmation(
          '111-0000001-0000001',
          product('B0BROCCO01', 'Example Broccoli Cr…', 9, '$31.41'),
        ),
        at: '2026-01-01T15:01:00.000Z',
      },
      {
        id: 'm2',
        from: CONFIRM,
        subject: 'Your Amazon.com order',
        html: confirmation(
          '111-0000004-0000004',
          product('B0BROCCO01', 'Example Broccoli Cr…', 1, '$3.49'),
        ),
        at: '2026-02-09T15:00:00.000Z',
      },
    ])
    const { run, readMail } = setup(gmail)
    await run(importOrders, { csv: CSV })
    await readMail()
    const lines = async () =>
      (await run(orders, {})).lines.map((l) => [l.orderId, l.name, l.quantity, l.status])
    expect(await lines()).toEqual([
      // A new order, under the name the export gave the product.
      ['111-0000004-0000004', CROWNS, 1, 'Ordered'],
      // The export's line, untouched by the email.
      ['111-0000001-0000001', CROWNS, 2, 'Closed'],
    ])

    const later = (id: string, from: string, subject: string, at: string) =>
      gmail.mails.push({
        id,
        from,
        subject,
        html: page(
          orderRow('111-0000004-0000004'),
          product('B0BROCCO01', 'Example Broccoli', 1, '$3.49'),
        ),
        at,
      })
    // A check that only moves a stored line still sends amazon.imported, with added 0 (#963).
    const importedBy = (c: Awaited<ReturnType<typeof readMail>>) =>
      c.emitted.filter((e) => e.topic === 'amazon.imported').map((e) => e.payload)
    const statusOnly = { added: 0, orders: 2, at: NOW.toISOString() }
    later('m3', SHIP, 'Shipped: "Example Broccoli"', '2026-02-09T20:00:00.000Z')
    expect(importedBy(await readMail())).toEqual([statusOnly])
    expect((await lines())[0]?.[3]).toBe('Shipped')
    later('m4', CONFIRM, 'Your order has been canceled', '2026-02-09T21:00:00.000Z')
    expect(importedBy(await readMail())).toEqual([statusOnly])
    expect((await lines())[0]?.[3]).toBe('Cancelled')
    // A later shipment email for the cancelled line changes nothing, and sends nothing.
    later('m5', SHIP, 'Shipped: "Example Broccoli"', '2026-02-09T22:00:00.000Z')
    expect(importedBy(await readMail())).toEqual([])
    expect((await lines())[0]?.[3]).toBe('Cancelled')
    // A cancelled line doesn't count as bought.
    expect((await run(usual, { query: 'broccoli' })).products[0]?.times).toBe(1)
  })

  it('tries a refused email again, and keeps what it read when Gmail keeps refusing', async () => {
    const order = (id: string, n: string, asin: string, name: string, at: string): Mail => ({
      id,
      from: CONFIRM,
      subject: 'Your Amazon.com order',
      html: confirmation(n, product(asin, name, 1, '$4.29')),
      at,
    })
    const flaky = new Map([
      ['m1', 1],
      ['m2', 99],
    ])
    const gmail = fakeGmail(
      [
        order('m1', '111-0000002-0000002', 'B0OATMILK1', OAT, '2026-02-07T18:00:00.000Z'),
        order('m2', '111-0000003-0000003', 'B0BROCCO01', CROWNS, '2026-02-08T18:00:00.000Z'),
        order('m3', '111-0000004-0000004', 'B0OATMILK1', OAT, '2026-02-09T18:00:00.000Z'),
      ],
      { flaky },
    )
    const { run, readMail } = setup(gmail)
    const ids = async () => (await run(orders, {})).lines.map((l) => l.orderId)
    const fetched = (id: string) => gmail.asked.filter((u) => u.includes(`/messages/${id}?`)).length

    // m1 is refused once and read on the next try; m2 is refused every time, so the check
    // stops there and keeps m1's line instead of throwing it away.
    await readMail()
    expect(await ids()).toEqual(['111-0000002-0000002'])
    expect(await run(mail, {})).toMatchObject({
      added: 1,
      error: 'Gmail answered 403 for /messages/m2',
    })
    expect(fetched('m1')).toBe(2)
    expect(fetched('m2')).toBe(3)

    // Once Gmail serves m2, the next check goes on from it and never fetches m1 again.
    flaky.set('m2', 0)
    await readMail()
    expect(await ids()).toEqual([
      '111-0000004-0000004',
      '111-0000003-0000003',
      '111-0000002-0000002',
    ])
    expect(await run(mail, {})).toMatchObject({ added: 2, error: null })
    expect(fetched('m1')).toBe(2)
  })

  it('says when Google refuses the sign-in, and forgets it on disconnect', async () => {
    const gmail = fakeGmail([], { refuse: true })
    const { run, readMail, status, secrets } = setup(gmail, {
      'gmail-client': CLIENT,
      'gmail-tokens': tokens(NOW),
    })
    await run(importOrders, { csv: CSV })
    await readMail()
    expect(await status()).toEqual({ state: 'failing', cause: RECONNECT_CAUSE })
    expect(await run(mail, {})).toMatchObject({ connected: true, error: RECONNECT_CAUSE })

    expect(await run(mailDisconnect, {})).toMatchObject({
      connected: false,
      step: CONNECT_STEP,
      error: null,
    })
    expect(secrets.has('gmail-tokens')).toBe(false)
    expect(await status()).toEqual({ state: 'ready' })
  })

  it('signs in with PKCE on the loopback port, then reads the mail at once', async () => {
    const gmail = fakeGmail([
      {
        id: 'm1',
        from: CONFIRM,
        subject: 'Your Amazon.com order',
        html: confirmation('111-0000002-0000002', product('B0OATMILK1', OAT, 1, '$4.29')),
        at: '2026-02-08T18:00:00.000Z',
      },
    ])
    const none = setup(gmail, {})
    await expect(run0(none.run)).rejects.toMatchObject({ message: STORE_CLIENT_STEP })

    const { run, make, secrets } = setup(
      gmail,
      { 'gmail-client': CLIENT },
      { loopback: () => ({ code: 'fake-code', scope: `openid ${SCOPE}` }) },
    )
    const c = make()
    expect(await run(mailConnect, {}, c)).toMatchObject({ connected: true })
    const opened = new URL(c.opened[0] ?? '')
    expect(opened.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:8768/')
    expect(opened.searchParams.get('scope')).toBe(SCOPE)
    const verifier = gmail.forms[0]?.get('code_verifier') ?? ''
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(
      opened.searchParams.get('code_challenge'),
    )
    expect(JSON.parse(secrets.get('gmail-tokens') ?? '{}')).toMatchObject({
      refresh_token: fake('refresh2'),
    })
    expect((await run(orders, {})).lines.map((l) => l.asin)).toEqual(['B0OATMILK1'])
  })
})

/** amazon.mailConnect with nothing stored. */
const run0 = (run: ReturnType<typeof setup>['run']) => run(mailConnect, {})
