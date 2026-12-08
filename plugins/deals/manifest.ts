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
    'cheapest',
    'lowest price',
    'best price',
    'price check',
    'where to buy',
    'can i buy',
  ],
  // Its own line (#1272): the day's line, else the hunts on their way or waiting, the last hunt or
  // the items watched, so the console's rail never calls a portal holding hunts "No data yet"
  // (server/glance.ts).
  scene: { glyph: 'tag', glance: [{ id: 'line', label: 'At a glance', shape: 'line' }] },
  // What the owner buys on Amazon, read through core (ADR-0026): the orders, after each import,
  // and the last Amazon price of a list's thing; Amazon's price now when it moved, and the day's
  // drops put in the Amazon cart on the owner's press. The To-do portal's shopping list: a line ticked
  // bought is a purchase, its name read from todo.shopping. A hunt the owner asked for, for
  // something they buy on Amazon, reads its own product page first (#1163): their signed-in price,
  // clip coupon and Subscribe & Save.
  uses: ['amazon.orders', 'amazon.usual', 'amazon.basketAdd', 'amazon.product', 'todo.shopping'],
  listens: ['amazon.imported', 'amazon.priceMoved', 'todo.itemBought'],
  // The portal master (ADR-0025). Hunting spends AI money, so starting one asks; nothing is ever
  // bought here: a deal is a link the owner opens.
  master: defineMaster({
    knows: {
      catalog: [
        'Hunts for less: other stores, coupons, bigger packs, generics; searching hard, used, refurbished and odd shops',
        'Each offer found: price, store, link, coupon, unit price, savings, condition and why it holds up',
        'What the owner buys again and again, from receipts, Amazon and what they said',
        'How often they buy each item, the last price and when they will likely buy it next',
        'What each thing on a list costs where, from hunts, receipts and Amazon',
        "The owner's shopping profile: stores, memberships, pickup, area and standing wishes for hunts",
      ],
      // The data catalog (#106). Every table is finance, the class its README and schema record
      // (what the owner buys and pays).
      data: [
        {
          name: 'deals_hunts',
          kind: 'table',
          about: 'Hunts for a product for less: what was asked, status, baseline, verdict and cost',
          granularity: 'moment',
          class: 'finance',
          readBy: [
            'deals.overview',
            'deals.find',
            'deals.compare',
            'deals.findMany',
            'deals.results',
            'deals.hunts',
            'deals.cancel',
            'deals.basket',
          ],
        },
        {
          name: 'deals_offers',
          kind: 'table',
          about:
            'Offers a hunt found: store, title, link, price, coupon, landed price, condition and verdict',
          granularity: 'moment',
          class: 'finance',
          readBy: [
            'deals.overview',
            'deals.compare',
            'deals.results',
            'deals.hunts',
            'deals.items',
            'deals.watch',
            'deals.bought',
            'deals.rate',
            'deals.basket',
          ],
        },
        {
          name: 'deals_offer_discounts',
          kind: 'table',
          about:
            "Each offer's discounts by layer: terms as read, and whether each applies and why not",
          granularity: 'moment',
          class: 'finance',
          readBy: [
            'deals.overview',
            'deals.compare',
            'deals.results',
            'deals.hunts',
            'deals.items',
            'deals.watch',
            'deals.bought',
            'deals.rate',
          ],
        },
        {
          name: 'deals_items',
          kind: 'table',
          about:
            'Things the owner buys again: last price, how often, the store and whether watched',
          granularity: 'latest',
          class: 'finance',
          readBy: [
            'deals.overview',
            'deals.compare',
            'deals.findMany',
            'deals.items',
            'deals.watch',
            'deals.bought',
            'deals.forget',
          ],
        },
        {
          name: 'deals_purchases',
          kind: 'table',
          about: 'Each purchase of an item: store, price, quantity, day and where it was noted',
          granularity: 'moment',
          class: 'finance',
          readBy: ['deals.compare', 'deals.items', 'deals.bought'],
        },
        {
          name: 'deals_amazon_prices',
          kind: 'table',
          about:
            "An item's Amazon price by day, from the Amazon portal's price moves, for buy now or wait",
          granularity: 'day',
          class: 'finance',
          readBy: ['deals.overview', 'deals.results', 'deals.hunts', 'deals.forget'],
        },
        {
          name: 'deals_receipts',
          kind: 'table',
          about:
            'Receipts read: store, total, day, line count and what reading cost; never the image',
          granularity: 'moment',
          class: 'finance',
          readBy: [],
        },
        {
          name: 'deals_stores',
          kind: 'table',
          about:
            'Stores the owner named: whether they shop and ordered there, delivery rules, how finds held up',
          granularity: 'latest',
          class: 'finance',
          readBy: ['deals.shopping'],
        },
        {
          name: 'deals_shopping',
          kind: 'table',
          about:
            'The shopping profile: memberships, pickup, area, cashback, store cards, sales and standing wishes',
          granularity: 'latest',
          class: 'finance',
          readBy: ['deals.shopping'],
        },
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
      'deals.shopping': 'ask',
    },
  }),
})
