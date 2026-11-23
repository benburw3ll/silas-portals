// The portal's own small state (amazon_state): when the browser was last read, what Amazon wants
// from the owner, and the day's counters. Values are JSON; a value that doesn't read is no value.
import type { PluginContext } from '@silas/sdk'
import { eq, sql } from 'drizzle-orm'
import { state } from './schema.ts'

/** The keys, in one place. */
export const KEYS = {
  /** When a page was last read through the browser (an ISO time). */
  readAt: 'readAt',
  /** What Amazon wants from the owner before the next read, or nothing. */
  attention: 'attention',
  /** When the orders list was last read and understood (an ISO time), even with no order on it. */
  ordersAt: 'ordersAt',
  /**
   * The ids of the orders the list's first page showed at the last read: an order with no day to
   * come is on its way only while it is one of them (orders.ts, #1090).
   */
  listed: 'listed',
  /**
   * The walk back through older orders (#1038): the filter's name and value, the page reached,
   * and whether it ended (at the years asked for, or at the list's end).
   */
  history: 'history',
  /** The pages the walk asked the browser for on one of the owner's days: `{ day, pages }`. */
  historyDay: 'historyDay',
  /**
   * The held orders asked their own page of where they stand, and the owner's day each was last
   * asked (`{ <order id>: day }`): one its page did not settle waits a week (settle.ts, #1091).
   */
  settle: 'settle',
} as const

/** What the body and /amazon say when Amazon wants something from the owner. */
export const ATTENTION = {
  signIn: 'Sign in to Amazon in your browser',
  changed: 'Amazon changed its pages',
} as const
export type Attention = (typeof ATTENTION)[keyof typeof ATTENTION]
const ATTENTIONS: ReadonlySet<string> = new Set(Object.values(ATTENTION))

export async function getState(ctx: PluginContext, key: string): Promise<unknown> {
  const [row] = await ctx.db.select({ value: state.value }).from(state).where(eq(state.key, key))
  if (row === undefined) return null
  try {
    return JSON.parse(row.value) as unknown
  } catch {
    return null
  }
}

/** The write that sets a key, for a batch; `null` deletes it. */
export const stateWrite = (ctx: PluginContext, key: string, value: unknown) =>
  value === null
    ? ctx.db.delete(state).where(eq(state.key, key))
    : ctx.db
        .insert(state)
        .values({ key, value: JSON.stringify(value), updatedAt: ctx.now().toISOString() })
        .onConflictDoUpdate({
          target: state.key,
          set: { value: sql`excluded.value`, updatedAt: sql`excluded.updated_at` },
        })

export const setState = async (ctx: PluginContext, key: string, value: unknown): Promise<void> => {
  await stateWrite(ctx, key, value)
}

const timeOf = async (ctx: PluginContext, key: string): Promise<string | null> => {
  const v = await getState(ctx, key)
  return typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null
}

export const readAtOf = (ctx: PluginContext): Promise<string | null> => timeOf(ctx, KEYS.readAt)

/** When the orders list was last read, or null while it never was (#1031). */
export const ordersAtOf = (ctx: PluginContext): Promise<string | null> => timeOf(ctx, KEYS.ordersAt)

/** The orders the list's first page showed at the last read; none before the first such read. */
export const listedOf = async (ctx: PluginContext): Promise<string[]> => {
  const v = await getState(ctx, KEYS.listed)
  return Array.isArray(v)
    ? v.filter((id): id is string => typeof id === 'string').slice(0, 100)
    : []
}

export const attentionOf = async (ctx: PluginContext): Promise<Attention | null> => {
  const v = await getState(ctx, KEYS.attention)
  return typeof v === 'string' && ATTENTIONS.has(v) ? (v as Attention) : null
}
