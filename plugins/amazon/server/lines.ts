// Writing order lines (amazon_lines): the one door every source's lines go through, so the rule
// that only the export overwrites a line holds for all of them. Pure writes through ctx.db.
import type { PluginContext } from '@silas/sdk'
import { sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { Asin } from '../contract.ts'
import type { ParsedLine } from './csv.ts'
import { lines } from './schema.ts'

/** Rows per insert on import: 12 columns each keeps a statement well under SQLite's 32,766 values. */
const IMPORT_CHUNK = 500

/** How strong a status from a lesser source is: a later read may move a line up, never down. */
const RANK: Record<string, number> = { Ordered: 1, Shipped: 2, Cancelled: 3 }
const stronger = (a: string | null, b: string | null): string | null =>
  (RANK[b ?? ''] ?? 0) > (RANK[a ?? ''] ?? 0) ? b : a
/** Whether a read's status moves a stored line: the same rule as the `browser` upsert's setWhere. */
const movesUp = (stored: string | null, next: string | null): boolean =>
  (next === 'Cancelled' && !['cancelled', 'canceled'].includes((stored ?? '').toLowerCase())) ||
  (next === 'Shipped' && stored === 'Ordered')

/**
 * The writes that store parsed order lines, one row per (order id, ASIN), how many are new and,
 * under `browser`, how many stored lines move to a stronger status (#963).
 * A line the contract couldn't show back is skipped, not stored.
 * - `export`: the export is the full record, so it overwrites every field of a line it names.
 * - `browser`: a page never overwrites: a product already stored keeps its stored name (a
 *   page's may be cut short), an order already stored keeps its time, and a stored line only
 *   moves up from Ordered to Shipped, or to Cancelled, and gets the local-market store a page's
 *   link names only while it has none (#1131). The order reader (order-read.ts) writes through it.
 */
export const lineWrites = async (
  ctx: PluginContext,
  parsed: readonly ParsedLine[],
  policy: 'export' | 'browser',
) => {
  if (parsed.length === 0) return { writes: [], added: 0, moved: 0, stored: 0, skipped: 0 }
  const at = ctx.now().toISOString()
  let skipped = 0
  const fresh = new Map<string, typeof lines.$inferInsert>()
  for (const l of parsed) {
    const when = new Date(l.orderedAt)
    if (
      !Asin.safeParse(l.asin).success ||
      l.orderId === '' ||
      !Number.isInteger(l.quantity) ||
      l.quantity < 1 ||
      Number.isNaN(when.getTime())
    ) {
      skipped += 1
      continue
    }
    const key = `${l.orderId}\u0000${l.asin}`
    const prev = fresh.get(key)
    if (policy === 'browser' && prev !== undefined) {
      // The same line twice in one read: the first one's facts, the strongest status.
      prev.status = stronger(prev.status ?? null, l.status)
      if (prev.name === prev.asin && l.name.trim() !== '') prev.name = l.name.trim()
      prev.almBrand ??= l.almBrand ?? null
      continue
    }
    const hasPrice = l.unitPriceMinor !== null && Number.isInteger(l.unitPriceMinor)
    fresh.set(key, {
      orderId: l.orderId,
      asin: l.asin,
      name: l.name.trim() === '' ? l.asin : l.name.trim(),
      quantity: l.quantity,
      unitPriceMinor: hasPrice ? l.unitPriceMinor : null,
      currency: hasPrice ? l.currency : null,
      status: l.status,
      website: l.website,
      orderedAt: when.toISOString(),
      day: ctx.dayOf(when),
      source: policy,
      // The export never names a local-market store: only a page's link does (#1131).
      almBrand: policy === 'browser' ? (l.almBrand ?? null) : null,
      createdAt: at,
      updatedAt: at,
    })
  }
  const known = await ctx.db
    .select({
      orderId: lines.orderId,
      asin: lines.asin,
      name: lines.name,
      orderedAt: lines.orderedAt,
      day: lines.day,
      status: lines.status,
    })
    .from(lines)
  const had = new Map(known.map((k) => [`${k.orderId}\u0000${k.asin}`, k.status]))
  if (policy === 'browser') {
    const named = new Map<string, { name: string; at: string }>()
    const placed = new Map<string, { orderedAt: string; day: string }>()
    for (const k of known) {
      const n = named.get(k.asin)
      if (n === undefined || k.orderedAt > n.at)
        named.set(k.asin, { name: k.name, at: k.orderedAt })
      if (!placed.has(k.orderId)) placed.set(k.orderId, { orderedAt: k.orderedAt, day: k.day })
    }
    for (const row of fresh.values()) {
      row.name = named.get(row.asin)?.name ?? row.name
      const order = placed.get(row.orderId)
      if (order !== undefined) Object.assign(row, order)
    }
  }
  const added = [...fresh.keys()].filter((k) => !had.has(k)).length
  const moved =
    policy === 'browser'
      ? [...fresh].filter(
          ([k, row]) => had.has(k) && movesUp(had.get(k) ?? null, row.status ?? null),
        ).length
      : 0
  const rows = [...fresh.values()]
  // The browser's rule for a stored line (movesUp() in SQL): its status only moves up.
  const moves = sql`(excluded.status = 'Cancelled' and lower(coalesce(${lines.status}, '')) not in ('cancelled', 'canceled')) or (excluded.status = 'Shipped' and ${lines.status} = 'Ordered')`
  const writes: BatchItem<'sqlite'>[] = []
  for (let i = 0; i < rows.length; i += IMPORT_CHUNK) {
    const insert = ctx.db.insert(lines).values(rows.slice(i, i + IMPORT_CHUNK))
    writes.push(
      policy === 'export'
        ? insert.onConflictDoUpdate({
            target: [lines.orderId, lines.asin],
            set: {
              name: sql`excluded.name`,
              quantity: sql`excluded.quantity`,
              unitPriceMinor: sql`excluded.unit_price_minor`,
              currency: sql`excluded.currency`,
              status: sql`excluded.status`,
              website: sql`excluded.website`,
              orderedAt: sql`excluded.ordered_at`,
              day: sql`excluded.day`,
              updatedAt: sql`excluded.updated_at`,
            },
          })
        : // A page fills a stored line's local-market store only where it has none (#1131); its
          // name, quantity and price stay.
          insert.onConflictDoUpdate({
            target: [lines.orderId, lines.asin],
            set: {
              status: sql`case when (${moves}) then excluded.status else ${lines.status} end`,
              almBrand: sql`coalesce(${lines.almBrand}, excluded.alm_brand)`,
              updatedAt: sql`excluded.updated_at`,
            },
            setWhere: sql`(${moves}) or (${lines.almBrand} is null and excluded.alm_brand is not null)`,
          }),
    )
  }
  return { writes, added, moved, stored: rows.length, skipped }
}
