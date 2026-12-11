// Signals (#1259, ADR-0068 decisions 1 and 6): a light, or a room's lights, that show a colour to
// say something happened, hold it until cleared, then go back to what they were doing.
// - Rows first: hue.signal writes the signal and one row per light before any light changes. A
//   light's row has no snapshot until the signal shows on it; showing takes the light's state as
//   its snapshot, in the same step that writes the colour, so a light never shows a signal with
//   nothing to go back to. A light still in the colour of a lock whose restore gave up (#656)
//   takes its kept state instead, and its kept row goes.
// - One level below a lock (lock.ts): a light in any lock's snapshot (held, or being put back)
//   waits, and shows once the lock's rows are gone. A lock that starts on a light a signal shows
//   on takes the signal's snapshot as its original and makes the signal wait there.
// - A rule's change to a light a signal shows on is kept on its row by the locks' `gate`, and
//   given to the light over the snapshot when the signal clears.
// - It clears on hue.clearSignal, after its minutes, when the poll sees every light it shows on
//   switched off, and on a press of a dimmer or button in its room. hue.signalCleared says by
//   what. Cleared, its lights go back; switched off, they stay off and come on next time as they
//   were.
// - Every step runs in the locks' queue (`serial`), so a lock and a signal never interleave
//   between a read and the write that depends on it.
// Nothing signals by itself: only hue.signal, from a rule the owner made or from Silas. No AI.
// Logs carry counts, keys and times only, never names or states.
import { ActionError, type PluginContext } from '@silas/sdk'
import { eq, inArray } from 'drizzle-orm'
import {
  signalCleared,
  type ActiveSignal,
  type SignalColour,
  type SignalTarget,
} from '../contract.ts'
import type { HueBridge, LightState } from './bridge.ts'
import {
  keptOriginals,
  keptStateOf,
  put,
  restoreBody,
  signalSnapOf,
  snapOf,
  withKept,
  type Locks,
} from './lock.ts'
import type { Groups, Lights } from './model.ts'
import { keptLights, signalLights, signals, type SnapLight } from './schema.ts'
import { LIGHT_ID } from './send.ts'

/** A light that was off, or very dim, shows the signal at 60% (the bridge counts 1–254). */
const SHOW_BRI = Math.round(0.6 * 254)
/** The least brightness a signal shows at on a light that is already on: dim lights brighten. */
const LEAST_BRI = 100
/** The signal's fade in, in the bridge's tenths of a second. */
const SHOW_TT = 4
/** How long after a signal shows before the poll reads its light switched off as cleared. */
const OFF_GRACE_MS = 15_000
/** How often a pulsing signal breathes (15 seconds each time) and a flashing one blinks. */
const PULSE_EVERY_MS = 60_000
const FLASH_EVERY_MS = 10_000

type Signal = typeof signals.$inferSelect
type SignalLight = typeof signalLights.$inferSelect
export type ClearedBy = 'owner' | 'time' | 'off' | 'button' | 'rule'

export interface SignalInput {
  target: SignalTarget
  colour: SignalColour
  show: 'steady' | 'pulse' | 'flash'
  minutes?: number | undefined
  key: string
}

/** The write that shows a signal on a light, from what the light shows now. */
export function showBody(
  colour: SignalColour,
  show: Signal['show'],
  st: Pick<LightState, 'on' | 'bri'>,
): Record<string, unknown> {
  const bri = st.on && st.bri !== undefined ? Math.max(st.bri, LEAST_BRI) : SHOW_BRI
  const body: Record<string, unknown> = { on: true, bri, transitiontime: SHOW_TT }
  if ('ct' in colour) body.ct = colour.ct
  else {
    body.hue = colour.hue
    body.sat = colour.sat
  }
  if (show === 'pulse') body.alert = 'lselect'
  else if (show === 'flash') body.alert = 'select'
  return body
}

/** A target's lights in the bridge's order; refused when the bridge has no such light or room. */
function lightsOf(target: SignalTarget, groups: Groups, lights: Lights): string[] {
  if (target.kind === 'light') {
    if (lights[target.id] === undefined || !LIGHT_ID.test(target.id)) {
      throw new ActionError('not_found', 'No such light.', 404)
    }
    return [target.id]
  }
  const g = groups[target.id]
  if (g === undefined || (g.type !== 'Room' && g.type !== 'Zone')) {
    throw new ActionError('not_found', 'No such room or zone.', 404)
  }
  const ids = g.lights.filter((id) => LIGHT_ID.test(id) && lights[id] !== undefined)
  if (ids.length === 0) throw new ActionError('no_lights', 'That room has no lights.', 404)
  return ids
}

export function createSignals(deps: {
  bridgeFor: (ctx: PluginContext) => Promise<HueBridge>
  locks: Locks
}) {
  const { bridgeFor, locks } = deps
  /** Per light, when its pulse or flash last went (ctx.now() ms), in memory only. */
  const alerted = new Map<string, number>()

  /**
   * Shows the signal on each of these lights that has no snapshot yet, isn't in a lock and can
   * be reached: the light's state now is its snapshot, written with the colour. A light the
   * bridge refuses keeps waiting, and the next poll tries again. Answers how many it showed.
   */
  async function showWaiting(
    ctx: PluginContext,
    bridge: HueBridge,
    sig: Signal,
    rows: readonly SignalLight[],
    lights: Lights,
    locked: ReadonlySet<string>,
  ): Promise<number> {
    let shown = 0
    const now = ctx.now()
    // Read once, and only when a light is to show.
    let kept: Map<string, SnapLight> | undefined
    for (const r of rows) {
      const l = lights[r.light]
      if (r.snapshot !== null || locked.has(r.light) || l === undefined) continue
      if (l.state.reachable === false) continue
      kept ??= await keptOriginals(ctx, lights)
      // A light still in the colour of a lock whose restore gave up: its kept state is its
      // original, and the signal owes it now, so the poll stops putting it back.
      const original = kept.get(r.light)
      if (!(await put(bridge, r.light, showBody(sig.colour, sig.show, l.state)))) continue
      await ctx.db.batch([
        ctx.db
          .update(signalLights)
          .set({ snapshot: original ?? snapOf(l.state), shownAt: now.toISOString() })
          .where(eq(signalLights.light, r.light)),
        ...(original === undefined
          ? []
          : [ctx.db.delete(keptLights).where(eq(keptLights.light, r.light))]),
      ])
      alerted.set(r.light, now.getTime())
      shown++
    }
    return shown
  }

  /**
   * Ends these signals: each light they show on goes back to its snapshot, with a rule's kept
   * change over it; cleared by `off`, it stays off and comes on next time as it was. A light in a
   * lock is the lock's to put back. Rows go first, so a failed write leaves nothing held.
   * hue.signalCleared goes out once per signal that was there. Answers how many ended.
   */
  async function clearKeys(
    ctx: PluginContext,
    bridge: HueBridge | null,
    keys: readonly string[],
    by: ClearedBy,
  ): Promise<number> {
    if (keys.length === 0) return 0
    // Read, then both deletes in one write: every step runs in the locks' queue, so nothing
    // changes between the two.
    const gone = await ctx.db
      .select({ key: signals.key })
      .from(signals)
      .where(inArray(signals.key, keys))
    const rows = await ctx.db.select().from(signalLights).where(inArray(signalLights.key, keys))
    await ctx.db.batch([
      ctx.db.delete(signals).where(inArray(signals.key, keys)),
      ctx.db.delete(signalLights).where(inArray(signalLights.key, keys)),
    ])
    const locked = await locks.lockLights(ctx)
    let sent = 0
    let failed = 0
    const back = rows.filter((r) => !locked.has(r.light))
    if (back.length > 0) {
      const b = bridge ?? (await bridgeFor(ctx))
      for (const r of back) {
        alerted.delete(r.light)
        const snap = signalSnapOf(r)
        if (snap === undefined) continue
        const goal = withKept(snap, keptStateOf(r.kept))
        if (await put(b, r.light, restoreBody(by === 'off' ? { ...goal, on: false } : goal))) {
          sent++
        } else failed++
      }
    }
    const at = ctx.now().toISOString()
    for (const { key } of gone) ctx.emit(signalCleared, { key, by, at })
    if (gone.length > 0) {
      ctx.log.info({ signals: gone.length, by, sent, failed }, 'signal cleared')
    }
    return gone.length
  }

  /** The signals and their lights' rows, as stored. */
  async function readAll(ctx: PluginContext) {
    const [sigs, rows] = await Promise.all([
      ctx.db.select().from(signals),
      ctx.db.select().from(signalLights),
    ])
    return { sigs, rows }
  }

  return {
    /**
     * hue.signal: the signal's rows first, then each light that is free shows it. The same key
     * again changes that signal: a light it no longer targets goes back, one it still holds keeps
     * its snapshot and takes the new colour. A light another signal holds moves to this one with
     * its snapshot (one original per light); a signal left with no light ends.
     */
    signal: (input: SignalInput, ctx: PluginContext) =>
      locks.serial(async (): Promise<{ shown: number; waiting: number }> => {
        const { target, colour, show, minutes, key } = input
        const bridge = await bridgeFor(ctx)
        const [groups, lights] = await Promise.all([bridge.groups(), bridge.lights()])
        const ids = lightsOf(target, groups, lights)
        const now = ctx.now()
        const { sigs, rows } = await readAll(ctx)
        const byLight = new Map(rows.map((r) => [r.light, r]))
        // This key's lights it no longer targets go back as a clear would.
        const dropped = rows.filter((r) => r.key === key && !ids.includes(r.light))
        // Another signal left with none of its lights ends.
        const taken = new Set(ids)
        const emptied = sigs
          .filter((s) => s.key !== key)
          .filter((s) => {
            const mine = rows.filter((r) => r.key === s.key)
            return mine.length > 0 && mine.every((r) => taken.has(r.light))
          })
          .map((s) => s.key)
        const row = {
          key,
          targetKind: target.kind,
          targetId: target.id,
          colour,
          show,
          until:
            minutes === undefined ? null : new Date(now.getTime() + minutes * 60_000).toISOString(),
          startedAt: sigs.find((s) => s.key === key)?.startedAt ?? now.toISOString(),
        }
        const lightRows = ids.map((light) => {
          const had = byLight.get(light)
          return {
            light,
            key,
            snapshot: had?.snapshot ?? null,
            kept: had?.kept ?? null,
            shownAt: had?.shownAt ?? null,
          }
        })
        await ctx.db.batch([
          ctx.db.insert(signals).values(row).onConflictDoUpdate({ target: signals.key, set: row }),
          ctx.db.delete(signalLights).where(inArray(signalLights.light, ids)),
          ctx.db.insert(signalLights).values(lightRows),
        ])
        const by: ClearedBy = ctx.automation === null ? 'owner' : 'rule'
        // A light this key no longer targets: its own row, cleared as one.
        if (dropped.length > 0) {
          await ctx.db.delete(signalLights).where(
            inArray(
              signalLights.light,
              dropped.map((r) => r.light),
            ),
          )
          const locked = await locks.lockLights(ctx)
          for (const r of dropped) {
            const snap = signalSnapOf(r)
            if (snap === undefined || locked.has(r.light)) continue
            await put(bridge, r.light, restoreBody(withKept(snap, keptStateOf(r.kept))))
          }
        }
        await clearKeys(ctx, bridge, emptied, by)
        const locked = await locks.lockLights(ctx)
        // A light already showing a signal takes the new colour; its snapshot stays.
        for (const r of lightRows) {
          const l = lights[r.light]
          if (r.snapshot === null || l === undefined || locked.has(r.light)) continue
          if (await put(bridge, r.light, showBody(colour, show, { on: true, bri: l.state.bri }))) {
            alerted.set(r.light, now.getTime())
          }
        }
        const fresh = await ctx.db.select().from(signalLights).where(eq(signalLights.key, key))
        await showWaiting(ctx, bridge, row, fresh, lights, locked)
        const after = await ctx.db.select().from(signalLights).where(eq(signalLights.key, key))
        const shown = after.filter((r) => r.snapshot !== null).length
        ctx.log.info({ key, lights: ids.length, shown }, 'signal set')
        return { shown, waiting: after.length - shown }
      }),

    /**
     * hue.clearSignal: by its key, or every signal on a light or on any light of a room or zone.
     * The owner's call (`ctx.automation` null) clears by `owner`, a rule's by `rule`.
     */
    clear: (
      sel: { key?: string | undefined; target?: SignalTarget | undefined },
      ctx: PluginContext,
    ) =>
      locks.serial(async (): Promise<{ cleared: number }> => {
        const by: ClearedBy = ctx.automation === null ? 'owner' : 'rule'
        const { sigs, rows } = await readAll(ctx)
        let keys: string[]
        if (sel.key !== undefined) {
          keys = sigs.some((s) => s.key === sel.key) ? [sel.key] : []
        } else if (sel.target !== undefined) {
          const t = sel.target
          let ids: string[] = [t.id]
          if (t.kind === 'room') {
            const g = (await (await bridgeFor(ctx)).groups())[t.id]
            ids = g?.lights ?? []
          }
          const onIt = new Set(rows.filter((r) => ids.includes(r.light)).map((r) => r.key))
          keys = sigs
            .filter((s) => onIt.has(s.key) || (s.targetKind === t.kind && s.targetId === t.id))
            .map((s) => s.key)
        } else keys = []
        return { cleared: await clearKeys(ctx, null, keys, by) }
      }),

    /**
     * The poll's step, after the locks': clears the signals whose minutes ran out and those whose
     * lights it reads all switched off, shows each waiting light that is free now, and sends a
     * pulsing or flashing signal's breath. Answers whether it changed a light.
     */
    step: (ctx: PluginContext, bridge: HueBridge, lights: Lights) =>
      locks.serial(async (): Promise<boolean> => {
        const { sigs, rows } = await readAll(ctx)
        if (sigs.length === 0 && rows.length === 0) return false
        const now = ctx.now().getTime()
        const known = new Set(sigs.map((s) => s.key))
        // A light's row with no signal (it can't happen, but nothing should hold a light for it).
        const orphans = rows.filter((r) => !known.has(r.key)).map((r) => r.light)
        if (orphans.length > 0) {
          await ctx.db.delete(signalLights).where(inArray(signalLights.light, orphans))
        }
        const due = sigs.filter((s) => s.until !== null && Date.parse(s.until) <= now)
        let changed =
          (await clearKeys(
            ctx,
            bridge,
            due.map((s) => s.key),
            'time',
          )) > 0
        const locked = await locks.lockLights(ctx)
        const live = sigs.filter((s) => !due.includes(s))
        const off = live
          .filter((s) => {
            const showing = rows.filter(
              (r) => r.key === s.key && r.snapshot !== null && !locked.has(r.light),
            )
            return (
              showing.length > 0 &&
              showing.every((r) => {
                const st = lights[r.light]?.state
                const since = r.shownAt === null ? now : Date.parse(r.shownAt)
                return (
                  st !== undefined &&
                  st.reachable !== false &&
                  !st.on &&
                  now - since >= OFF_GRACE_MS
                )
              })
            )
          })
          .map((s) => s.key)
        if ((await clearKeys(ctx, bridge, off, 'off')) > 0) changed = true
        for (const s of live) {
          if (off.includes(s.key)) continue
          const mine = rows.filter((r) => r.key === s.key)
          if ((await showWaiting(ctx, bridge, s, mine, lights, locked)) > 0) changed = true
          if (s.show === 'steady') continue
          const every = s.show === 'pulse' ? PULSE_EVERY_MS : FLASH_EVERY_MS
          for (const r of mine) {
            if (r.snapshot === null || locked.has(r.light)) continue
            if (lights[r.light]?.state.reachable === false) continue
            const last = alerted.get(r.light) ?? -Infinity
            if (now - last < every) continue
            alerted.set(r.light, now)
            await put(bridge, r.light, { alert: s.show === 'pulse' ? 'lselect' : 'select' })
          }
        }
        return changed
      }),

    /**
     * A press of a dimmer or button (#1259): it clears the signals on the lights of the rooms and
     * zones the bridge lists it in. A switch the bridge lists in no room clears every signal: the
     * press is the owner, at home, answering it.
     */
    pressed: (ctx: PluginContext, sensorIds: readonly string[]) =>
      locks.serial(async (): Promise<number> => {
        const { sigs, rows } = await readAll(ctx)
        if (sigs.length === 0) return 0
        const bridge = await bridgeFor(ctx)
        const groups = await bridge.groups()
        const rooms = Object.values(groups).filter(
          (g) =>
            (g.type === 'Room' || g.type === 'Zone') &&
            g.sensors.some((id) => sensorIds.includes(id)),
        )
        let keys: string[]
        if (rooms.length === 0) keys = sigs.map((s) => s.key)
        else {
          const ids = new Set(rooms.flatMap((g) => g.lights))
          keys = [...new Set(rows.filter((r) => ids.has(r.light)).map((r) => r.key))]
        }
        return await clearKeys(ctx, bridge, keys, 'button')
      }),

    /** The signals for the dashboard, oldest first, with their showing and waiting lights. */
    active: async (ctx: PluginContext): Promise<ActiveSignal[]> => {
      const { sigs, rows } = await readAll(ctx)
      return [...sigs]
        .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))
        .map((s) => {
          const mine = rows.filter((r) => r.key === s.key)
          return {
            key: s.key,
            target: { kind: s.targetKind, id: s.targetId },
            colour: s.colour,
            show: s.show,
            until: s.until,
            showing: mine.filter((r) => r.snapshot !== null).map((r) => r.light),
            waiting: mine.filter((r) => r.snapshot === null).map((r) => r.light),
          }
        })
    },

    /** The lights a signal shows on now, for `heldBy` (the game's lights come first). */
    showing: async (ctx: PluginContext): Promise<Set<string>> =>
      new Set(
        (await ctx.db.select().from(signalLights))
          .filter((r) => r.snapshot !== null)
          .map((r) => r.light),
      ),
  }
}

export type Signals = ReturnType<typeof createSignals>
