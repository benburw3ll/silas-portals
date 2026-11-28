// The owner's Run on held calls (#306) shows what an answer tells them: an action's `told` text
// follows its ✅ line, since no Silas reads that answer. A call with no input shows its label
// alone in the question. A synthetic portal and invented links only.
import { defineAction, defineManifest, definePlugin, implement } from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { heldHandler, heldLines, heldPayload } from '../src/confirm/held.ts'
import { silentLogger, testApp } from './helpers.ts'

const LINK = 'https://shop.example.com/cart?a=1&b=2'

const shop = definePlugin({
  manifest: defineManifest({
    id: 'shop',
    name: 'Shop',
    version: '0.1.0',
    description: 'A synthetic shop.',
    apiVersion: 1,
  }),
  actions: [
    implement(
      defineAction({
        name: 'shop.confirm',
        label: 'Confirm the cart',
        description: 'Confirms the cart and answers its link.',
        input: z.object({}),
        output: z.object({ link: z.string() }),
        mutates: true,
      }),
      () => ({ link: LINK }),
      { told: ({ link }) => `Open your cart <here>: ${link}` },
    ),
    implement(
      defineAction({
        name: 'shop.note',
        label: 'Keep a note',
        description: 'Keeps a note.',
        input: z.object({ text: z.string() }),
        output: z.object({ ok: z.boolean() }),
        mutates: true,
      }),
      () => ({ ok: true }),
    ),
  ],
})

const calls = [
  { tool: 'shop_confirm', action: 'shop.confirm', label: 'Confirm the cart', input: {} },
  { tool: 'shop_note', action: 'shop.note', label: 'Keep a note', input: { text: 'milk' } },
]

describe('a held Run says what the answer tells the owner (#306)', () => {
  it("puts an action's told text under its line, escaped, and nothing for one without", async () => {
    const t = await testApp({ plugins: [shop] })
    const run = heldHandler({
      host: t.host,
      may: () => Promise.resolve('ask'),
      log: silentLogger(),
    })
    const text = await run(heldPayload(calls), 'run', {
      chat: 1,
      signal: new AbortController().signal,
    })
    expect(text).toBe(
      [
        '▶ Ran what was held:',
        '✅ Confirm the cart',
        'Open your cart &lt;here&gt;: https://shop.example.com/cart?a=1&amp;b=2',
        '✅ Keep a note',
      ].join('\n'),
    )
  })

  it('shows a call with no input as its label alone, never a bare {}', () => {
    expect(heldLines(calls)).toEqual([
      '• Confirm the cart',
      '• Keep a note <code>{"text":"milk"}</code>',
    ])
  })
})
