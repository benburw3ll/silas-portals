import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'deals',
  name: 'Deals',
  version: '0.1.0',
  description:
    'Finds what you buy for less elsewhere: coupons, other stores and generic versions that hold up.',
  apiVersion: SDK_API_VERSION,
  // Wide: the cards side by side, 1 to 1.3, the narrow one the 320 px body.
  sizes: { compact: { width: 360 }, wide: { width: 784, height: 800 }, tile: 1 },
  // Words besides the name that mean this portal: a message with one of them gets its tools. The
  // owner's own item names come from definePlugin's terms.
  keywords: [
    'deal',
    'cheaper',
    'coupon',
    'coupons',
    'discount',
    'price',
    'bargain',
    'generic',
    'store brand',
    'receipt',
    'save money',
  ],
  // Its own line (#1272): the day's line, else the hunts on their way or waiting, the last hunt or
  // the items watched, so the console's rail never calls a portal holding hunts "No data yet"
  // (server/glance.ts).
  scene: { glyph: 'scale', glance: [{ id: 'line', label: 'At a glance', shape: 'line' }] },
  // What the owner buys on Amazon, read through core (ADR-0026): the orders, after each import,
  // and the last Amazon price of a list's thing; Amazon's price now when it moved, and the day's
  // drops put in the Amazon cart on the owner's press. The To-do portal's shopping list: a line ticked
  // bought is a purchase, its name read from todo.shopping.
  uses: ['amazon.orders', 'amazon.usual', 'amazon.basketAdd', 'todo.shopping'],
  listens: ['amazon.imported', 'amazon.priceMoved', 'todo.itemBought'],
  // The portal master (ADR-0025). Hunting spends AI money, so starting one asks; nothing is ever
  // bought here: a deal is a link the owner opens.
  master: defineMaster({
    knows: {
      catalog: [
        'Hunts for products for less: other stores, coupons, bigger packs and generic versions',
        'Each offer found: price, store, link, coupon, unit price, savings and why it holds up',
        'What the owner buys again and again, from receipts, Amazon and what they said',
        'How often they buy each item, the last price and when they will likely buy it next',
        'What each thing on a list costs where, from hunts, receipts and Amazon',
      ],
    },
    may: {
      'deals.find': 'ask',
      'deals.findMany': 'ask',
      'deals.cancel': 'ask',
      'deals.watch': 'ask',
      'deals.bought': 'ask',
      'deals.forget': 'ask',
      'deals.rate': 'ask',
    },
  }),
})
