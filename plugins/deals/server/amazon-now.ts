// Amazon's price now (#1020), heard from the Amazon portal through core only (ADR-0026): its
// amazon.priceMoved event sets the price on the matching item, and the alert deals.amazonDrop
// (off until the owner turns it on) sends the day's drops in one message, at most one a day.
// Its "Add to the cart" button calls amazon.basketAdd through `uses`, in the owner's own chain:
// nothing goes in a cart, and nothing is hunted, because of a price move alone. Logs hold ids and
// counts only.
import {
  defineAlert,
  type AlertAnswer,
  type AlertDef,
  type AlertPress,
  type ListenerEvent,
  type PluginContext,
} from '@silas/sdk'
import { randomUUIDv7 } from 'node:crypto'
import { and, eq, inArray, isNotNull, lt } from 'drizzle-orm'
import { z } from 'zod'
import { formatMoney } from './money.ts'
import { amazonPrices, items } from './schema.ts'
import { emitUpdated } from './store.ts'

/** amazon.priceMoved as this portal reads it: our own schema, never the Amazon contract. */
const PriceMoved = z.object({
  asin: z.string().regex(/^[A-Z0-9]{10}$/),
  nowMinor: z.int(),
  currency: z.string().length(3),
  pct: z.int(),
  direction: z.enum(['down', 'up']),
  at: z.iso.datetime({ offset: true }),
})

/** The least drop, in percent, the message counts: Amazon's own threshold for a move down. */
const DROP_PCT = 10
/** The day's message waits until no move came in for this long, so one read is one message. */
export const SETTLE_MS = 5 * 60_000
/** The most drops one message names. */
const MAX_DROPS = 10

/** Notes Amazon's price now on the items with that product; answers how many it changed. */
export async function notePriceMoved(event: ListenerEvent, ctx: PluginContext): Promise<number> {
  const read = PriceMoved.safeParse(event.payload)
  if (!read.success) {
    ctx.log.warn({ issues: read.error.issues.length }, 'amazon price unreadable')
    return 0
  }
  const p = read.data
  const changed = await ctx.db.select({ id: items.id }).from(items).where(eq(items.asin, p.asin))
  const [first, ...rest] = changed
  if (first === undefined) {
    ctx.log.info({ items: 0, direction: p.direction }, 'amazon price noted')
    return 0
  }
  const iso = ctx.now().toISOString()
  const seenAt = new Date(p.at)
  // The day's price too (#1168), the last move of the owner's day, for buy now or wait.
  const dayRow = (itemId: string) =>
    ctx.db
      .insert(amazonPrices)
      .values({
        id: randomUUIDv7(),
        itemId,
        day: ctx.dayOf(seenAt),
        priceMinor: p.nowMinor,
        currency: p.currency,
        seenAt: seenAt.toISOString(),
        createdAt: iso,
        updatedAt: iso,
      })
      .onConflictDoUpdate({
        target: [amazonPrices.itemId, amazonPrices.day],
        set: {
          priceMinor: p.nowMinor,
          currency: p.currency,
          seenAt: seenAt.toISOString(),
          updatedAt: iso,
        },
      })
  await ctx.db.batch([
    ctx.db
      .update(items)
      .set({
        amazonNowMinor: p.nowMinor,
        amazonNowCurrency: p.currency,
        amazonNowAt: seenAt.toISOString(),
        amazonNowPct: p.pct,
        updatedAt: iso,
      })
      .where(eq(items.asin, p.asin)),
    dayRow(first.id),
    ...rest.map((r) => dayRow(r.id)),
  ])
  ctx.log.info({ items: changed.length, direction: p.direction }, 'amazon price noted')
  if (changed.length > 0) await emitUpdated(ctx)
  return changed.length
}

/** The message for the day's drops: one line each, and the two buttons. */
export function dropsMessage(
  drops: readonly { name: string; pct: number; minor: number; currency: string }[],
) {
  const shown = drops.slice(0, MAX_DROPS)
  const more = drops.length - shown.length
  return {
    text: [
      '**Deals:** cheaper on Amazon today',
      ...shown.map(
        (d) =>
          `- ${d.name} is ${String(-d.pct)}% cheaper on Amazon today: ${formatMoney({ minor: d.minor, currency: d.currency })}`,
      ),
      ...(more > 0 ? [`- and ${String(more)} more`] : []),
    ].join('\n'),
    buttons: [
      [
        { text: 'Add to the cart', id: 'add' },
        { text: 'Not now', id: 'later' },
      ],
    ],
  }
}

/**
 * Sends the day's Amazon drops in one message once the day's moves have settled (the minute
 * job). At most one message a day: a drop heard after it waits for tomorrow's. Answers whether
 * it raised the alert.
 */
export async function tellAmazonDrops(ctx: PluginContext): Promise<boolean> {
  const rows = await ctx.db
    .select()
    .from(items)
    .where(and(isNotNull(items.amazonNowAt), lt(items.amazonNowPct, 0)))
  if (rows.length === 0) return false
  const today = ctx.dayOf()
  const onToday = (at: string | null) => at !== null && ctx.dayOf(new Date(at)) === today
  if (rows.some((r) => onToday(r.amazonToldAt))) return false
  const drops = rows.filter(
    (r) =>
      onToday(r.amazonNowAt) &&
      (r.amazonNowPct ?? 0) <= -DROP_PCT &&
      r.amazonNowMinor !== null &&
      r.amazonNowCurrency !== null &&
      (r.amazonToldAt === null || (r.amazonNowAt ?? '') > r.amazonToldAt),
  )
  if (drops.length === 0) return false
  const newest = Math.max(...drops.map((r) => Date.parse(r.amazonNowAt ?? '')))
  if (ctx.now().getTime() - newest < SETTLE_MS) return false
  const status = await ctx.alerts.raise(
    amazonDrop,
    today,
    dropsMessage(
      drops.map((r) => ({
        name: r.name,
        pct: r.amazonNowPct ?? 0,
        minor: r.amazonNowMinor ?? 0,
        currency: r.amazonNowCurrency ?? 'USD',
      })),
    ),
  )
  // Telegram refusing it records nothing, so the next minute tries again; anything else (sent,
  // off, no Telegram) marks the day told, so the minute job doesn't ask every minute.
  if (status === 'failed') return false
  await ctx.db
    .update(items)
    .set({ amazonToldAt: ctx.now().toISOString() })
    .where(
      inArray(
        items.id,
        drops.map((r) => r.id),
      ),
    )
  ctx.log.info({ drops: drops.length, status }, 'amazon drops told')
  return status === 'sent'
}

/** A press on the day's message: Add to the cart is the owner's own chain, so its write may run. */
async function press({ key, button }: AlertPress, ctx: PluginContext): Promise<AlertAnswer> {
  if (button !== 'add') return { text: 'Not now.', resolve: true }
  const told = (
    await ctx.db
      .select({ asin: items.asin, toldAt: items.amazonToldAt })
      .from(items)
      .where(and(isNotNull(items.amazonToldAt), isNotNull(items.asin), lt(items.amazonNowPct, 0)))
  ).filter((r) => r.toldAt !== null && ctx.dayOf(new Date(r.toldAt)) === key)
  const asins = [...new Set(told.map((r) => r.asin).filter((a): a is string => a !== null))]
  if (asins.length === 0) return { text: 'Those drops are gone.', resolve: true }
  try {
    await ctx.call('amazon.basketAdd', {
      items: asins.map((asin) => ({ query: asin, quantity: 1 })),
    })
  } catch (err) {
    const code = err instanceof Error && 'code' in err ? String(err.code) : 'refused'
    ctx.log.warn({ code }, 'amazon basket refused')
    return { text: "The Amazon portal didn't take them; try from its cart.", resolve: true }
  }
  return {
    text: `Added ${String(asins.length)} to the Amazon cart: confirm it there.`,
    resolve: true,
  }
}

export const amazonDrop: AlertDef = defineAlert({
  name: 'deals.amazonDrop',
  title: 'Cheaper on Amazon today',
  description:
    "Sent at most once a day when Amazon's price of things you buy there dropped, with every drop of the day and Add to the cart. Off until you turn it on.",
  defaultOn: false,
  onButton: press,
})
