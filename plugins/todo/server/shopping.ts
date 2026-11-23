// The shopping list's rows (#980): things to buy, kept apart from the tasks. Nothing here touches
// todo_tasks or todo_sessions, so a line is never in the board's tasks, the rotation, patterns,
// the review, the history, the insights or the daily line. Every change emits todo.updated; a
// tick emits todo.itemBought (ids and numbers only). Logs carry ids and counts, never a name.
import { ActionError, type PluginContext } from '@silas/sdk'
import { and, asc, count, desc, eq, inArray } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { randomUUIDv7 } from 'node:crypto'
import {
  itemBought,
  MAX_SHOP_QUANTITY,
  SHOP_BOUGHT_SHOWN,
  type ShopItem,
  type Shopping,
} from '../contract.ts'
import { shopping } from './schema.ts'
import { changed } from './store.ts'

export type ShopRow = typeof shopping.$inferSelect
export type ShopSource = 'widget' | 'silas' | 'telegram'

/** Names compare in any case, with their spaces trimmed and collapsed: "Oat  Milk" is "oat milk". */
export const shopKey = (name: string): string =>
  name.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()

const clampQuantity = (n: number) => Math.min(Math.max(Math.trunc(n), 1), MAX_SHOP_QUANTITY)

const notFound = () =>
  new ActionError('not_found', 'No such line on the shopping list. Read it first.', 404)

export function toShopItem(row: ShopRow): ShopItem {
  return {
    id: row.id,
    name: row.name,
    quantity: clampQuantity(row.quantity),
    note: row.note,
    status: row.status === 'bought' ? 'bought' : row.status === 'removed' ? 'removed' : 'open',
    createdAt: row.createdAt,
    boughtAt: row.boughtAt,
  }
}

/** The open lines, oldest first. */
export async function openShopRows(ctx: PluginContext): Promise<ShopRow[]> {
  return await ctx.db
    .select()
    .from(shopping)
    .where(eq(shopping.status, 'open'))
    .orderBy(asc(shopping.createdAt), asc(shopping.id))
}

/** How many lines are still to buy (#1065). */
export async function openShopCount(ctx: PluginContext): Promise<number> {
  const [row] = await ctx.db
    .select({ n: count() })
    .from(shopping)
    .where(eq(shopping.status, 'open'))
  return row?.n ?? 0
}

/** The open lines, oldest first, and the last bought, newest first. */
export async function shoppingList(ctx: PluginContext): Promise<Shopping> {
  const [open, bought] = await Promise.all([
    openShopRows(ctx),
    ctx.db
      .select()
      .from(shopping)
      .where(eq(shopping.status, 'bought'))
      .orderBy(desc(shopping.boughtAt), desc(shopping.id))
      .limit(SHOP_BOUGHT_SHOWN),
  ])
  return { items: open.map(toShopItem), bought: bought.map(toShopItem) }
}

export interface NewShopLine {
  name: string
  quantity?: number | undefined
  note?: string | undefined
}

/**
 * Adds things to buy in one batch, in the order given. A name already open (in any case and
 * spacing) gets the quantity added to that line instead of a second one. Answers the lines added
 * or grown, each once, in the order first named.
 */
export async function addShopItems(
  ctx: PluginContext,
  list: readonly NewShopLine[],
  source: ShopSource,
): Promise<ShopRow[]> {
  const open = new Map<string, ShopRow>()
  for (const row of await openShopRows(ctx))
    if (!open.has(shopKey(row.name))) open.set(shopKey(row.name), row)
  const now = ctx.now().getTime()
  const at = new Date(now).toISOString()
  const added = new Map<string, ShopRow>()
  const grown = new Map<string, ShopRow>()
  const named: string[] = []
  for (const [i, line] of list.entries()) {
    const name = line.name.replace(/\s+/g, ' ').trim()
    if (name === '') throw new ActionError('blank_name', 'A thing to buy needs a name.')
    const key = shopKey(name)
    const quantity = clampQuantity(line.quantity ?? 1)
    const note = line.note?.trim() ?? ''
    const there = open.get(key)
    if (there !== undefined) {
      const row: ShopRow = {
        ...there,
        quantity: clampQuantity(there.quantity + quantity),
        note: there.note === '' ? note : there.note,
        updatedAt: at,
      }
      open.set(key, row)
      if (added.has(row.id)) added.set(row.id, row)
      else grown.set(row.id, row)
      if (!named.includes(row.id)) named.push(row.id)
      continue
    }
    const made = new Date(now + i).toISOString()
    const row: ShopRow = {
      id: randomUUIDv7(),
      name,
      quantity,
      note,
      status: 'open',
      source,
      createdAt: made,
      updatedAt: made,
      boughtAt: null,
    }
    open.set(key, row)
    added.set(row.id, row)
    named.push(row.id)
  }
  const writes: BatchItem<'sqlite'>[] = [
    ...[...added.values()].map((r) => ctx.db.insert(shopping).values(r)),
    ...[...grown.values()].map((r) =>
      ctx.db
        .update(shopping)
        .set({ quantity: r.quantity, note: r.note, updatedAt: r.updatedAt })
        .where(eq(shopping.id, r.id)),
    ),
  ]
  const [first, ...rest] = writes
  if (first === undefined) return []
  await ctx.db.batch([first, ...rest])
  ctx.log.info({ added: added.size, grown: grown.size, source }, 'shopping lines added')
  changed(ctx)
  const touched = new Map([...added, ...grown])
  return named.flatMap((id) => touched.get(id) ?? [])
}

export interface ShopRef {
  id?: string | undefined
  name?: string | undefined
}

async function rowById(ctx: PluginContext, id: string): Promise<ShopRow | undefined> {
  const [row] = await ctx.db.select().from(shopping).where(eq(shopping.id, id))
  return row
}

/** A line by id, or by name among the lines with one of these statuses (newest bought first). */
async function findRow(
  ctx: PluginContext,
  ref: ShopRef,
  statuses: readonly ('open' | 'bought')[],
): Promise<ShopRow | undefined> {
  if (ref.id !== undefined) return await rowById(ctx, ref.id)
  if (ref.name === undefined) {
    throw new ActionError('bad_request', 'Say which line: its id or its name.', 400)
  }
  const key = shopKey(ref.name)
  const rows = await ctx.db
    .select()
    .from(shopping)
    .where(inArray(shopping.status, [...statuses]))
    .orderBy(desc(shopping.boughtAt), asc(shopping.createdAt))
  return rows.find((r) => shopKey(r.name) === key)
}

/**
 * Ticks a line bought, or with `bought` false puts it back on the list. Ticking twice is ticking
 * once: todo.itemBought goes out only when the line was open. A line put back while the same name
 * is open again joins that line's quantity.
 */
export async function setBought(
  ctx: PluginContext,
  ref: ShopRef,
  bought: boolean,
): Promise<ShopRow> {
  const at = ctx.now().toISOString()
  if (bought) {
    const row = await findRow(ctx, ref, ['open'])
    if (row === undefined) throw notFound()
    if (row.status === 'bought') return row
    if (row.status !== 'open') throw notFound()
    const [saved] = await ctx.db
      .update(shopping)
      .set({ status: 'bought', boughtAt: at, updatedAt: at })
      .where(and(eq(shopping.id, row.id), eq(shopping.status, 'open')))
      .returning()
    // Ticked meanwhile by another press: that press sent the event.
    if (saved === undefined) return (await rowById(ctx, row.id)) ?? row
    ctx.emit(itemBought, { itemId: saved.id, quantity: clampQuantity(saved.quantity), at })
    ctx.log.info({ line: saved.id }, 'shopping line bought')
    changed(ctx)
    return saved
  }
  const row = await findRow(ctx, ref, ['bought'])
  if (row === undefined) throw notFound()
  if (row.status === 'open') return row
  // Only a bought line comes back: a removed one (perhaps joined into a twin) stays off.
  if (row.status !== 'bought') throw notFound()
  const key = shopKey(row.name)
  const twin = (await openShopRows(ctx)).find((r) => shopKey(r.name) === key)
  if (twin !== undefined) {
    await ctx.db.batch([
      ctx.db
        .update(shopping)
        .set({ status: 'removed', updatedAt: at })
        .where(eq(shopping.id, row.id)),
      ctx.db
        .update(shopping)
        .set({ quantity: clampQuantity(twin.quantity + row.quantity), updatedAt: at })
        .where(eq(shopping.id, twin.id)),
    ])
    ctx.log.info({ line: row.id, into: twin.id }, 'shopping line put back')
    changed(ctx)
    return (await rowById(ctx, twin.id)) ?? twin
  }
  const [saved] = await ctx.db
    .update(shopping)
    .set({ status: 'open', boughtAt: null, updatedAt: at })
    .where(eq(shopping.id, row.id))
    .returning()
  if (saved === undefined) throw notFound()
  ctx.log.info({ line: saved.id }, 'shopping line put back')
  changed(ctx)
  return saved
}

/** Takes a line off without buying it (an open one, or one from the Bought fold by id). */
export async function removeShopItem(ctx: PluginContext, ref: ShopRef): Promise<boolean> {
  const row = await findRow(ctx, ref, ['open'])
  if (row === undefined || row.status === 'removed') return false
  const at = ctx.now().toISOString()
  await ctx.db
    .update(shopping)
    .set({ status: 'removed', updatedAt: at })
    .where(eq(shopping.id, row.id))
  ctx.log.info({ line: row.id }, 'shopping line taken off')
  changed(ctx)
  return true
}
