// Reading a receipt: what the model answers is checked before anything is noted. Synthetic data.
import { fakeContext } from '@silas/sdk/testing'
import { describe, expect, it } from 'vitest'
import { readReceiptFile } from '../server/receipts.ts'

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
