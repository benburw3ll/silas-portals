// The body's tabs (#1041): Shop, Orders, Buy again and Connection across the top once Set-up is
// done, one panel at a time, so the body fits the console's pane at its own width. A tab's count is
// quiet (what is in the cart, what is on the way); a wish waiting for a pick marks Shop amber, as
// it waits on the owner. The list is the shared `Tabs` (#1246): the chosen tab is violet-
// underlined and kept for the window under TAB_KEY; the arrow keys, Home and End move between
// tabs, as in the hue portal's studio.
export const TABS = ['shop', 'orders', 'buy', 'connection'] as const
export type Tab = (typeof TABS)[number]

export const TAB_WORDS: Record<Tab, string> = {
  shop: 'Shop',
  orders: 'Orders',
  buy: 'Buy again',
  connection: 'Connection',
}

/** Where the tab last chosen is kept. */
export const TAB_KEY = 'silas.amazon.tab'
