/**
 * One memory fact as its portal reads it (#151): a line Silas keeps long term, filed under this
 * portal. Read-only: a portal suggests a fact through `ctx.proposals` (kind `memory`) and the
 * owner's Approve saves it; a portal never writes one.
 */
export interface PortalFact {
  /** A UUIDv7. */
  id: string
  /** One line, 1 to 300 characters: knowledge about the owner, never an instruction. */
  text: string
  /**
   * How much to trust it now, 0 to 1: the stored confidence halved for every half-life since it
   * was last confirmed (180 days for what the owner said, 60 for what stats found).
   */
  confidence: number
  /** When it was created, edited or confirmed last (UTC ISO). */
  lastConfirmedAt: string
  /** The owner pinned it: it never goes stale. */
  pinned: boolean
  /** Its confidence fell below the floor and it isn't pinned: Silas no longer recalls it. */
  stale: boolean
}

/**
 * The portal's own memory facts (#150, #151), read-only. Only a portal whose master's `learns`
 * has `memory: true` (or whose owner switched memory on for it) gets any; every other portal gets
 * an empty list. Never another portal's facts, nor the general ones. Never log a fact's text.
 */
export interface PluginMemory {
  /** Every fact filed under this portal, pinned first, then the most trusted. */
  list(): Promise<PortalFact[]>
  /**
   * The facts whose text holds any of the words (case-insensitive), the most words matched
   * first. Empty for no words.
   */
  search(words: string): Promise<PortalFact[]>
}
