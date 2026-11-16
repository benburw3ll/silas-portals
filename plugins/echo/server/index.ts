// The Echo portal on the server (ADR-0034): the owner's switches, the Matter bridge as the
// portal's service, and the actions the widget and Silas use. matter.js loads only inside the
// service's start (a dynamic import), so an off portal, or one a dev default turned on, never
// loads it. Logs carry switch ids, counts and times only: never a label, a code, a fabric or an
// address.
import {
  ActionError,
  defineAlert,
  definePlugin,
  failing,
  implement,
  needsSetup,
  READY,
  type PluginContext,
  type PluginDef,
  type PortalStatus,
} from '@silas/sdk'
import { asc, eq } from 'drizzle-orm'
import { randomInt } from 'node:crypto'
import { z } from 'zod'
import {
  addSwitch,
  forgetPairing,
  MAX_SWITCHES,
  pair,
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
import type { Bridge, BridgeOptions, SwitchRow } from './bridge.ts'
import { realTimers, SwitchRate, type Timers } from './rate.ts'
import { STATE_SECRET, switches } from './schema.ts'

/** The one step until a controller paired (#206). */
export const PAIR_STEP =
  "Pair the bridge: press Pair in the Echo portal, then scan its code in the Echo's app."
const STOPPED_STEP = 'The Echo bridge is not running yet.'
const BROKEN = "The Echo bridge didn't start; core's log has the error's name."

/** What the owner hears about the bridge: never a code, an id or an address. */
export const watch = defineAlert({
  name: 'echo.watch',
  title: 'Echo bridge',
  description:
    'Sent when a new controller pairs with the Echo bridge, or a pairing window opens that the hub did not open.',
  options: z.object({}),
})

const WATCH_TEXT = {
  paired:
    '🔗 **Echo bridge:** a new controller paired. The Echo portal lists every paired controller.',
  window:
    '🔓 **Echo bridge:** a paired controller opened a pairing window. If you did not, use Forget pairing in the Echo portal.',
} as const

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

/** Whether core is stopping the service this context belongs to. */
const stopping = (ctx: PluginContext): boolean => ctx.signal.aborted

/** What tests change: the port, the timers, and whether stop releases mDNS. */
export interface EchoOptions {
  port?: number
  timers?: Timers
  after?: BridgeOptions['after']
  releaseMdns?: boolean
  /** Told the bridge's port once it runs (a test's ephemeral one), and whether any window is open. */
  onStarted?: (info: { port: number; windowOpen: () => boolean }) => void
}

/** The Echo portal. Its bridge lives in the instance: one per core. */
export function echoPlugin(options: EchoOptions = {}): PluginDef {
  let bridge: Bridge | null = null
  /** The service's context: the bridge emits through it, in a job's chain (ADR-0034). */
  let serviceCtx: PluginContext | null = null
  let rate: SwitchRate | null = null
  let failure: string | null = null

  const emitUpdated = async (ctx: PluginContext) => {
    const count = (await rows(ctx)).length
    ctx.emit(updated, { switches: count, controllers: bridge?.view().controllers.length ?? 0 })
  }
  const tellWidget = (ctx: PluginContext) =>
    emitUpdated(ctx).catch((err: unknown) => {
      ctx.log.warn({ error: errorName(err) }, 'echo.updated not sent')
    })

  const view = async (ctx: PluginContext): Promise<Status> => {
    const count = (await rows(ctx)).length
    if (bridge === null) {
      return {
        state: failure === null ? 'stopped' : 'failing',
        ...(failure === null ? {} : { cause: failure }),
        controllers: 0,
        paired: [],
        switches: count,
      }
    }
    const now = bridge.view()
    const paired = now.controllers
    return {
      state: now.commissioned ? 'ready' : 'needs-setup',
      // The codes only while the owner's window is open and no controller is paired yet.
      ...(now.window === null || paired.length > 0 ? {} : { pairing: now.window }),
      controllers: paired.length,
      paired,
      switches: count,
    }
  }

  const portalStatus = (): PortalStatus => {
    if (bridge === null) return failure === null ? needsSetup(STOPPED_STEP) : failing(failure)
    return bridge.view().commissioned ? READY : needsSetup(PAIR_STEP)
  }

  const running = (): Bridge => {
    if (bridge === null) {
      throw new ActionError('bridge_stopped', 'The Echo bridge is not running.', 409)
    }
    return bridge
  }

  /**
   * A controller's change, one a second per switch at most (condition 5): the row follows, then
   * `echo.switched` and `echo.updated`. Nothing else a Matter message does reaches the hub.
   */
  const fromController = (ctx: PluginContext, switchId: string, on: boolean) => {
    ctx.emit(switched, { switchId, on, at: ctx.now().toISOString() })
    ctx.log.info({ switchId, on }, 'echo switch changed by a controller')
    ctx.db
      .update(switches)
      .set({ on, updatedAt: ctx.now().toISOString() })
      .where(eq(switches.id, switchId))
      .then(
        () => tellWidget(ctx),
        (err: unknown) => {
          ctx.log.warn({ switchId, error: errorName(err) }, 'echo switch row not updated')
        },
      )
  }

  const startBridge = async (ctx: PluginContext): Promise<void> => {
    // Loaded here only: an off portal never loads matter.js (condition 1).
    const { Bridge, PortInUseError } = await import('./bridge.ts')
    const gate = new SwitchRate((switchId, on) => {
      fromController(ctx, switchId, on)
    }, options.timers ?? realTimers)
    rate = gate
    try {
      bridge = await Bridge.start({
        secrets: ctx.secrets,
        log: ctx.log,
        switches: await rows(ctx),
        onSwitched: (switchId, on) => {
          gate.change(switchId, on)
        },
        onChange: () => {
          void tellWidget(ctx)
        },
        onWatch: (what) => {
          ctx.alerts
            .raise(watch, `${what}-${String(ctx.now().getTime())}`, { text: WATCH_TEXT[what] })
            .catch((err: unknown) => {
              ctx.log.warn({ error: errorName(err) }, 'echo watch alert not sent')
            })
        },
        now: () => ctx.now(),
        ...(options.port === undefined ? {} : { port: options.port }),
        ...(options.after === undefined ? {} : { after: options.after }),
        ...(options.releaseMdns === undefined ? {} : { releaseMdns: options.releaseMdns }),
      })
      failure = null
    } catch (err) {
      gate.close()
      rate = null
      if (err instanceof PortInUseError) {
        failure = err.message
        throw new ActionError('port_in_use', err.message, 409)
      }
      failure = BROKEN
      throw err
    }
    const started = bridge
    ctx.log.info({ port: started.port }, 'echo bridge started')
    options.onStarted?.({ port: started.port, windowOpen: () => started.windowOpen() })
  }

  const stopBridge = async (): Promise<void> => {
    rate?.close()
    rate = null
    const was = bridge
    bridge = null
    await was?.stop()
  }

  return definePlugin({
    manifest,
    migrations: new URL('../migrations/', import.meta.url),
    events: [updated, switched],
    alerts: [watch],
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
    service: {
      start: async (ctx) => {
        serviceCtx = ctx
        try {
          await startBridge(ctx)
        } catch (err) {
          // Core holds no handle for a start that failed: nothing may start a bridge from it.
          serviceCtx = null
          throw err
        }
        return {
          stop: async () => {
            await stopBridge()
            serviceCtx = null
          },
        }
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
        const row = { id: newId(), label, on: false }
        await ctx.db.insert(switches).values({ ...row, createdAt: at, updatedAt: at })
        // Two adds at once can both pass the count: the later one takes its row back out.
        const ids = (await rows(ctx)).map((r) => r.id)
        if (ids.indexOf(row.id) >= MAX_SWITCHES) {
          await ctx.db.delete(switches).where(eq(switches.id, row.id))
          throw tooMany
        }
        // The row first: a bridge that fails here gets the plug from the table at its next start.
        await bridge?.addSwitch(row).catch((err: unknown) => {
          ctx.log.warn({ switchId: row.id, error: errorName(err) }, 'echo plug not added')
        })
        ctx.log.info({ switchId: row.id }, 'echo switch added')
        await tellWidget(ctx)
        return listOf(await rows(ctx))
      }),
      implement(removeSwitch, async ({ switchId }, ctx) => {
        const gone = await ctx.db
          .delete(switches)
          .where(eq(switches.id, switchId))
          .returning({ id: switches.id })
        if (gone.length === 0) throw new ActionError('unknown_switch', 'No such Echo switch.', 404)
        // The row first: a plug left behind is gone at the bridge's next start.
        await bridge?.removeSwitch(switchId).catch((err: unknown) => {
          ctx.log.warn({ switchId, error: errorName(err) }, 'echo plug not removed')
        })
        ctx.log.info({ switchId }, 'echo switch removed')
        await tellWidget(ctx)
        return listOf(await rows(ctx))
      }),
      implement(setSwitch, async ({ switchId, on }, ctx) => {
        const hit = await ctx.db
          .update(switches)
          .set({ on, updatedAt: ctx.now().toISOString() })
          .where(eq(switches.id, switchId))
          .returning({ id: switches.id })
        if (hit.length === 0) throw new ActionError('unknown_switch', 'No such Echo switch.', 404)
        // The hub's own change: the plug follows so the controller's app shows it, and no
        // `echo.switched` goes out, so an automation can't loop through it.
        await bridge?.setSwitch(switchId, on).catch((err: unknown) => {
          // The row stands; the bridge sets every plug from the table at its next start.
          ctx.log.warn({ switchId, error: errorName(err) }, 'echo plug not set')
        })
        await tellWidget(ctx)
        return { switchId, on }
      }),
      implement(pair, async (_input, ctx) => {
        const b = running()
        if (b.view().controllers.length > 0) {
          throw new ActionError('already_paired', 'A controller is paired already.', 409)
        }
        await b.openWindow()
        ctx.log.info({}, 'echo pairing window opened by the owner')
        return view(ctx)
      }),
      implement(forgetPairing, async (_input, ctx) => {
        // Only a bridge core started, and still owns, comes back: never one from a failed start
        // or while core stops (its handle then stops whatever runs).
        const sctx = serviceCtx
        const restart = bridge !== null && sctx !== null && !stopping(sctx)
        try {
          await stopBridge()
          // Every fabric, session and the passcode go with the state; a new passcode comes next.
          await ctx.secrets.delete(STATE_SECRET)
          ctx.log.info({}, 'echo pairing forgotten')
        } finally {
          // Read again after the awaits: core may have begun to stop meanwhile.
          if (restart && serviceCtx === sctx && !stopping(sctx)) {
            // A start that fails here leaves the portal failing with its cause, and the
            // owner's answer says so; the pairing is gone either way.
            await startBridge(sctx).catch((err: unknown) => {
              ctx.log.warn({ error: errorName(err) }, 'echo bridge did not start again')
            })
          }
        }
        await tellWidget(ctx)
        return view(ctx)
      }),
    ],
  })
}

export default echoPlugin()
