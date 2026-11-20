// To-do on the server: its actions, events and jobs. Everything a plugin uses comes from ctx:
// ctx.now(), ctx.owner(), ctx.dayOf(), ctx.emit(), ctx.ai, ctx.db and ctx.log. Database calls are
// awaited (`await ctx.db.select()...`); writes that must land together go in ctx.db.batch([...]).
import {
  defineCommand,
  defineJob,
  definePlugin,
  implement,
  READY,
  type CommandReply,
  type PluginContext,
  type PortalStatus,
} from '@silas/sdk'
import { eq, sql } from 'drizzle-orm'
import { add, added, status, updated } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { reminder } from './alerts.ts'
import { days } from './schema.ts'

const summary = async (ctx: PluginContext) => {
  const [today] = await ctx.db
    .select({ count: days.count })
    .from(days)
    .where(eq(days.day, ctx.dayOf()))
  return { message: `Today: ${String(today?.count ?? 0)}`, at: ctx.now().toISOString() }
}

/** The portal master's daily line (ADR-0025): deterministic, from its own table only. */
const dailyLine = async (day: string, ctx: PluginContext) => {
  const [row] = await ctx.db.select({ count: days.count }).from(days).where(eq(days.day, day))
  return row === undefined ? null : `Counted ${String(row.count)}.`
}

/**
 * The portal's state (#206), which `cli doctor`, the hub and Silas read: `READY`;
 * `needsSetup(step)` with the one step the owner takes, such as storing a key with
 * `cli secrets set todo.<name>` (Silas then gets none of its tools); or `failing(cause)`.
 * Derive it from what the portal stored (its secrets, its tables, its last job), never the
 * network: core asks often, with a 1-second limit. Nothing to connect yet, so ready.
 */
const portalStatus = (): PortalStatus => READY

/** /todo's answer: the status, with a button that asks again. */
const reply = (message: string): CommandReply => ({
  text: `**To-do:** ${message}`,
  buttons: [[{ text: 'Refresh', command: '/todo' }]],
})

export default definePlugin({
  manifest,
  knows: { dailyLine },
  status: portalStatus,
  actions: [
    implement(status, (_input, ctx) => summary(ctx)),
    implement(add, async (_input, ctx) => {
      const at = ctx.now().toISOString()
      const day = ctx.dayOf()
      const [row] = await ctx.db
        .insert(days)
        .values({ day, count: 1, createdAt: at, updatedAt: at })
        .onConflictDoUpdate({
          target: days.day,
          set: { count: sql`${days.count} + 1`, updatedAt: at },
        })
        .returning({ count: days.count })
      const now = await summary(ctx)
      ctx.emit(updated, now)
      ctx.emit(added, { day, count: row?.count ?? 1, at })
      return now
    }),
  ],
  events: [updated, added],
  alerts: [reminder],
  jobs: [
    defineJob({
      name: 'todo.refresh',
      description: 'Sends todo.updated every 15 minutes.',
      schedule: '*/15 * * * *',
      catchUp: false,
      run: async (ctx) => {
        ctx.emit(updated, await summary(ctx))
      },
    }),
    defineJob({
      name: 'todo.remind',
      description: 'Sends the todo.reminder alert each evening hour from 6 to 10 pm.',
      schedule: '0 18-22 * * *',
      catchUp: false,
      run: async (ctx) => {
        // One alert a day (the key is the day): later runs answer "open" while it waits, send it
        // again once a Snooze has run out, and stay quiet after Done.
        await ctx.alerts.raise(reminder, ctx.dayOf(), {
          text: '🔔 **To-do**: a reminder for today.',
          buttons: [
            [
              { text: 'Snooze', id: 'snooze' },
              { text: 'Done', id: 'done' },
            ],
          ],
        })
      },
    }),
  ],
  commands: [
    defineCommand({
      command: 'todo',
      description: "To-do's status.",
      run: async (_arg, ctx) => reply((await summary(ctx)).message),
    }),
  ],
  migrations: new URL('../migrations/', import.meta.url),
})
