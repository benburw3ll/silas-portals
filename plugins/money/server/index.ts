// Money on the server (O10's first piece, ADR-0096): a Telegram message that is only a dollar
// amount is added to the owner's money site as cash in (cash-in.ts), with no AI. What was sent is
// kept in one table, for the widget, Undo and Try again. Nothing is read from the site.
import {
  definePlugin,
  failing,
  implement,
  needsSetup,
  NotSetUpError,
  READY,
  type PluginContext,
  type PortalStatus,
} from '@silas/sdk'
import { and, count, desc, eq, gte, lte, sum } from 'drizzle-orm'
import { dollars } from '../amount.ts'
import { cashAdded, recent, updated } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { cashInCommand } from './cash-in.ts'
import { cashIn } from './schema.ts'
import { connection, SETUP_STEP, type Fetch } from './site.ts'

const REFUSED =
  'The money site refused the stored connection. Store it again, then press Try again.'

/** What the portal sent from `from` to `to`, both owner days: how many, and their cents. */
async function sentIn(ctx: PluginContext, from: string, to: string) {
  const [row] = await ctx.db
    .select({ n: count(), cents: sum(cashIn.amountCents) })
    .from(cashIn)
    .where(and(eq(cashIn.state, 'sent'), gte(cashIn.day, from), lte(cashIn.day, to)))
  return { n: row?.n ?? 0, cents: Number(row?.cents ?? 0) }
}

/** "Cash in: $540.00 in 2." on a day something was sent; else null. */
async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  const { n, cents } = await sentIn(ctx, day, day)
  if (n === 0) return null
  return `Cash in: ${dollars(cents)}${n > 1 ? ` in ${String(n)}` : ''}.`
}

/** Needs its connection first; failing while the last amount touched was refused. */
async function portalStatus(ctx: PluginContext): Promise<PortalStatus> {
  if ((await connection(ctx)) === null) return needsSetup(SETUP_STEP)
  const [last] = await ctx.db
    .select({ state: cashIn.state, problem: cashIn.problem })
    .from(cashIn)
    .orderBy(desc(cashIn.updatedAt))
    .limit(1)
  return last?.state === 'waiting' && last.problem === 'refused' ? failing(REFUSED) : READY
}

export function moneyPlugin(opts: { fetch?: Fetch } = {}) {
  const http: Fetch = opts.fetch ?? ((input, init) => fetch(input, init))
  return definePlugin({
    manifest,
    knows: { dailyLine },
    status: portalStatus,
    actions: [
      implement(recent, async ({ limit }, ctx) => {
        if ((await connection(ctx)) === null) throw new NotSetUpError(SETUP_STEP)
        const today = ctx.dayOf()
        const rows = await ctx.db.select().from(cashIn).orderBy(desc(cashIn.id)).limit(limit)
        const month = await sentIn(ctx, `${today.slice(0, 7)}-01`, today)
        return {
          entries: rows.map((r) => ({
            id: r.id,
            cents: r.amountCents,
            day: r.day,
            state: r.state,
            at: r.createdAt,
          })),
          monthCents: month.cents,
          today,
        }
      }),
    ],
    events: [updated, cashAdded],
    commands: [cashInCommand(http)],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default moneyPlugin()
