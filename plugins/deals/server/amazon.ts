// What the owner buys on Amazon (habits lane), read from the Amazon portal through core only
// (ADR-0026): ctx.call on its actions, parsed with schemas of our own. The manifest lists the
// Amazon actions in `uses` once the Amazon portal is on main; until then ctx.call refuses, and
// the sync answers that Amazon is not linked.
import type { PluginContext } from '@silas/sdk'

/** Notes Amazon order lines as purchases; idempotent by order id and product id. */
export const syncAmazon = (_ctx: PluginContext): Promise<{ added: number; linked: boolean }> =>
  Promise.reject(new Error('deals: syncAmazon is not built yet'))
