// Hunts and offers in the tables (server lane): queueing, reading and saving what a hunt found.
import type { PluginContext } from '@silas/sdk'
import type { AskedVia, Baseline, Depth, Hunt, HuntStatus, Offer } from '../contract.ts'

const later = <T>(what: string): Promise<T> =>
  Promise.reject(new Error(`deals: ${what} is not built yet`))

/** What a new hunt needs. */
export interface QueueInput {
  query: string
  baseline: Baseline
  depth: Depth
  generics: boolean
  askedVia: AskedVia
  itemId?: string | null
}

/** Queues a hunt for the hunts job; answers it as stored. */
export const queueHunt = (_input: QueueInput, _ctx: PluginContext): Promise<Hunt> =>
  later('queueHunt')

/** One hunt with its offers, or the latest when id is undefined; null when there is none. */
export const getHunt = (_id: string | undefined, _ctx: PluginContext): Promise<Hunt | null> =>
  later('getHunt')

/** Hunts, newest first, filtered. */
export const listHunts = (
  _q: { query?: string | undefined; status?: HuntStatus | undefined; limit: number },
  _ctx: PluginContext,
): Promise<Hunt[]> => later('listHunts')

/** One offer by id, or null. */
export const getOffer = (_id: string, _ctx: PluginContext): Promise<Offer | null> =>
  later('getOffer')
