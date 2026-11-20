// What the owner buys on Amazon (habits lane), read from the Amazon portal through core only
// (ADR-0026): ctx.call on its actions, parsed with schemas of our own. The manifest lists the
// Amazon actions in `uses` once the Amazon portal is on main; until then ctx.call refuses, and
// the sync answers that Amazon is not linked.
import type { PluginContext } from '@silas/sdk'
import { eq, max } from 'drizzle-orm'
import { z } from 'zod'
import { purchaseNoted } from '../contract.ts'
import { purchases } from './schema.ts'
import { knownRefs, notePurchase } from './staples.ts'

/** The most order lines one sync reads. */
const LIMIT = 200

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
/** Both spellings, as the Amazon portal reads them. */
const CANCELLED: ReadonlySet<string> = new Set(['cancelled', 'canceled'])
const Orders = z.object({ lines: z.array(z.unknown()) })

/**
 * The day to read from: the newest day an Amazon purchase was noted. That day itself, not the
 * next: an order placed later on the day of the last sync would otherwise be missed for good, and
 * a line read twice is skipped by its ref.
 */
async function sinceDay(ctx: PluginContext): Promise<string | null> {
  const [row] = await ctx.db
    .select({ day: max(purchases.day) })
    .from(purchases)
    .where(eq(purchases.source, 'amazon'))
  return row?.day ?? null
}

/** Notes Amazon order lines as purchases; idempotent by order id and product id. */
export const syncAmazon = async (
  ctx: PluginContext,
): Promise<{ added: number; linked: boolean }> => {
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
    return { added: 0, linked: false }
  }
  const orders = Orders.safeParse(out)
  if (!orders.success) {
    ctx.log.warn({ issues: orders.error.issues.length }, 'amazon orders unreadable')
    return { added: 0, linked: true }
  }

  const lines: z.infer<typeof OrderLine>[] = []
  let unreadable = 0
  for (const raw of orders.data.lines) {
    const line = OrderLine.safeParse(raw)
    if (line.success) lines.push(line.data)
    else unreadable++
  }
  const live = lines.filter((l) => !CANCELLED.has((l.status ?? '').trim().toLowerCase()))
  const refOf = (l: z.infer<typeof OrderLine>): string => `${l.orderId}:${l.asin}`
  const known = await knownRefs(live.map(refOf), ctx)

  let added = 0
  for (const line of live) {
    const ref = refOf(line)
    if (known.has(ref)) continue
    known.add(ref)
    const item = await notePurchase(
      {
        name: line.name,
        asin: line.asin,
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
    { read: orders.data.lines.length, added, cancelled: lines.length - live.length, unreadable },
    'amazon synced',
  )
  return { added, linked: true }
}
