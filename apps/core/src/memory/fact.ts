// What a memory fact is (#150, ADR-0076), in one place: its row, the fact as every reader gets it,
// the rules the store enforces, how a fact ages and the class policy seam. #152 (the hub and
// Telegram) and #153 (recall) import from here; nothing here touches the database.
import type { PortalFact } from '@silas/sdk'
import { MEMORY_CLASSES, MEMORY_SOURCES, type memoryFacts } from '../db/schema/core.ts'

export { MEMORY_CLASSES, MEMORY_SOURCES }

/** `owner` (the hub), `chat` ("remember …"), `nudge-stats` (#154) or `weekly-review` (#110). */
export type MemorySource = (typeof MEMORY_SOURCES)[number]
/** The sensitivity classes a fact may have (#112). `secret` is refused, never stored. */
export type MemoryClass = (typeof MEMORY_CLASSES)[number]

/** A fact filed under no portal. Reserved as a plugin id, so no portal can take it. */
export const GENERAL = 'general'

/** The numbers #150 decides, in one place. */
export const MEMORY_RULES = {
  /** A fact is one line of 1 to this many characters. */
  maxText: 300,
  /** Facts kept at most, pinned ones included. */
  maxFacts: 1000,
  /** Pinned facts at most. */
  maxPinned: 30,
  /** What a fact from the owner or a chat starts at. */
  ownerConfidence: 1,
  /** A stats fact (nudge stats, the weekly review) starts at its stats' strength, in this range. */
  statsConfidence: { min: 0.5, max: 0.9 },
  /** Days until a fact's confidence halves, by its source. */
  halfLifeDays: { owner: 180, chat: 180, 'nudge-stats': 60, 'weekly-review': 60 },
  /** Below this effective confidence an unpinned fact is stale: kept, shown, never recalled. */
  staleBelow: 0.25,
} as const satisfies {
  halfLifeDays: Record<MemorySource, number>
  [rule: string]: unknown
}

/** A fact as stored. */
export type FactRow = typeof memoryFacts.$inferSelect

/** A fact as every reader gets it: the row, with how far it has aged now. Never stored. */
export interface MemoryFact extends FactRow {
  /** `confidence` × 0.5^(days since last confirmed ÷ the source's half-life). */
  effectiveConfidence: number
  /** Not pinned, and its effective confidence is below `MEMORY_RULES.staleBelow`. */
  stale: boolean
}

const DAY_MS = 24 * 60 * 60_000

/** A row's effective confidence and stale state at `now`. A clock behind the row ages nothing. */
export function aged(row: FactRow, now: Date): MemoryFact {
  const days = Math.max(0, (now.getTime() - Date.parse(row.lastConfirmedAt)) / DAY_MS)
  const effectiveConfidence = row.confidence * 0.5 ** (days / MEMORY_RULES.halfLifeDays[row.source])
  return {
    ...row,
    effectiveConfidence,
    stale: !row.pinned && effectiveConfidence < MEMORY_RULES.staleBelow,
  }
}

/** A fact as its own portal reads it through ctx.memory: no class, source or proposal. */
export const portalFact = (f: MemoryFact): PortalFact => ({
  id: f.id,
  text: f.text,
  confidence: f.effectiveConfidence,
  lastConfirmedAt: f.lastConfirmedAt,
  pinned: f.pinned,
  stale: f.stale,
})

/** Where a fact may be sent (#112): Silas's AI calls, Telegram, the screens and MCP. */
export const MEMORY_DESTINATIONS = ['ai', 'telegram', 'screen', 'mcp'] as const
export type MemoryDestination = (typeof MEMORY_DESTINATIONS)[number]

/**
 * Whether a fact of a class may go to a destination. #112 decides the real one; until then every
 * class may go everywhere (`everyClassEverywhere`). The store takes one when made, and `list` and
 * `search` filter by it when asked for a destination.
 */
export type MemoryPolicy = (sensitivity: MemoryClass, to: MemoryDestination) => boolean
export const everyClassEverywhere: MemoryPolicy = () => true

/**
 * The class a portal's facts default to. #106 will answer from the catalog (the most sensitive
 * class the portal's data has); until then every portal's facts default to `general`.
 */
export type ClassOfPortal = (portal: string) => MemoryClass
export const generalForEveryPortal: ClassOfPortal = () => 'general'

/** Why the store refused: the code a door maps to a status, and a message with no fact text. */
export const MEMORY_ERRORS = [
  'invalid_fact',
  'secret',
  'unknown_portal',
  'too_many_facts',
  'too_many_pinned',
  'unknown_fact',
] as const
export type MemoryErrorCode = (typeof MEMORY_ERRORS)[number]

export class MemoryError extends Error {
  override name = 'MemoryError'
  readonly code: MemoryErrorCode
  constructor(code: MemoryErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

/** Everything `export` answers: every fact with all its stored fields. */
export interface MemoryExport {
  exportedAt: string
  count: number
  facts: FactRow[]
}
