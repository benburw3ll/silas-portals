// A room's own timer (#1240): turned on for any reason, a room the owner set a timer for goes
// off by itself after its minutes, with a Telegram warning before that offers Keep on.
// - The poll keeps `hue_onsince` (one row per room while any light is on, `since` when it was
//   first seen on); this step runs after it. For each Room with a timer and a row, not under a
//   lock and not kept: at `off - warn` minutes on it raises hue.autoOff for the room, at `off`
//   it turns the room off as hue.onTooLong's Turn off does, deletes the row and resolves the
//   alert without a new message.
// - Keep sets the row's `kept_at`: no off and no warning until the room is seen off, when the row
//   goes and the next time its timer starts afresh. It survives a restart.
// - A refused or failed turn-off keeps the row, and the next poll tries again. A warning that
//   isn't sent (Telegram off, the alert switched off) doesn't stop the off. An off that comes late
//   (core was down, the PC slept) happens on the first poll.
// - hue.onTooLong leaves out a room with a timer: its own rule replaces the general ask.
// - Clearing or changing a timer resolves the room's open warning, so the next one is sent.
// Nothing turns off until the owner sets a room's timer. No AI. Logs carry room ids and counts.
import { ActionError, type AlertDef, type PluginContext } from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { roomSwitched, type Dashboard, type RoomTimer } from '../contract.ts'
import type { HueBridge } from './bridge.ts'
import type { Locks } from './lock.ts'
import type { Groups } from './model.ts'
import { onSince, roomTimers } from './schema.ts'
import { roomMoment } from './timeline.ts'

/** The warning when hue.setRoomTimer is given none, while the timer is longer than it. */
const DEFAULT_WARN = 10

type OnSinceRow = typeof onSince.$inferSelect

export interface TimerDeps {
  bridgeFor: (ctx: PluginContext) => Promise<HueBridge>
  locks: Locks
  /** Ends the animations over a room first, as every change does (effects.ts). */
  release: (ctx: PluginContext, bridge: HueBridge, room: string) => Promise<void>
  /** The alert, defined beside the plugin's others. */
  alert: () => AlertDef
}

export function createRoomTimers(deps: TimerDeps) {
  const { bridgeFor, locks, release, alert } = deps
  /**
   * Per room, the `since` its warning was raised for in this process, so it is raised once per
   * time on (core keeps one open alert per key, so a restart's second raise sends nothing).
   */
  const warned = new Map<string, string>()

  const timersOf = async (ctx: PluginContext) =>
    new Map((await ctx.db.select().from(roomTimers)).map((t) => [t.room, t]))

  /**
   * When a room turns off: its timer counts from when it came on, or from when the timer was set
   * or changed if that is later, so a timer set on a room that has long been on still warns first.
   */
  const offAtOf = (row: { since: string }, t: { offAfterMinutes: number; updatedAt: string }) =>
    Math.max(Date.parse(row.since), Date.parse(t.updatedAt)) + t.offAfterMinutes * 60_000

  /**
   * Turns a room off, as hue.onTooLong's Turn off does, deletes its on-since row and says so.
   * Answers false when the bridge refused or didn't answer: the row stays for the next poll.
   */
  async function turnOff(ctx: PluginContext, bridge: HueBridge, row: OnSinceRow): Promise<boolean> {
    try {
      await release(ctx, bridge, row.room)
      const error = await bridge.put(`/groups/${row.room}/action`, { on: false })
      if (error !== null) {
        ctx.log.warn({ room: row.room }, 'room timer: the bridge refused the off; trying again')
        return false
      }
    } catch (err) {
      if (!(err instanceof ActionError)) throw err
      ctx.log.warn({ room: row.room }, 'room timer: the bridge did not answer; trying again')
      return false
    }
    const gone = await ctx.db
      .delete(onSince)
      .where(eq(onSince.room, row.room))
      .returning({ type: onSince.type })
    warned.delete(row.room)
    // The poll finds no row once it's gone, so the off is said here, as the poll would.
    const type = gone[0]?.type
    if (type === 'Room' || type === 'Zone') {
      const at = ctx.now().toISOString()
      ctx.emit(roomSwitched, { roomId: row.room, type, on: false, at })
      await roomMoment(ctx, row.room, false, at)
    }
    return true
  }

  return {
    /** The rooms with a timer, for checkAlerts to leave out. */
    rooms: async (ctx: PluginContext): Promise<Set<string>> =>
      new Set((await timersOf(ctx)).keys()),

    /**
     * The poll's step, after the on-for times are kept: warns, and turns off each due room.
     * Answers whether it turned a room off.
     */
    step: async (ctx: PluginContext, bridge: HueBridge, groups: Groups): Promise<boolean> => {
      const timers = await timersOf(ctx)
      if (timers.size === 0) return false
      const now = ctx.now().getTime()
      const locked = await locks.lockedTest(ctx)
      let off = false
      for (const row of await ctx.db.select().from(onSince)) {
        const t = timers.get(row.room)
        const g = groups[row.room]
        if (t === undefined || g?.type !== 'Room' || row.keptAt !== null) continue
        // A room under a lock (#489) is meant to stay on: never turned off by its timer.
        if (locked(row.room, g.lights)) continue
        const offAt = offAtOf(row, t)
        if (now >= offAt) {
          if (await turnOff(ctx, bridge, row)) {
            await ctx.alerts.resolve(alert(), row.room)
            ctx.log.info({ room: row.room }, 'room timer: room off')
            off = true
          }
          continue
        }
        const warnAt = offAt - t.warnMinutes * 60_000
        if (t.warnMinutes === 0 || now < warnAt || warned.get(row.room) === row.since) continue
        warned.set(row.room, row.since)
        // A warning that isn't sent doesn't stop the off.
        const status = await ctx.alerts
          .raise(alert(), row.room, {
            text: `💡 **${row.name}** turns off in ${String(t.warnMinutes)} min.`,
            buttons: [
              [{ text: 'Keep on until I turn it off', id: 'keep' }],
              [{ text: 'Turn off now', id: 'off' }],
            ],
          })
          .catch(() => 'failed' as const)
        ctx.log.info({ room: row.room, status }, 'room timer: warned')
      }
      return off
    },

    /** The alert's buttons: Keep on, or Turn off now; a press once the room is off changes nothing. */
    onButton: async (press: { key: string; button: string }, ctx: PluginContext) => {
      const [row] = await ctx.db.select().from(onSince).where(eq(onSince.room, press.key))
      if (row === undefined) {
        const groups: Groups = await (await bridgeFor(ctx)).groups().catch(() => ({}))
        const name = groups[press.key]?.name
        return { text: `${name?.trim() ?? 'That room'} is already off.`, resolve: true }
      }
      if (press.button === 'keep') {
        await ctx.db
          .update(onSince)
          .set({ keptAt: ctx.now().toISOString() })
          .where(eq(onSince.room, press.key))
        ctx.log.info({ room: press.key }, 'room timer: kept on')
        return { text: `💡 Keeping ${row.name} on until you turn it off.`, mute: true }
      }
      const bridge = await bridgeFor(ctx)
      if (!(await turnOff(ctx, bridge, row))) {
        throw new ActionError('bridge_refused', `Couldn't turn off ${row.name}.`)
      }
      ctx.log.info({ room: press.key }, 'room timer: room off now')
      return { text: `✅ ${row.name} turned off.`, resolve: true }
    },

    /** hue.roomTimers. */
    list: async (ctx: PluginContext): Promise<{ timers: RoomTimer[] }> => ({
      timers: [...(await timersOf(ctx)).values()].map((t) => ({
        room: t.room,
        offAfterMinutes: t.offAfterMinutes,
        warnMinutes: t.warnMinutes,
      })),
    }),

    /**
     * hue.setRoomTimer: sets or clears a Room's timer. A zone or a group the bridge doesn't have
     * is `unknown_room`; a warning as long as the timer or longer is `warning_too_long`.
     */
    set: async (
      input: { room: string; offAfterMinutes: number | null; warnMinutes?: number | undefined },
      ctx: PluginContext,
    ): Promise<{ timer: RoomTimer | null }> => {
      const { room, offAfterMinutes } = input
      if (offAfterMinutes === null) {
        await ctx.db.delete(roomTimers).where(eq(roomTimers.room, room))
        // Its open warning is over: left open, it would swallow the next timer's warning.
        await ctx.alerts.resolve(alert(), room)
        warned.delete(room)
        ctx.log.info({ room }, 'room timer cleared')
        return { timer: null }
      }
      const g = (await (await bridgeFor(ctx)).groups())[room]
      if (g?.type !== 'Room') {
        throw new ActionError(
          'unknown_room',
          'No such room: a timer is for a room, not a zone.',
          404,
        )
      }
      const warnMinutes = input.warnMinutes ?? (offAfterMinutes > DEFAULT_WARN ? DEFAULT_WARN : 0)
      if (warnMinutes >= offAfterMinutes) {
        throw new ActionError(
          'warning_too_long',
          'The warning must come before the off: make it shorter than the timer.',
        )
      }
      const row = { room, offAfterMinutes, warnMinutes, updatedAt: ctx.now().toISOString() }
      await ctx.db
        .insert(roomTimers)
        .values(row)
        .onConflictDoUpdate({ target: roomTimers.room, set: row })
      // The timer counts from now: an open warning's minutes no longer hold, and the next goes.
      await ctx.alerts.resolve(alert(), room)
      warned.delete(room)
      ctx.log.info({ room, offAfterMinutes, warnMinutes }, 'room timer set')
      return { timer: { room, offAfterMinutes, warnMinutes } }
    },

    /** The dashboard with each timed Room's timer: when it turns off, or kept. */
    decorate: async (ctx: PluginContext, d: Dashboard): Promise<Dashboard> => {
      const timers = await timersOf(ctx)
      if (timers.size === 0) return d
      const rows = new Map((await ctx.db.select().from(onSince)).map((r) => [r.room, r]))
      return {
        ...d,
        rooms: d.rooms.map((r) => {
          const t = timers.get(r.id)
          if (t === undefined || r.type !== 'Room') return r
          const row = r.anyOn ? rows.get(r.id) : undefined
          const kept = row?.keptAt !== null && row?.keptAt !== undefined
          const offAt = row === undefined || kept ? null : new Date(offAtOf(row, t)).toISOString()
          return {
            ...r,
            timer: { offAfterMinutes: t.offAfterMinutes, warnMinutes: t.warnMinutes, offAt, kept },
          }
        }),
      }
    },
  }
}
