// What the owner buys on Amazon (habits lane), read from the Amazon portal through core only
// (ADR-0026): ctx.call on its actions, parsed with schemas of our own. The manifest lists the
// Amazon actions in `uses` once the Amazon portal is on main; until then ctx.call refuses, and
// the sync answers that Amazon is not linked.
import type { PluginContext } from '@silas/sdk'
import { eq, max } from 'drizzle-orm'
import { z } from 'zod'
import { purchaseNoted } from '../contract.ts'
import { sizeOf } from './money.ts'
import { purchases } from './schema.ts'
import { dropPurchase, knownRefs, notePurchase } from './staples.ts'

/** The most order lines one sync reads. */
const LIMIT = 200
/**
 * How many days back every sync reads again. An order line can be cancelled after it was noted
 * (the next export, or a later read of the owner's browser, says Cancelled; ADR-0051), so the
 * lines of these days are read again and a cancelled one is taken back.
 */
const RECHECK_DAYS = 90
const DAY_MS = 86_400_000

/** One order line as amazon.orders answers it: our own reading, never the Amazon contract. */
const OrderLine = z.object({
  orderId: z.string().min(1),
  orderedAt: z.iso.datetime({ offset: true }),
  asin: z.string().min(1),
  name: z.string().min(1),
  quantity: z.int().min(1).catch(1),
  unitPrice: z
    .object({ minor: z.int(), currency: z.string().length(3) })
    .nullable()
    .catch(null),
  // Null when the export has no status column.
  status: z.string().nullable().catch(null),
})
type OrderLine = z.infer<typeof OrderLine>
/** Both spellings, as the Amazon portal reads them. */
const CANCELLED: ReadonlySet<string> = new Set(['cancelled', 'canceled'])
const Orders = z.object({ lines: z.array(z.unknown()) })

const isCancelled = (l: OrderLine): boolean => CANCELLED.has((l.status ?? '').trim().toLowerCase())
const refOf = (l: OrderLine): string => `${l.orderId}:${l.asin}`

/**
 * The day to read from: the newest day an Amazon purchase was noted, or the first day of the
 * recheck window when that is earlier. The newest day itself, not the next: an order placed later
 * on the day of the last sync would otherwise be missed for good, and a line read twice is
 * skipped by its ref. Null before any Amazon purchase is noted: then there is nothing to take
 * back, and the newest lines are read.
 */
async function sinceDay(ctx: PluginContext): Promise<string | null> {
  const [row] = await ctx.db
    .select({ day: max(purchases.day) })
    .from(purchases)
    .where(eq(purchases.source, 'amazon'))
  const newest = row?.day ?? null
  if (newest === null) return null
  const recheck = ctx.dayOf(new Date(ctx.now().getTime() - RECHECK_DAYS * DAY_MS))
  return newest < recheck ? newest : recheck
}

/**
 * Notes Amazon order lines as purchases, idempotent by order id and product id, and takes back
 * the ones noted before that are cancelled now.
 */
export const syncAmazon = async (
  ctx: PluginContext,
): Promise<{ added: number; removed: number; linked: boolean }> => {
  const since = await sinceDay(ctx)
  let out: unknown
  try {
    out = await ctx.call(
      'amazon.orders',
      since === null ? { limit: LIMIT } : { since, limit: LIMIT },
    )
  } catch (err) {
    // Not in `uses` yet, or the Amazon portal is off or not signed in: nothing to learn from.
    const code = err instanceof Error && 'code' in err ? String(err.code) : 'refused'
    ctx.log.debug({ code }, 'amazon not linked')
    return { added: 0, removed: 0, linked: false }
  }
  const orders = Orders.safeParse(out)
  if (!orders.success) {
    ctx.log.warn({ issues: orders.error.issues.length }, 'amazon orders unreadable')
    return { added: 0, removed: 0, linked: true }
  }

  const lines: OrderLine[] = []
  let unreadable = 0
  for (const raw of orders.data.lines) {
    const line = OrderLine.safeParse(raw)
    if (line.success) lines.push(line.data)
    else unreadable++
  }
  const known = await knownRefs(lines.map(refOf), ctx)
  const cancelled = lines.filter(isCancelled)

  // A line cancelled after it was noted: take the purchase back, so it no longer counts.
  let removed = 0
  for (const ref of new Set(cancelled.map(refOf))) {
    if (!known.has(ref)) continue
    known.delete(ref)
    if (await dropPurchase(ref, 'amazon', ctx)) removed++
  }

  let added = 0
  for (const line of lines) {
    if (isCancelled(line)) continue
    const ref = refOf(line)
    if (known.has(ref)) continue
    known.add(ref)
    const item = await notePurchase(
      {
        name: line.name,
        asin: line.asin,
        // The size its title gives, such as "5 lb" (#1162).
        size: sizeOf(line.name),
        store: 'Amazon',
        price: line.unitPrice,
        quantity: line.quantity,
        boughtAt: new Date(line.orderedAt).toISOString(),
        source: 'amazon',
        ref,
      },
      ctx,
    )
    ctx.emit(purchaseNoted, { itemId: item.id, at: ctx.now().toISOString() })
    added++
  }
  ctx.log.info(
    {
      read: orders.data.lines.length,
      added,
      removed,
      cancelled: cancelled.length,
      unreadable,
    },
    'amazon synced',
  )
  return { added, removed, linked: true }
}
