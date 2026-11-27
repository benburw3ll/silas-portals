// ctx.memory for one portal (#151): its own facts, read-only. The portal's id is the context's,
// never the caller's to choose, so a portal never reads another's facts or the general ones. A
// portal whose memory is off (its master's `learns.memory`, or the owner's switch) reads none.
import type { PluginMemory } from '@silas/sdk'
import { portalFact } from './fact.ts'
import type { MemoryStore } from './store.ts'

export function portalMemory(
  deps: {
    store: Pick<MemoryStore, 'list' | 'search'>
    /** Whether the portal's memory is on now, read afresh each call. */
    learns: (portal: string) => Promise<boolean>
  },
  portal: string,
): PluginMemory {
  return {
    list: async () =>
      (await deps.learns(portal)) ? (await deps.store.list({ portal })).map(portalFact) : [],
    search: async (words) =>
      (await deps.learns(portal))
        ? (await deps.store.search(words, { portal })).map(portalFact)
        : [],
  }
}

/** ctx.memory where core keeps no memory: nothing to read. */
export const NO_MEMORY: PluginMemory = {
  list: () => Promise.resolve([]),
  search: () => Promise.resolve([]),
}
