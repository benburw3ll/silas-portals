import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'
import { z } from 'zod'
import { STORE_HOSTS, STORE_NAMES } from './stores.ts'

export const manifest = defineManifest({
  id: 'amazon',
  name: 'Amazon',
  version: '0.1.0',
  description: 'Your Amazon orders, and a cart built from what you usually buy.',
  apiVersion: SDK_API_VERSION,
  // Words besides the name that mean this portal: a message with one of them gets its tools. The
  // owner's own product words ("broccoli", "oat milk") come from definePlugin's terms.
  keywords: ['order', 'orders', 'cart', 'basket', 'reorder', 'groceries', 'grocery', 'shopping'],
  scene: { glyph: 'jar' },
  // Amazon's own stores (ADR-0051): the owner's browser fetches the store's pages once the owner
  // linked it and allowed that store in the Silas extension. Nothing is read before that.
  browserHosts: STORE_HOSTS,
  // The portal master (ADR-0025): what it knows, and the basket writes ship as ask. It never
  // buys: the basket only becomes an add-to-cart link the owner confirms on Amazon's own page.
  master: defineMaster({
    knows: {
      catalog: [
        'Every Amazon order line from the export: product, ASIN, quantity, price, day and status',
        'What is arriving and when, from Amazon pages read through the owner’s own browser',
        'The products the owner usually buys: in how many orders, how many in all, the last price',
        "The basket waiting for Amazon's cart, as an add-to-cart link the owner confirms on Amazon",
      ],
    },
    wants: z.object({
      store: z
        .enum(STORE_NAMES)
        .nullable()
        .default(null)
        .describe('Amazon store, when no order says which'),
    }),
    may: {
      'amazon.basketAdd': 'ask',
      'amazon.basketSet': 'ask',
      'amazon.basketClear': 'ask',
      'amazon.refresh': 'ask',
    },
  }),
})
