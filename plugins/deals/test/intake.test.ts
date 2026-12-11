// Telegram's way in: /cheaper, and photos captioned "cheaper" or "receipt". The other lanes'
// modules (the hunt queue, the items, the budget, money) stand in as mocks. Synthetic data only.
import type { AiRequest, CommandDef, IncomingPhoto } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Hunt, Item } from '../contract.ts'
import { fits } from '../server/budget.ts'
import { IDENTIFY_MAX_TOKENS } from '../server/identify.ts'
import { captionAsk, commands } from '../server/intake.ts'
import { receipts } from '../server/schema.ts'
import { notePurchase } from '../server/staples.ts'
import { queueHunt } from '../server/store.ts'
import type { PurchaseInput } from '../server/types.ts'
import { HUNT_EXTRAS } from './defaults.ts'

vi.mock('../server/store.ts', () => ({
  queueHunt: vi.fn(),
  listHunts: vi.fn(),
  openHuntFor: vi.fn(() => Promise.resolve(null)),
  emitUpdated: vi.fn(() => Promise.resolve()),
}))
vi.mock('../server/staples.ts', () => ({
  notePurchase: vi.fn(),
  knownRefs: vi.fn(() => Promise.resolve(new Set())),
}))
vi.mock('../server/budget.ts', () => ({
  fits: vi.fn(),
  huntCeilingUsd: vi.fn(() => Promise.resolve(0.05)),
  RECEIPT_CEILING_USD: 0.02,
  IDENTIFY_CEILING_USD: 0.01,
}))
vi.mock('../server/money.ts', () => ({
  formatMoney: (m: { minor: number }) => `$${(m.minor / 100).toFixed(2)}`,
}))

const migrations = new URL('../migrations/', import.meta.url)
const now = new Date('2026-11-20T15:00:00.000Z')

const command = (name: string): CommandDef => {
  const c = commands.find((x) => x.command === name)
  if (c === undefined) throw new Error(`no /${name}`)
  return c
}

const photo = (caption: string): IncomingPhoto => ({
  mediaType: 'image/jpeg',
  data: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
  width: 640,
  height: 480,
  caption,
})

/** Runs a photo the way core does: the claim first, then run with what it answered. */
async function sendPhoto(caption: string, ctx: Parameters<CommandDef['run']>[1]) {
  const claim = command('cheaper').photo
  if (claim === undefined) throw new Error('no photo claim')
  const arg = await claim.claim(photo(caption), ctx)
  if (arg === null) throw new Error('not claimed')
  return await claim.run(arg, photo(caption), ctx)
}

const hunt = (over: Partial<Hunt>): Hunt => ({
  id: 'hunt-1',
  query: 'x',
  itemId: null,
  depth: 'quick',
  generics: true,
  status: 'queued',
  askedVia: 'telegram',
  baseline: { price: null, store: null, size: null },
  summary: null,
  offers: [],
  best: null,
  searches: 0,
  costUsd: 0,
  error: null,
  createdAt: now.toISOString(),
  finishedAt: null,
  ...HUNT_EXTRAS,
  ...over,
})

const item = (p: PurchaseInput): Item => ({
  id: `item-${p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
  name: p.name,
  brand: p.brand ?? null,
  size: p.size ?? null,
  store: p.store ?? null,
  url: null,
  lastPrice: p.price ?? null,
  bought: 1,
  lastBoughtAt: p.boughtAt ?? null,
  everyDays: null,
  nextAt: null,
  watch: false,
  source: 'receipt',
  lastHuntAt: null,
  best: null,
})

const receiptReply = {
  isReceipt: true,
  store: 'Example Grocer',
  day: '2026-11-18',
  currency: 'USD',
  totalMinor: 827,
  lines: [
    { name: 'Oat Milk', brand: 'Sample Farms', size: '64 oz', quantity: 2, priceMinor: 349 },
    { name: 'Bananas', brand: null, size: null, quantity: 1, priceMinor: 129 },
    { name: 'Oat Milk', brand: 'Sample Farms', size: '64 oz', quantity: 1, priceMinor: 349 },
  ],
}

const identifyReply = {
  found: true,
  query: 'Acme Crunchy Peanut Butter 16 oz',
  brand: 'Acme',
  size: '16 oz',
  priceMinor: 449,
  currency: 'usd',
}

const json = (req: AiRequest): unknown =>
  req.maxTokens === IDENTIFY_MAX_TOKENS ? identifyReply : receiptReply

beforeEach(() => {
  vi.mocked(fits).mockReset().mockReturnValue({ ok: true })
  vi.mocked(queueHunt)
    .mockReset()
    .mockImplementation((input) => Promise.resolve(hunt({ query: input.query })))
  vi.mocked(notePurchase)
    .mockReset()
    .mockImplementation((p) => Promise.resolve(item(p)))
})

describe('the photo claims', () => {
  it('takes exact keywords only, never a sentence', () => {
    expect(captionAsk('Cheaper?')).toBe('hunt')
    expect(captionAsk('  find   cheaper ')).toBe('hunt')
    expect(captionAsk('DEAL')).toBe('hunt')
    expect(captionAsk('receipt')).toBe('receipt')
    expect(captionAsk('is this cheaper anywhere?')).toBeNull()
    expect(captionAsk('my receipt from today')).toBeNull()
    expect(captionAsk('')).toBeNull()
  })

  it('notes a receipt photo line by line, each item once, and keeps no file', async () => {
    const fake = fakeContext({ now, db: testDb(migrations), json })
    const reply = await sendPhoto('receipt', fake.ctx)

    expect(reply.text).toBe('Read 3 lines from Example Grocer; noted on 2 items.')
    expect(fake.asked).toHaveLength(1)
    expect(fake.asked[0]?.model).toBe('claude-haiku-5-5')
    const rows = await fake.ctx.db.select().from(receipts)
    expect(rows).toHaveLength(1)
    const row = rows[0]
    expect(row).toMatchObject({
      store: 'Example Grocer',
      totalMinor: 827,
      currency: 'USD',
      day: '2026-11-18',
      boughtAt: '2026-11-18T12:00:00.000Z',
      lines: 3,
    })
    const noted = vi.mocked(notePurchase).mock.calls.map(([p]) => p)
    expect(noted).toHaveLength(3)
    // Line 0 is noted last, as the mark that the receipt was read (SQ-5).
    expect(noted.find((p) => p.ref?.endsWith(':0') === true)).toMatchObject({
      name: 'Oat Milk',
      source: 'receipt',
      receiptId: row?.id,
      store: 'Example Grocer',
      price: { minor: 349, currency: 'USD' },
      quantity: 2,
      boughtAt: '2026-11-18T12:00:00.000Z',
    })
    expect(fake.blobs.size).toBe(0)
  })

  it('identifies a "cheaper" photo and queues a hunt with its shelf price', async () => {
    const fake = fakeContext({ now, json })
    const reply = await sendPhoto('cheaper', fake.ctx)

    expect(fake.asked[0]?.maxTokens).toBe(IDENTIFY_MAX_TOKENS)
    expect(vi.mocked(queueHunt)).toHaveBeenCalledWith(
      {
        query: 'Acme Crunchy Peanut Butter 16 oz',
        baseline: { price: { minor: 449, currency: 'USD' }, store: null, size: '16 oz' },
        depth: 'quick',
        generics: true,
        askedVia: 'photo',
      },
      fake.ctx,
    )
    expect(reply.text).toContain('**Acme Crunchy Peanut Butter 16 oz** ($4.49 on the tag)')
  })

  it('answers the budget reason and calls no AI when it does not fit', async () => {
    vi.mocked(fits).mockReturnValue({ ok: false, reason: 'The AI budget for today is spent.' })
    const fake = fakeContext({ now, db: testDb(migrations), json })

    expect((await sendPhoto('receipt', fake.ctx)).text).toBe('The AI budget for today is spent.')
    expect((await sendPhoto('cheaper', fake.ctx)).text).toBe('The AI budget for today is spent.')
    expect(fake.asked).toHaveLength(0)
    expect(vi.mocked(queueHunt)).not.toHaveBeenCalled()
    expect(await fake.ctx.db.select().from(receipts)).toHaveLength(0)
  })
})

describe('/cheaper', () => {
  it('queues a hunt from Telegram, deep after a leading "deep"', async () => {
    const { ctx } = fakeContext({ now })
    const reply = await command('cheaper').run('deep  store brand paper towels', ctx)

    expect(vi.mocked(queueHunt)).toHaveBeenCalledWith(
      expect.objectContaining({
        query: 'store brand paper towels',
        depth: 'deep',
        askedVia: 'telegram',
      }),
      ctx,
    )
    expect(reply.text).toContain('results come by message')
  })

  it('says how to use it when there are no words', async () => {
    const { ctx } = fakeContext({ now })
    expect((await command('cheaper').run('  ', ctx)).text).toContain('/cheaper')
    expect(vi.mocked(queueHunt)).not.toHaveBeenCalled()
  })
})
