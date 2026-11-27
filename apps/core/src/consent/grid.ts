// Consent by sensitivity class (#112): the owner's grid of the data catalog's classes (#106)
// against the places data leaves the hub PC for, and the one rule every reader asks. Data and pure
// functions only: the store keeps the grid (store.ts), and consent.ts answers for portals, tools
// and the turn in hand.
//
// The destinations are the ones that exist today: the AI (every model call), Telegram (the one
// chat door, which rests on Telegram's servers, ADR-0022) and the export folders (ADR-0013). The
// hub PC's own screens are never limited, and MCP (ADR-0064, no door yet) carries `general` only.
// `secret` goes nowhere: it is not a cell, and no stored value or request can make it one.
import { DATA_CLASSES, type DataClass } from '@silas/sdk'

/** The classes the owner sets: every class but `secret`, least to most sensitive. */
export type ConsentClass = Exclude<DataClass, 'secret'>
export const CONSENT_CLASSES: readonly ConsentClass[] = DATA_CLASSES.filter(
  (c): c is ConsentClass => c !== 'secret',
)

/** Where data may go, as the grid's columns: the model, the Telegram door, the export folders. */
export const CONSENT_DESTINATIONS = ['ai', 'telegram', 'exports'] as const
export type ConsentDestination = (typeof CONSENT_DESTINATIONS)[number]

/** What the policy answers for besides the grid: the hub PC's screens and MCP (memory's seam). */
export type PolicyDestination = ConsentDestination | 'screen' | 'mcp'

/** One yes or no per class and destination. */
export type ConsentGrid = Readonly<
  Record<ConsentClass, Readonly<Record<ConsentDestination, boolean>>>
>

export const isConsentClass = (v: unknown): v is ConsentClass =>
  typeof v === 'string' && (CONSENT_CLASSES as readonly string[]).includes(v)

export const isConsentDestination = (v: unknown): v is ConsentDestination =>
  typeof v === 'string' && (CONSENT_DESTINATIONS as readonly string[]).includes(v)

/**
 * A fresh home's grid: today's behaviour (ADR-0022, "what a door carries today, it keeps"). Every
 * cell starts on, as data flows today: finance to Telegram too, where Amazon's orders already go.
 * The owner turns a cell off; turning one back on needs the owner's confirm (the route's).
 */
export const DEFAULT_GRID: ConsentGrid = Object.freeze(
  Object.fromEntries(
    CONSENT_CLASSES.map((c) => [
      c,
      Object.freeze(
        Object.fromEntries(CONSENT_DESTINATIONS.map((d) => [d, true])) as Record<
          ConsentDestination,
          boolean
        >,
      ),
    ]),
  ) as Record<ConsentClass, Record<ConsentDestination, boolean>>,
)

/** A grid as a plain object anyone may change: the stored shape and the route's. */
export const copyGrid = (
  grid: ConsentGrid,
): Record<ConsentClass, Record<ConsentDestination, boolean>> =>
  Object.fromEntries(CONSENT_CLASSES.map((c) => [c, { ...grid[c] }])) as Record<
    ConsentClass,
    Record<ConsentDestination, boolean>
  >

/**
 * The grid a stored value means, cell by cell: each cell that is a boolean, the default for each
 * that isn't (or is missing). A `secret` row or an unknown class or destination is ignored.
 */
export function readGrid(saved: unknown): ConsentGrid {
  const grid = copyGrid(DEFAULT_GRID)
  if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) return grid
  const rows = saved as Record<string, unknown>
  for (const c of CONSENT_CLASSES) {
    if (!Object.hasOwn(rows, c)) continue
    const row = rows[c]
    if (typeof row !== 'object' || row === null || Array.isArray(row)) continue
    const cells = row as Record<string, unknown>
    for (const d of CONSENT_DESTINATIONS) {
      const cell = Object.hasOwn(cells, d) ? cells[d] : undefined
      if (typeof cell === 'boolean') grid[c][d] = cell
    }
  }
  return grid
}

/**
 * Whether data of class `cls` may go to `to` under `grid`. `secret`, a class or destination that
 * isn't one, and anything not a string are never allowed; the hub PC's screens always are; MCP
 * takes `general` only (ADR-0022), until it is a door with cells of its own.
 */
export function gridAllows(grid: ConsentGrid, cls: unknown, to: unknown): boolean {
  if (!isConsentClass(cls)) return false
  if (to === 'screen') return true
  if (to === 'mcp') return cls === 'general'
  return isConsentDestination(to) && grid[cls][to]
}
