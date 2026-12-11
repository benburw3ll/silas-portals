// Reading a receipt: what the model answers is checked before anything is noted. Synthetic data.
import type { PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { readAndNote, readReceiptFile } from '../server/receipts.ts'
import { items, purchases, receipts } from '../server/schema.ts'

const pdf = { mediaType: 'application/pdf' as const, data: new Uint8Array([0x25, 0x50, 0x44]) }

describe('readReceiptFile', () => {
  it('sends a PDF as a document and drops what does not hold up', async () => {
    const fake = fakeContext({
      json: () => ({
        isReceipt: true,
        store: '  Sample Mart ',
        day: '2026-02-31',
        currency: 'eur',
        totalMinor: 500,
        lines: [
          { name: 'Rye Bread', brand: null, size: '500 g', quantity: 0, priceMinor: 250 },
          { name: '  ', brand: null, size: null, quantity: 1, priceMinor: 100 },
          { name: 'Apples', brand: null, size: null, quantity: 1.4, priceMinor: null },
        ],
      }),
    })
    const read = await readReceiptFile(pdf, fake.ctx)

    const content = fake.asked[0]?.messages[0]?.content
    const types = typeof content === 'string' ? [] : (content ?? []).map((c) => c.type)
    expect(types).toContain('document')
    expect(read).toMatchObject({
      store: 'Sample Mart',
      day: null,
      total: { minor: 500, currency: 'EUR' },
      lines: [
        { name: 'Rye Bread', size: '500 g', quantity: 1, price: { minor: 250, currency: 'EUR' } },
        { name: 'Apples', quantity: 1, price: null },
      ],
    })
  })

  it('refuses a file that is not a receipt', async () => {
    const fake = fakeContext({
      json: () => ({
        isReceipt: false,
        store: null,
        day: null,
        currency: null,
        totalMinor: null,
        lines: [],
      }),
    })
    await expect(readReceiptFile(pdf, fake.ctx)).rejects.toMatchObject({ code: 'not_a_receipt' })
  })
})

describe('readAndNote', () => {
  it('finishes a receipt cut off part way when it is sent again, noting no line twice (SQ-5)', async () => {
    const real = testDb(new URL('../migrations/', import.meta.url))
    // The third line's write fails once, as a database error or a stop mid-loop would.
    let writes = 0
    const db = Object.assign(Object.create(real) as PluginDb, {
      batch: (statements: Parameters<PluginDb['batch']>[0]) => {
        writes++
        return writes === 3 ? Promise.reject(new Error('the write failed')) : real.batch(statements)
      },
    })
    const products = ['Oat Milk', 'Bananas', 'Rye Bread', 'Apples', 'Rice']
    let reads = 0
    const fake = fakeContext({
      now: new Date('2026-11-20T15:00:00.000Z'),
      db,
      // The model's second read lists the same lines in another order.
      json: () => ({
        isReceipt: true,
        store: 'Example Grocer',
        day: '2026-11-18',
        currency: 'USD',
        totalMinor: 1000,
        lines: (reads++ === 0 ? products : [...products].reverse()).map((name) => ({
          name,
          brand: null,
          size: null,
          quantity: 1,
          priceMinor: 200,
        })),
      }),
    })

    await expect(readAndNote(pdf, fake.ctx)).rejects.toThrow('the write failed')
    expect(await real.select().from(receipts)).toHaveLength(0)
    const done = await readAndNote(pdf, fake.ctx)
    await expect(readAndNote(pdf, fake.ctx)).rejects.toMatchObject({ code: 'already_read' })

    expect(done.items).toHaveLength(5)
    const [row] = await real.select().from(receipts)
    const noted = await real.select().from(purchases)
    expect(noted.map((p) => p.ref?.split(':')[2]).sort()).toEqual(['0', '1', '2', '3', '4'])
    expect(noted.every((p) => p.receiptId === row?.id)).toBe(true)
    // Each product once, whatever order each read listed it in.
    const names = new Map((await real.select().from(items)).map((i) => [i.id, i.name]))
    expect(noted.map((p) => names.get(p.itemId)).sort()).toEqual([...products].sort())
  })
})
