// Presence's Find My items (#1376, ADR-0084 decision 5). Each item keeps its last report, one raw
// row replaced by each newer one and ignored after a day, and its arrivals at and departures from
// the named places, derived rows kept 400 days. No track. One report is enough to move an item;
// a report less sure than the place's radius moves nothing, as a fix's doesn't. Events carry ids
// and a time; no answer, event or log line holds a coordinate or a label. The reports come from
// the network through the helper (#1377); the owner names the items.
import { randomUUIDv7 } from 'node:crypto'
import { ActionError, type PluginContext } from '@silas/sdk'
import { and, asc, desc, eq, gte } from 'drizzle-orm'
import { itemAtPlace, itemLeftPlace, updated, type Item, type Items } from '../contract.ts'
import { placeOf } from './places.ts'
import { itemChanges, itemReports, items } from './schema.ts'
import { isPaused, iso, placeList, RAW_KEEP_MS } from './store.ts'

/** Where an item was reported and when: a raw reading. */
export interface ItemReport {
  lat: number
  lon: number
  accuracyM: number | null
  at: string
}

const newestChange = async (ctx: PluginContext, itemId: string) => {
  const [last] = await ctx.db
    .select({ kind: itemChanges.kind, placeId: itemChanges.placeId, at: itemChanges.at })
    .from(itemChanges)
    .where(eq(itemChanges.itemId, itemId))
    .orderBy(desc(itemChanges.at), desc(itemChanges.createdAt), desc(itemChanges.id))
    .limit(1)
  return last ?? null
}

/** The item's last report, while it is under a day old. */
const lastReport = async (ctx: PluginContext, itemId: string) => {
  const [row] = await ctx.db
    .select({ reportedAt: itemReports.reportedAt })
    .from(itemReports)
    .where(
      and(
        eq(itemReports.itemId, itemId),
        gte(itemReports.reportedAt, iso(ctx.now().getTime() - RAW_KEEP_MS)),
      ),
    )
  return row ?? null
}

/**
 * Takes one report for an item. Dropped while paused (read again before the write), for an item
 * that isn't there, when it is no newer than the one kept, and when it is older than a day. The
 * report and the arrival or departure it makes land in one batch; the events follow, dated at
 * the report.
 */
export async function takeItemReport(
  ctx: PluginContext,
  itemId: string,
  report: ItemReport,
): Promise<{ kept: boolean; placeId: string | null }> {
  const none = { kept: false, placeId: null }
  if (await isPaused(ctx)) return none
  const now = ctx.now().getTime()
  const reportedMs = Math.min(Date.parse(report.at), now)
  if (!(now - reportedMs <= RAW_KEEP_MS)) return none
  const [item] = await ctx.db.select({ id: items.id }).from(items).where(eq(items.id, itemId))
  if (item === undefined) return none
  const prev = await lastReport(ctx, itemId)
  if (prev !== null && reportedMs <= Date.parse(prev.reportedAt)) return none
  const named = (await placeList(ctx)).places
  const q = placeOf(report, named)?.id ?? null
  const last = await newestChange(ctx, itemId)
  // A place deleted since is no longer one the item is at.
  const p = last?.kind === 'at' && named.some((pl) => pl.id === last.placeId) ? last.placeId : null
  const area = named.find((pl) => pl.id === (q ?? p))
  const sure = report.accuracyM === null || area === undefined || report.accuracyM <= area.radiusM
  const moved = q !== p && sure
  const at = iso(reportedMs)
  const written = iso(now)
  // Ids sorted, so a departure and an arrival at one time keep their order.
  const ids = [randomUUIDv7(), randomUUIDv7()].sort()
  const change = (kind: 'at' | 'left', placeId: string) =>
    ctx.db.insert(itemChanges).values({
      id: ids.shift() ?? randomUUIDv7(),
      itemId,
      kind,
      placeId,
      at,
      day: ctx.dayOf(new Date(reportedMs)),
      createdAt: written,
      updatedAt: written,
    })
  const row = {
    lat: report.lat,
    lon: report.lon,
    accuracyM: report.accuracyM,
    reportedAt: at,
    placeId: q,
    updatedAt: written,
  }
  // Read again just before the write: a report that comes while paused is dropped unread.
  if (await isPaused(ctx)) return none
  // The report and the change it makes land together, or neither does.
  await ctx.db.batch([
    ctx.db
      .insert(itemReports)
      .values({ id: randomUUIDv7(), itemId, ...row, createdAt: written })
      .onConflictDoUpdate({ target: itemReports.itemId, set: row }),
    ...(moved && p !== null ? [change('left', p)] : []),
    ...(moved && q !== null ? [change('at', q)] : []),
  ])
  // And before publishing: a paused portal publishes nothing new.
  if (!moved || (await isPaused(ctx))) return { kept: true, placeId: q }
  if (p !== null) ctx.emit(itemLeftPlace, { itemId, placeId: p, at })
  if (q !== null) ctx.emit(itemAtPlace, { itemId, placeId: q, at })
  ctx.emit(updated, { at: written })
  ctx.log.info({ entered: q !== null, left: p !== null }, 'presence item moved')
  return { kept: true, placeId: q }
}

/** `presence.items`: each item's label, last place change and report time; never a coordinate. */
export async function itemList(ctx: PluginContext, keyed: ReadonlySet<string>): Promise<Items> {
  const rows = await ctx.db
    .select({ id: items.id, label: items.label })
    .from(items)
    .orderBy(asc(items.label), asc(items.id))
  const list: Item[] = []
  for (const row of rows) {
    list.push({
      ...row,
      last: await newestChange(ctx, row.id),
      reportedAt: (await lastReport(ctx, row.id))?.reportedAt ?? null,
      hasKey: keyed.has(row.id),
    })
  }
  return { items: list }
}

const known = async (ctx: PluginContext, id: string) => {
  const [row] = await ctx.db.select({ id: items.id }).from(items).where(eq(items.id, id))
  if (row === undefined) throw new ActionError('unknown_item', 'No such item.', 404)
}

/** `presence.renameItem`: the owner's own name for an item. */
export async function renameItem(ctx: PluginContext, id: string, label: string): Promise<void> {
  await known(ctx, id)
  await ctx.db
    .update(items)
    .set({ label, updatedAt: ctx.now().toISOString() })
    .where(eq(items.id, id))
  ctx.log.info({ item: id }, 'presence item renamed')
}

/** `presence.removeItem`: the item's row, its last report and its arrivals and departures. */
export async function removeItem(ctx: PluginContext, id: string): Promise<void> {
  await known(ctx, id)
  await ctx.db.batch([
    ctx.db.delete(items).where(eq(items.id, id)),
    ctx.db.delete(itemReports).where(eq(itemReports.itemId, id)),
    ctx.db.delete(itemChanges).where(eq(itemChanges.itemId, id)),
  ])
  ctx.log.info({ item: id }, 'presence item removed')
}
