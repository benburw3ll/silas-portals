// Telegram's way in against the real hunt queue and purchases (no mocks): asking twice queues one
// hunt, a spent budget says the hunt waits, and the same receipt read twice is noted once.
// Synthetic data only.
import type { AiRequest, CommandDef, IncomingPhoto } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { IDENTIFY_MAX_TOKENS } from '../server/identify.ts'
import { commands } from '../server/intake.ts'
import { hunts, purchases } from '../server/schema.ts'

const migrations = new URL('../migrations/', import.meta.url)
const now = new Date('2026-11-20T15:00:00.000Z')

const cheaper = (): CommandDef => {
  const c = commands.find((x) => x.command === 'cheaper')
  if (c === undefined) throw new Error('no /cheaper')
  return c
}

const photo = (caption: string, bytes: number[]): IncomingPhoto => ({
  mediaType: 'image/jpeg',
  data: new Uint8Array(bytes),
  width: 640,
  height: 480,
  caption,
})

/** Runs a photo the way core does: the claim first, then run with what it answered. */
async function sendPhoto(p: IncomingPhoto, ctx: Parameters<CommandDef['run']>[1]) {
  const claim = cheaper().photo
  if (claim === undefined) throw new Error('no photo claim')
  const arg = await claim.claim(p, ctx)
  if (arg === null) throw new Error('not claimed')
  return await claim.run(arg, p, ctx)
}

const PRODUCT = 'Example Kibble 5 kg'

const json = (req: AiRequest): unknown =>
  req.maxTokens === IDENTIFY_MAX_TOKENS
    ? {
        found: true,
        query: PRODUCT,
        brand: null,
        size: '5 kg',
        priceMinor: null,
        currency: null,
      }
    : {
        isReceipt: true,
        store: 'Example Grocer',
        day: '2026-11-18',
        currency: 'USD',
        totalMinor: 827,
        lines: [
          { name: 'Oat Milk', brand: null, size: '64 oz', quantity: 2, priceMinor: 349 },
          { name: 'Bananas', brand: null, size: null, quantity: 1, priceMinor: 129 },
          { name: 'Oat Milk', brand: null, size: '64 oz', quantity: 1, priceMinor: 349 },
        ],
      }

describe('Telegram intake on the real queue', () => {
  it('queues one hunt when the same product is asked for twice, by words or by photo', async () => {
    const fake = fakeContext({ now, db: testDb(migrations), json })

    const first = await cheaper().run(PRODUCT, fake.ctx)
    const again = await cheaper().run(PRODUCT.toLowerCase(), fake.ctx)
    const byPhoto = await sendPhoto(photo('cheaper', [0xff, 0xd8, 0xff, 0x01]), fake.ctx)

    expect(first.text).toContain('results come by message')
    expect(again.text).toContain('already on its way')
    expect(byPhoto.text).toContain('already on its way')
    expect(await fake.ctx.db.select().from(hunts)).toHaveLength(1)
  })

  it('says the hunt waits when the day’s AI budget is spent', async () => {
    const fake = fakeContext({
      now,
      db: testDb(migrations),
      usage: { today: 1, todayBySource: { 'core:deals': 0.5 } },
    })

    const reply = await cheaper().run(PRODUCT, fake.ctx)

    expect(reply.text).toContain('waits for AI budget')
    expect(reply.text).not.toContain('few minutes')
  })

  it('notes the same receipt once when it is sent twice, and reads it once', async () => {
    const fake = fakeContext({ now, db: testDb(migrations), json })
    const receipt = photo('receipt', [0xff, 0xd8, 0xff, 0x02])

    expect((await sendPhoto(receipt, fake.ctx)).text).toBe(
      'Read 3 lines from Example Grocer; noted on 2 items.',
    )
    expect((await sendPhoto(receipt, fake.ctx)).text).toBe('That receipt was read already.')

    expect(await fake.ctx.db.select().from(purchases)).toHaveLength(3)
    expect(fake.asked).toHaveLength(1)
  })
})
