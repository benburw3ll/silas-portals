import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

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
  // Gmail's sign-in comes back here (ADR-0047), only while one waits.
  callbackPorts: [8768],
  // The portal master (ADR-0025): what it knows, and the basket writes ship as ask. It never
  // buys: the basket only becomes an add-to-cart link the owner confirms on Amazon's own page.
  master: defineMaster({
    knows: {
      catalog: [
        'Every Amazon order line from the export: product, ASIN, quantity, price, day and status',
        "New order lines from Amazon's order emails, once the owner connects Gmail (read-only)",
        'The products the owner usually buys: in how many orders, how many in all, the last price',
        "The basket waiting for Amazon's cart, as an add-to-cart link the owner confirms on Amazon",
      ],
    },
    may: {
      'amazon.basketAdd': 'ask',
      'amazon.basketSet': 'ask',
      'amazon.basketClear': 'ask',
    },
  }),
})
