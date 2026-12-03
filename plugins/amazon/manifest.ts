import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'
import { z } from 'zod'
import { STORE_HOSTS, STORE_NAMES } from './stores.ts'

export const manifest = defineManifest({
  id: 'amazon',
  name: 'Amazon',
  version: '0.1.0',
  description: 'Your Amazon orders, and a cart built from what you usually buy.',
  apiVersion: SDK_API_VERSION,
  // Wide: Shop beside Orders, two columns of the 340 px body.
  sizes: { compact: { width: 380 }, wide: { width: 732, height: 800 }, tile: 1 },
  // Words besides the name that mean this portal: a message with one of them gets its tools. The
  // owner's own product words ("broccoli", "oat milk") come from definePlugin's terms, and so do
  // "shop" and "shopping" (server/hint-words.ts, #1388): hints, which a To-do message outweighs.
  keywords: ['order', 'orders', 'cart', 'basket', 'reorder', 'groceries', 'grocery', 'buy'],
  // Its own line (#1037): the day's line, else what is arriving, the cart or the last order, so
  // the console's rail never calls a portal holding orders "No data yet" (server/glance.ts).
  scene: { glyph: 'parcel', glance: [{ id: 'line', label: 'At a glance', shape: 'line' }] },
  // Amazon's own stores (ADR-0051): the owner's browser fetches the store's pages once the owner
  // linked it and allowed that store in the Silas extension. Nothing is read before that.
  browserHosts: STORE_HOSTS,
  // The orders list fills its cards in with Amazon's own scripts after the page loads, so it is
  // read after the browser drew it (ADR-0052): only once the owner turned on "Read pages after
  // the browser draws them" for the store's site in the extension. Every store, as above.
  browserDrawnHosts: STORE_HOSTS,
  // After the owner's confirm, the portal fills the carts in the owner's browser, and takes the
  // main cart to checkout only when the owner asks for that (ADR-0054, ADR-0079): only once the
  // owner turned "Let Silas click and type on this site" on for the store, and only from the
  // owner's own chain. It never presses a buy control: only the owner's Buy now places the order.
  // Every store, as above.
  browserActHosts: STORE_HOSTS,
  // The portal master (ADR-0025): what it knows, and every write ships as ask. Silas never buys:
  // the confirm gives an add-to-cart link, or with acting on fills the carts (and, on the owner's
  // ask, takes the main cart to checkout), and only the owner's own Buy now press places the
  // order (ADR-0054, ADR-0079).
  // With many portals loaded core keeps each master's first 480 characters, cut at a line end,
  // and the catalog is the last line: kept short, the confirm rule first, so it survives the cut
  // with the store set and every ask listed (#1040; apps/core/test/amazon-confirm.test.ts).
  master: defineMaster({
    knows: {
      catalog: [
        'A basket line is only a proposal until the owner confirms; only their own Buy now press places an order',
        // The basket (above) is Silas's; Amazon's own carts are the store's (#1137). Kept short:
        // the whole line must fit the master's share.
        "Orders, usual buys, prices, wishes; Amazon's carts: main, Fresh, Whole Foods",
      ],
      // The data catalog (#106). Every table is finance, the class its README and schema record
      // (what the owner bought and paid). amazon.cart reads Amazon's carts live against the basket,
      // and amazon.product reads product pages it never keeps, the same kind as a wish's candidates.
      data: [
        {
          name: 'amazon_orders',
          kind: 'table',
          about: 'Amazon orders: day, total, status, expected and delivered day, and the store',
          granularity: 'moment',
          class: 'finance',
          readBy: [
            'amazon.overview',
            'amazon.orders',
            'amazon.arriving',
            'amazon.order',
            'amazon.orderList',
          ],
        },
        {
          name: 'amazon_lines',
          kind: 'table',
          about: 'The products on each order: name, quantity, price of one, status and picture',
          granularity: 'moment',
          class: 'finance',
          readBy: [
            'amazon.overview',
            'amazon.orders',
            'amazon.arriving',
            'amazon.order',
            'amazon.orderList',
            'amazon.usual',
            'amazon.prices',
            'amazon.basketAdd',
            'amazon.shop',
          ],
        },
        {
          name: 'amazon_unread',
          kind: 'table',
          about: 'Orders the reader saw but could not read yet: id, day and store',
          granularity: 'moment',
          class: 'finance',
          readBy: ['amazon.orders'],
        },
        {
          name: 'amazon_prices',
          kind: 'table',
          about: "Today's price of each product the owner bought, one per product and day",
          unit: 'minor',
          granularity: 'day',
          class: 'finance',
          readBy: ['amazon.usual', 'amazon.prices'],
        },
        {
          name: 'amazon_basket',
          kind: 'table',
          about:
            'The basket Silas keeps before Amazon: each product, how many, its state and price',
          granularity: 'latest',
          class: 'finance',
          readBy: [
            'amazon.overview',
            'amazon.basket',
            'amazon.cart',
            'amazon.basketAdd',
            'amazon.basketSet',
            'amazon.basketClear',
            'amazon.shop',
            'amazon.wishPick',
            'amazon.basketConfirm',
          ],
        },
        {
          name: 'amazon_wishes',
          kind: 'table',
          about:
            'Things the owner asked to shop for, each with up to five candidates from the store',
          granularity: 'moment',
          class: 'finance',
          readBy: [
            'amazon.shop',
            'amazon.product',
            'amazon.wishes',
            'amazon.wishPick',
            'amazon.wishDrop',
          ],
        },
        {
          name: 'amazon_checkouts',
          kind: 'table',
          about:
            "Checkouts reached for the owner's confirm: how far each got, its checks and total",
          granularity: 'moment',
          class: 'finance',
          readBy: ['amazon.basketConfirm'],
        },
        {
          name: 'amazon_fills',
          kind: 'table',
          about:
            'Cart fills after a confirm: what each was asked to put in, what went in, how it ended',
          granularity: 'moment',
          class: 'finance',
          readBy: ['amazon.basketConfirm'],
        },
        {
          name: 'amazon_state',
          kind: 'table',
          about: 'Where reading the store stands: the last reads, the attention line and counters',
          granularity: 'latest',
          class: 'finance',
          readBy: ['amazon.overview', 'amazon.refresh'],
        },
      ],
    },
    wants: z.object({
      store: z
        .enum(STORE_NAMES)
        .nullable()
        .default(null)
        .describe('Amazon store, when no order says which'),
      // How far back the orders are read through the browser (#1038): 1 to 10 years, 3 unset.
      historyYears: z
        .int()
        .min(1)
        .max(10)
        .nullable()
        .default(null)
        .describe('Years of orders to read back, 1 to 10 (3 unless set)'),
      // The owner's ceilings for Buy now (ADR-0054), in the store's currency: about 150 and 300
      // US dollars there unless set (server/checkout.ts).
      buyCeiling: z
        .number()
        .positive()
        .max(1_000_000)
        .nullable()
        .default(null)
        .describe('Most one Buy now order may cost, in the store currency'),
      buyDayCeiling: z
        .number()
        .positive()
        .max(1_000_000)
        .nullable()
        .default(null)
        .describe('Most Buy now may spend in a day, in the store currency'),
    }),
    may: {
      'amazon.basketAdd': 'ask',
      'amazon.basketSet': 'ask',
      'amazon.basketClear': 'ask',
      'amazon.refresh': 'ask',
      // The issue asked for auto: core ships no write as auto (ADR-0025), and the owner's own
      // message is the OK an ask needs. The owner may set them to auto on the hub.
      'amazon.shop': 'ask',
      'amazon.wishPick': 'ask',
      'amazon.wishDrop': 'ask',
      // The one gate (#1019): never automatable, and its risk keeps Silas from offering auto.
      'amazon.basketConfirm': 'ask',
    },
    // Ships off, as every nudge does; the owner turns it on (#1039). server/prices.ts starts it
    // when the Buy Again page shows a rise worth amazon.priceMoved (bought twice in a year, 15%
    // over the last price paid), at most once a day.
    nudges: [
      {
        name: 'amazon.priceRose',
        title: 'Something you buy costs more',
        description:
          'A quiet message when something bought twice in a year costs 15% more than last paid.',
        text: 'Something you buy often costs more on Amazon today than you last paid. The Amazon portal’s Prices list says what and by how much.',
        ladder: [{ kind: 'message', afterMinutes: 0, silent: true }],
      },
    ],
  }),
})
