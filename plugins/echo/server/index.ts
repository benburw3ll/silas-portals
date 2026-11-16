// The Echo portal on the server (ADR-0034): the owner's switches and the actions the widget and
// Silas use. The Matter bridge, the portal's service, comes in the next part of #493; until then
// the bridge is "stopped" and the switches live in the table only. Logs carry switch ids, counts
// and times only: never a label.
import {
  ActionError,
  definePlugin,
  implement,
  needsSetup,
  type PluginContext,
  type PluginDef,
  type PortalStatus,
} from '@silas/sdk'
import { asc, eq } from 'drizzle-orm'
import { randomInt } from 'node:crypto'
import {
  addSwitch,
  MAX_SWITCHES,
  removeSwitch,
  setSwitch,
  status,
  switched,
  switches as listSwitches,
  updated,
  type Status,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { automations } from './automations.ts'
import { switches } from './schema.ts'

/** The one step until a controller paired (#206). */
export const PAIR_STEP =
  "Pair the bridge: press Pair in the Echo portal, then scan its code in the Echo's app."
const STOPPED_STEP = 'The Echo bridge is not running yet.'

/** One switch as the bridge and the actions see it. */
export interface SwitchRow {
  id: string
  label: string
  on: boolean
}

const ID_LETTERS = 'abcdefghijklmnopqrstuvwxyz'
const newId = () =>
  `sw-${Array.from({ length: 8 }, () => ID_LETTERS[randomInt(ID_LETTERS.length)]).join('')}`

const rows = (ctx: PluginContext): Promise<SwitchRow[]> =>
  ctx.db
    .select({ id: switches.id, label: switches.label, on: switches.on })
    .from(switches)
    .orderBy(asc(switches.createdAt), asc(switches.id))

const listOf = (all: readonly SwitchRow[]) => ({
  choices: all.map(({ id, label }) => ({ id, label })),
  on: Object.fromEntries(all.map(({ id, on }) => [id, on])),
})

const errorName = (err: unknown) => (err instanceof Error ? err.name : typeof err)

/** The Echo portal. */
export function echoPlugin(): PluginDef {
  const emitUpdated = async (ctx: PluginContext) => {
    ctx.emit(updated, { switches: (await rows(ctx)).length, controllers: 0 })
  }

  const view = async (ctx: PluginContext): Promise<Status> => ({
    state: 'stopped',
    controllers: 0,
    paired: [],
    switches: (await rows(ctx)).length,
  })

  const portalStatus = (): PortalStatus => needsSetup(STOPPED_STEP)

  return definePlugin({
    manifest,
    migrations: new URL('../migrations/', import.meta.url),
    events: [updated, switched],
    automations,
    status: portalStatus,
    knows: {
      /** How many switches changed on `day`, or null when none did (ADR-0025). */
      dailyLine: async (day, ctx) => {
        const all = await ctx.db
          .select({ createdAt: switches.createdAt, updatedAt: switches.updatedAt })
          .from(switches)
        // A switch only added that day hasn't changed.
        const changed = all.filter(
          (r) => r.updatedAt !== r.createdAt && ctx.dayOf(new Date(r.updatedAt)) === day,
        ).length
        if (changed === 0) return null
        return changed === 1
          ? '1 Echo switch changed.'
          : `${String(changed)} Echo switches changed.`
      },
    },
    actions: [
      implement(status, (_input, ctx) => view(ctx)),
      implement(listSwitches, async (_input, ctx) => listOf(await rows(ctx))),
      implement(addSwitch, async ({ label }, ctx) => {
        const tooMany = new ActionError(
          'too_many',
          `The Echo portal keeps ${String(MAX_SWITCHES)} switches at most.`,
          409,
        )
        if ((await rows(ctx)).length >= MAX_SWITCHES) throw tooMany
        const at = ctx.now().toISOString()
        const id = newId()
        await ctx.db.insert(switches).values({ id, label, on: false, createdAt: at, updatedAt: at })
        // Two adds at once can both pass the count: the later one takes its row back out.
        const ids = (await rows(ctx)).map((r) => r.id)
        if (ids.indexOf(id) >= MAX_SWITCHES) {
          await ctx.db.delete(switches).where(eq(switches.id, id))
          throw tooMany
        }
        ctx.log.info({ switchId: id }, 'echo switch added')
        await emitUpdated(ctx).catch((err: unknown) => {
          ctx.log.warn({ error: errorName(err) }, 'echo.updated not sent')
        })
        return listOf(await rows(ctx))
      }),
      implement(removeSwitch, async ({ switchId }, ctx) => {
        const gone = await ctx.db
          .delete(switches)
          .where(eq(switches.id, switchId))
          .returning({ id: switches.id })
        if (gone.length === 0) throw new ActionError('unknown_switch', 'No such Echo switch.', 404)
        ctx.log.info({ switchId }, 'echo switch removed')
        await emitUpdated(ctx).catch((err: unknown) => {
          ctx.log.warn({ error: errorName(err) }, 'echo.updated not sent')
        })
        return listOf(await rows(ctx))
      }),
      implement(setSwitch, async ({ switchId, on }, ctx) => {
        const hit = await ctx.db
          .update(switches)
          .set({ on, updatedAt: ctx.now().toISOString() })
          .where(eq(switches.id, switchId))
          .returning({ id: switches.id })
        if (hit.length === 0) throw new ActionError('unknown_switch', 'No such Echo switch.', 404)
        // The hub's own change: no `echo.switched` goes out, so an automation can't loop; the
        // widget hears of it through `echo.updated`.
        await emitUpdated(ctx).catch((err: unknown) => {
          ctx.log.warn({ error: errorName(err) }, 'echo.updated not sent')
        })
        return { switchId, on }
      }),
    ],
  })
}

export default echoPlugin()
