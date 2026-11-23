// The Echo portal on the server (ADR-0034): the owner's switches and sayings, the Matter bridge as
// the portal's service, and the actions the widget and Silas use. matter.js loads only inside the
// service's start (a dynamic import), so an off portal, or one a dev default turned on, never
// loads it. Logs carry switch and saying ids, counts and times only: never a label, a code, a
// fabric or an address.
import {
  ActionError,
  defineAlert,
  definePlugin,
  failing,
  implement,
  needsSetup,
  NotSetUpError,
  READY,
  type PluginContext,
  type PluginDef,
  type PortalStatus,
} from '@silas/sdk'
import { asc, eq, sql } from 'drizzle-orm'
import { randomInt } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import { z } from 'zod'
import {
  addSaying,
  addSwitch,
  forgetPairing,
  MAX_SAYINGS,
  MAX_SWITCHES,
  pair,
  removeSaying,
  removeSwitch,
  said,
  SAY_EVERY_MS,
  SAY_OPEN_MS,
  say,
  sayings as listSayings,
  setAdapter,
  setSwitch,
  status,
  switched,
  switches as listSwitches,
  updated,
  type Status,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { linkLocalAdapters, pinOf, type Adapters } from './adapters.ts'
import { automations } from './automations.ts'
import type { Bridge, BridgeOptions, SayingRow, SwitchRow } from './bridge.ts'
import { realTimers, SwitchRate, type Timers } from './rate.ts'
import { sayings, settings, SETTINGS_ROW, STATE_SECRET, switches } from './schema.ts'

/** The one step until a controller paired (#206). */
export const PAIR_STEP =
  "Pair the bridge: press Pair in the Echo portal, then scan its code in the Echo's app."
const STOPPED_STEP = 'The Echo bridge is not running yet.'
/** The pinned adapter is gone (decision 4 of #539's design): never every adapter instead. */
export const MISSING_STEP =
  'The network adapter the Echo bridge is pinned to is missing: pick another in the Echo portal.'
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
const newId = (prefix: 'sw' | 'sy') =>
  `${prefix}-${Array.from({ length: 8 }, () => ID_LETTERS[randomInt(ID_LETTERS.length)]).join('')}`

const rows = (ctx: PluginContext): Promise<SwitchRow[]> =>
  ctx.db
    .select({ id: switches.id, label: switches.label, on: switches.on })
    .from(switches)
    .orderBy(asc(switches.createdAt), asc(switches.id))

const listOf = (all: readonly SwitchRow[]) => ({
  choices: all.map(({ id, label }) => ({ id, label })),
  on: Object.fromEntries(all.map(({ id, on }) => [id, on])),
})

type SayingRowAt = SayingRow & { lastSaidAt: string | null }

const sayingRows = (ctx: PluginContext): Promise<SayingRowAt[]> =>
  ctx.db
    .select({ id: sayings.id, label: sayings.label, lastSaidAt: sayings.lastSaidAt })
    .from(sayings)
    .orderBy(asc(sayings.createdAt), sql`rowid`)

/**
 * A held change to a switch in words (#1117): the switch by its label, never its id. Null when
 * the switch is gone, so its id shows as it is.
 */
const switchWords = <I extends { switchId: string }>(
  line: (label: string, input: I) => string,
) => ({
  describe: async (input: I, ctx: PluginContext) => {
    const row = (await rows(ctx)).find((r) => r.id === input.switchId)
    return row === undefined ? null : line(row.label, input)
  },
})

/** A held saying in words (#1117): the saying by its label, never its id. */
const sayingWords = (line: (label: string) => string) => ({
  describe: async ({ sayingId }: { sayingId: string }, ctx: PluginContext) => {
    const row = (await sayingRows(ctx)).find((r) => r.id === sayingId)
    return row === undefined ? null : line(row.label)
  },
})

const errorName = (err: unknown) => (err instanceof Error ? err.name : typeof err)

/** Whether core is stopping the service this context belongs to. */
const stopping = (ctx: PluginContext): boolean => ctx.signal.aborted

/** The adapter the owner pinned the bridge to; null for every adapter. */
const pinnedAdapter = async (ctx: PluginContext): Promise<string | null> =>
  (
    await ctx.db
      .select({ adapter: settings.adapter })
      .from(settings)
      .where(eq(settings.id, SETTINGS_ROW))
  )[0]?.adapter ?? null

/** What tests change: the port, the timers, whether stop releases mDNS, the adapters, the sockets. */
export interface EchoOptions {
  port?: number
  timers?: Timers
  after?: BridgeOptions['after']
  releaseMdns?: boolean
  /** Reads the network adapters: os.networkInterfaces() unless a test gives fake ones. */
  adapters?: () => Adapters
  /** Makes the bridge's sockets: matter.js's unless a test gives fake ones. */
  socket?: BridgeOptions['socket']
  /** Told the bridge's port once it runs (a test's ephemeral one), and whether any window is open. */
  onStarted?: (info: { port: number; windowOpen: () => boolean }) => void
  /** Runs a saying's close after `ms`, answering what cancels it: real timers unless a test fakes them. */
  sayAfter?: Timers['after']
  /** Starts the bridge: matter.js's, unless a core test gives a fake (no matter.js loads then). */
  startBridge?: (opts: BridgeOptions) => Promise<Bridge>
}

/** The Echo portal. Its bridge lives in the instance: one per core. */
export function echoPlugin(options: EchoOptions = {}): PluginDef {
  let bridge: Bridge | null = null
  /** The service's context: the bridge emits through it, in a job's chain (ADR-0034). */
  let serviceCtx: PluginContext | null = null
  let rate: SwitchRate | null = null
  let failure: string | null = null
  /** The last start found the pinned adapter missing, so the bridge stayed stopped. */
  let skipped = false
  /**
   * The start, restart or stop running now: the next waits for it, so two bridges never hold
   * 5540 and a new socket never binds before the old one closed (decision 6).
   */
  let restarting: Promise<void> = Promise.resolve()
  const inTurn = (run: () => Promise<void>): Promise<void> => {
    const mine = restarting.catch(() => undefined).then(run)
    restarting = mine
    return mine
  }
  /**
   * When each saying last flipped, by ctx.now() (decision 3 of #494). `echo.say` reads and sets it
   * with no await between, so two calls in one tick can't both flip; `last_said_at` carries it
   * over a restart.
   */
  const lastSaid = new Map<string, number>()
  /** Each open saying's close, by id: a stop closes them at once (decision 4 of #494). */
  const closing = new Map<string, () => void>()
  const sayAfter = options.sayAfter ?? realTimers.after
  const readAdapters = options.adapters ?? (() => networkInterfaces())
  /** The adapters the owner can pin: a link-local address, and a zone to bind it with. */
  const pinnable = (): string[] => {
    const all = readAdapters()
    return linkLocalAdapters(all).filter((name) => pinOf(name, all) !== null)
  }

  const emitUpdated = async (ctx: PluginContext) => {
    const count = (await rows(ctx)).length
    ctx.emit(updated, { switches: count, controllers: bridge?.view().controllers.length ?? 0 })
  }
  const tellWidget = (ctx: PluginContext) =>
    emitUpdated(ctx).catch((err: unknown) => {
      ctx.log.warn({ error: errorName(err) }, 'echo.updated not sent')
    })

  /**
   * The adapters the widget lists, and the pin: missing while it can't be pinned now, or while
   * the bridge stays stopped because it couldn't be at the last start.
   */
  const networkOf = async (ctx: PluginContext): Promise<Status['network']> => {
    const pinned = await pinnedAdapter(ctx)
    const gone = pinned !== null && pinOf(pinned, readAdapters()) === null
    return { adapters: pinnable(), pinned, missing: pinned !== null && (gone || skipped) }
  }

  const view = async (ctx: PluginContext): Promise<Status> => {
    const count = (await rows(ctx)).length
    const network = await networkOf(ctx)
    if (bridge === null) {
      return {
        state: failure === null ? 'stopped' : 'failing',
        ...(failure === null ? {} : { cause: failure }),
        controllers: 0,
        paired: [],
        switches: count,
        network,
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
      network,
    }
  }

  const portalStatus = (): PortalStatus => {
    if (bridge === null && failure === null) {
      return needsSetup(skipped ? MISSING_STEP : STOPPED_STEP)
    }
    if (bridge === null) return failing(failure ?? BROKEN)
    return bridge.view().commissioned ? READY : needsSetup(PAIR_STEP)
  }

  const running = (): Bridge => {
    if (bridge === null) {
      throw new ActionError('bridge_stopped', 'The Echo bridge is not running.', 409)
    }
    return bridge
  }

  /** The bridge a saying flips on: running and paired, or the step the portal's status gives. */
  const pairedBridge = (): Bridge => {
    if (bridge === null) {
      if (failure !== null) throw new ActionError('bridge_failing', failure, 503)
      throw new NotSetUpError(skipped ? MISSING_STEP : STOPPED_STEP)
    }
    if (!bridge.view().commissioned) throw new NotSetUpError(PAIR_STEP)
    return bridge
  }

  /**
   * The milliseconds a saying still waits at `now`: from the hold, or its saved time after a
   * restart. A time ahead of `now` (the clock went back) holds nothing, so no saying is stuck.
   */
  const holdLeft = (row: SayingRowAt, now: number): number => {
    const saved = row.lastSaidAt === null ? Number.NEGATIVE_INFINITY : Date.parse(row.lastSaidAt)
    // This core's own time first: a saved one is only what a restart left.
    const last = lastSaid.get(row.id) ?? saved
    return last > now ? 0 : last + SAY_EVERY_MS - now
  }

  const sayingList = async (ctx: PluginContext) => {
    const all = await sayingRows(ctx)
    const now = ctx.now().getTime()
    return {
      choices: all.map(({ id, label }) => ({ id, label })),
      wait: Object.fromEntries(
        all.map((r) => [r.id, Math.max(0, Math.ceil(holdLeft(r, now) / 1_000))]),
      ),
    }
  }

  /**
   * One flip (decision 1 of #494): the saying's sensor opens now and closes SAY_OPEN_MS later, on
   * the portal's own timer. ADR-0034's fallback changes only the bridge's device for a saying.
   */
  const flip = async (b: Bridge, sayingId: string, ctx: PluginContext): Promise<void> => {
    await b.setSaying(sayingId, true)
    if (bridge !== b) {
      // A stop or restart came during the open: close now, and leave no timer behind it.
      await b.setSaying(sayingId, false).catch(() => undefined)
      return
    }
    closing.get(sayingId)?.()
    closing.set(
      sayingId,
      sayAfter(SAY_OPEN_MS, () => {
        closing.delete(sayingId)
        b.setSaying(sayingId, false).catch((err: unknown) => {
          ctx.log.warn({ sayingId, error: errorName(err) }, 'echo saying not closed')
        })
      }),
    )
  }

  /** Closes every open saying at once and drops its timer: the bridge stops (decision 4 of #494). */
  const closeSayings = async (b: Bridge | null): Promise<void> => {
    const open = [...closing.entries()]
    closing.clear()
    for (const [sayingId, cancel] of open) {
      cancel()
      await b?.setSaying(sayingId, false).catch(() => undefined)
    }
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
    // The owner's pin (decision 9). A pinned adapter that's gone starts nothing: never every
    // adapter instead. The log gets a count, never a name or an address.
    const pinned = await pinnedAdapter(ctx)
    const pin = pinned === null ? null : pinOf(pinned, readAdapters())
    skipped = pinned !== null && pin === null
    if (skipped) {
      failure = null
      ctx.log.warn(
        { adapters: pinnable().length },
        'echo bridge not started: pinned adapter missing',
      )
      return
    }
    // Loaded here only: an off portal never loads matter.js (condition 1).
    const begin =
      options.startBridge ??
      (async (opts: BridgeOptions) => (await import('./bridge.ts')).Bridge.start(opts))
    const gate = new SwitchRate((switchId, on) => {
      fromController(ctx, switchId, on)
    }, options.timers ?? realTimers)
    rate = gate
    try {
      bridge = await begin({
        secrets: ctx.secrets,
        log: ctx.log,
        switches: await rows(ctx),
        sayings: await sayingRows(ctx),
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
        pin,
        adapters: readAdapters,
        ...(options.socket === undefined ? {} : { socket: options.socket }),
        ...(options.port === undefined ? {} : { port: options.port }),
        ...(options.after === undefined ? {} : { after: options.after }),
        ...(options.releaseMdns === undefined ? {} : { releaseMdns: options.releaseMdns }),
      })
      failure = null
    } catch (err) {
      gate.close()
      rate = null
      // bridge.ts's PortInUseError, by name: this module never loads bridge.ts statically.
      if (err instanceof Error && err.name === 'PortInUseError') {
        failure = err.message
        throw new ActionError('port_in_use', err.message, 409)
      }
      failure = BROKEN
      throw err
    }
    const started = bridge
    ctx.log.info({ port: started.port, pinned: pin !== null }, 'echo bridge started')
    options.onStarted?.({ port: started.port, windowOpen: () => started.windowOpen() })
  }

  const stopBridge = async (): Promise<void> => {
    rate?.close()
    rate = null
    const was = bridge
    bridge = null
    await closeSayings(was)
    await was?.stop()
  }

  /**
   * Stops the bridge, runs `between`, and starts it again, in turn with every other start and
   * stop. It starts again only while core runs the service, only once the old node closed, and
   * with `ifRunning` only a bridge that ran: never one from a failed start or while core stops.
   */
  const restart = (ctx: PluginContext, between: () => Promise<void>, ifRunning: boolean) =>
    inTurn(async () => {
      const sctx = serviceCtx
      const again = sctx !== null && !stopping(sctx) && (!ifRunning || bridge !== null)
      let closed = false
      try {
        await stopBridge()
        closed = true
        await between()
      } finally {
        if (!closed) {
          // A node that didn't close may still hold its sockets: nothing new binds beside it.
          failure = BROKEN
        } else if (again && serviceCtx === sctx && !stopping(sctx)) {
          // Read again after the awaits: core may have begun to stop meanwhile. A start that
          // fails here leaves the portal failing with its cause.
          await startBridge(sctx).catch((err: unknown) => {
            ctx.log.warn({ error: errorName(err) }, 'echo bridge did not start again')
          })
        }
      }
    })

  return definePlugin({
    manifest,
    migrations: new URL('../migrations/', import.meta.url),
    events: [updated, switched, said],
    alerts: [watch],
    automations,
    status: portalStatus,
    knows: {
      /**
       * How many switches changed and how many sayings were triggered on `day` (each by its last
       * time), or null when none were (ADR-0025).
       */
      dailyLine: async (day, ctx) => {
        const all = await ctx.db
          .select({ createdAt: switches.createdAt, updatedAt: switches.updatedAt })
          .from(switches)
        // A switch only added that day hasn't changed.
        const changed = all.filter(
          (r) => r.updatedAt !== r.createdAt && ctx.dayOf(new Date(r.updatedAt)) === day,
        ).length
        const times = await ctx.db.select({ at: sayings.lastSaidAt }).from(sayings)
        const triggered = times.filter(
          (r) => r.at !== null && ctx.dayOf(new Date(r.at)) === day,
        ).length
        const parts = [
          changed === 0
            ? null
            : changed === 1
              ? '1 Echo switch changed.'
              : `${String(changed)} Echo switches changed.`,
          triggered === 0
            ? null
            : triggered === 1
              ? '1 Echo saying triggered.'
              : `${String(triggered)} Echo sayings triggered.`,
        ].filter((p) => p !== null)
        return parts.length === 0 ? null : parts.join(' ')
      },
    },
    service: {
      start: async (ctx) => {
        serviceCtx = ctx
        try {
          // In turn: a pick or a forget made while this start runs waits for it.
          await inTurn(() => startBridge(ctx))
        } catch (err) {
          // Core holds no handle for a start that failed: nothing may start a bridge from it.
          serviceCtx = null
          throw err
        }
        return {
          stop: async () => {
            // No restart starts a bridge after this, and the stop waits its turn: the bridge of
            // a restart in flight is the one it stops.
            serviceCtx = null
            await inTurn(stopBridge)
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
        const row = { id: newId('sw'), label, on: false }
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
      implement(
        removeSwitch,
        async ({ switchId }, ctx) => {
          const gone = await ctx.db
            .delete(switches)
            .where(eq(switches.id, switchId))
            .returning({ id: switches.id })
          if (gone.length === 0)
            throw new ActionError('unknown_switch', 'No such Echo switch.', 404)
          // The row first: a plug left behind is gone at the bridge's next start.
          await bridge?.removeSwitch(switchId).catch((err: unknown) => {
            ctx.log.warn({ switchId, error: errorName(err) }, 'echo plug not removed')
          })
          ctx.log.info({ switchId }, 'echo switch removed')
          await tellWidget(ctx)
          return listOf(await rows(ctx))
        },
        switchWords((label) => `Remove the ${label} switch`),
      ),
      implement(
        setSwitch,
        async ({ switchId, on }, ctx) => {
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
        },
        switchWords((label, { on }) => `Turn the ${label} switch ${on ? 'on' : 'off'}`),
      ),
      implement(listSayings, (_input, ctx) => sayingList(ctx)),
      implement(addSaying, async ({ label }, ctx) => {
        const tooMany = new ActionError(
          'too_many',
          `The Echo portal keeps ${String(MAX_SAYINGS)} sayings at most.`,
          409,
        )
        if ((await sayingRows(ctx)).length >= MAX_SAYINGS) throw tooMany
        const row = { id: newId('sy'), label }
        await ctx.db
          .insert(sayings)
          .values({ ...row, lastSaidAt: null, createdAt: ctx.now().toISOString() })
        // Two adds at once can both pass the count: in the order they were written, the one past
        // the limit takes its row back out.
        const order = await ctx.db
          .select({ id: sayings.id })
          .from(sayings)
          .orderBy(sql`rowid`)
        if (order.findIndex((r) => r.id === row.id) >= MAX_SAYINGS) {
          await ctx.db.delete(sayings).where(eq(sayings.id, row.id))
          throw tooMany
        }
        // The row first: a bridge that fails here gets the sensor from the table at its next start.
        await bridge?.addSaying(row).catch((err: unknown) => {
          ctx.log.warn({ sayingId: row.id, error: errorName(err) }, 'echo sensor not added')
        })
        ctx.log.info({ sayingId: row.id }, 'echo saying added')
        await tellWidget(ctx)
        return sayingList(ctx)
      }),
      implement(
        removeSaying,
        async ({ sayingId }, ctx) => {
          const gone = await ctx.db
            .delete(sayings)
            .where(eq(sayings.id, sayingId))
            .returning({ id: sayings.id })
          if (gone.length === 0) throw new ActionError('not_found', 'No such Echo saying.', 404)
          closing.get(sayingId)?.()
          closing.delete(sayingId)
          lastSaid.delete(sayingId)
          // The row first: a sensor left behind is gone at the bridge's next start.
          await bridge?.removeSaying(sayingId).catch((err: unknown) => {
            ctx.log.warn({ sayingId, error: errorName(err) }, 'echo sensor not removed')
          })
          ctx.log.info({ sayingId }, 'echo saying removed')
          await tellWidget(ctx)
          return sayingList(ctx)
        },
        sayingWords((label) => `Remove the saying ${label}`),
      ),
      implement(
        say,
        async ({ sayingId }, ctx) => {
          const row = (await sayingRows(ctx)).find((r) => r.id === sayingId)
          if (row === undefined) throw new ActionError('not_found', 'No such Echo saying.', 404)
          // From here to the hold nothing awaits, so two calls in one tick can't both flip.
          const b = pairedBridge()
          const now = ctx.now().getTime()
          const left = holdLeft(row, now)
          if (left > 0) return { said: false, retryInSeconds: Math.ceil(left / 1_000) }
          const before = lastSaid.get(sayingId)
          lastSaid.set(sayingId, now)
          try {
            await flip(b, sayingId, ctx)
          } catch (err) {
            // Nothing opened: the hold goes back, so the owner can try again.
            if (lastSaid.get(sayingId) === now) {
              if (before === undefined) lastSaid.delete(sayingId)
              else lastSaid.set(sayingId, before)
            }
            ctx.log.warn({ sayingId, error: errorName(err) }, 'echo saying not flipped')
            throw new ActionError('not_said', "The Echo bridge couldn't flip that saying.", 503)
          }
          const at = new Date(now).toISOString()
          ctx.emit(said, { sayingId, at })
          ctx.log.info({ sayingId }, 'echo saying flipped')
          // After the flip, whose close is timed already: a failed write leaves the hold in memory
          // and costs only the wait after a restart and the daily line's count.
          try {
            await ctx.db.update(sayings).set({ lastSaidAt: at }).where(eq(sayings.id, sayingId))
          } catch (err) {
            ctx.log.warn({ sayingId, error: errorName(err) }, 'echo saying time not saved')
          }
          // The widget's wait and the daily line follow, whoever said it.
          await tellWidget(ctx)
          return { said: true }
        },
        sayingWords((label) => `Say ${label} now`),
      ),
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
        // Only a bridge that ran comes back; the pairing is gone either way.
        await restart(
          ctx,
          async () => {
            // Every fabric, session and the passcode go with the state; a new passcode comes next.
            await ctx.secrets.delete(STATE_SECRET)
            ctx.log.info({}, 'echo pairing forgotten')
          },
          true,
        )
        await tellWidget(ctx)
        return view(ctx)
      }),
      implement(setAdapter, async ({ adapter }, ctx) => {
        const adapters = pinnable()
        if (adapter !== null && !adapters.includes(adapter)) {
          throw new ActionError(
            'unknown_adapter',
            'That network adapter has no IPv6 link-local address on this machine.',
            404,
          )
        }
        const at = ctx.now().toISOString()
        // The row first: a restart that fails leaves the pick, which the next start applies.
        await ctx.db
          .insert(settings)
          .values({ id: SETTINGS_ROW, adapter, updatedAt: at })
          .onConflictDoUpdate({ target: settings.id, set: { adapter, updatedAt: at } })
        ctx.log.info({ pinned: adapter !== null, adapters: adapters.length }, 'echo adapter set')
        // A running bridge, or one a missing adapter kept stopped, starts again with the pick.
        await restart(ctx, () => Promise.resolve(), false)
        await tellWidget(ctx)
        return view(ctx)
      }),
    ],
  })
}

export default echoPlugin()
