// What the owner buys (habits lane): items, purchases, how often, and which watched items are due
// for a hunt. Learning is deterministic: no AI.
import type { PluginContext } from '@silas/sdk'
import type { Item, Money, Offer } from '../contract.ts'
import type { PurchaseInput } from './types.ts'

const todo = (what: string): never => {
  throw new Error(`deals: ${what} is not built yet`)
}
const later = <T>(what: string): Promise<T> =>
  Promise.reject(new Error(`deals: ${what} is not built yet`))

/** The matching key of a name: lowercased, sizes and punctuation dropped, plurals folded. */
export const itemKey = (_name: string): string => todo('itemKey')

/** The typical days between purchases, or null with fewer than two. */
export const cadence = (_boughtAts: readonly string[]): number | null => todo('cadence')

/** Notes a purchase on its item, adding the item when it is new. */
export const notePurchase = (_p: PurchaseInput, _ctx: PluginContext): Promise<Item> =>
  later('notePurchase')

/** The item that matches a name best, or null. */
export const findItem = (_name: string, _ctx: PluginContext): Promise<Item | null> =>
  later('findItem')

/** One item by id, or null. */
export const getItem = (_id: string, _ctx: PluginContext): Promise<Item | null> => later('getItem')

/** Starts or stops watching an item, adding it when it is new. */
export const setWatch = (
  _name: string,
  _fields: { price: Money | null; store: string | null; size: string | null; watch: boolean },
  _ctx: PluginContext,
): Promise<Item> => later('setWatch')

/** Items, most bought first, filtered. */
export const listItems = (
  _q: { query?: string | undefined; watching?: boolean | undefined; limit: number },
  _ctx: PluginContext,
): Promise<Item[]> => later('listItems')

/** How many items there are, and how many are watched. */
export const itemCounts = (_ctx: PluginContext): Promise<{ items: number; watching: number }> =>
  later('itemCounts')

/** Forgets an item and its purchases. */
export const forgetItem = (_id: string, _ctx: PluginContext): Promise<boolean> =>
  later('forgetItem')

/** Works out every item's cadence again; answers how many items it changed. */
export const relearn = (_ctx: PluginContext): Promise<number> => later('relearn')

/** Watched items due for a hunt: not hunted lately, the soonest to be bought first. */
export const dueForHunt = (_limit: number, _ctx: PluginContext): Promise<Item[]> =>
  later('dueForHunt')

/** Records that an item was hunted, and the best offer it got. */
export const markHunted = (
  _itemId: string,
  _best: Offer | null,
  _ctx: PluginContext,
): Promise<void> => later('markHunted')
