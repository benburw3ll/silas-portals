// Hue on the server (a port of v0.1's Hue widget and the hub's Hue code, ADR-0012).
// - hue.poll reads the bridge every 10 seconds, as v0.1's widget did, and sends hue.updated when
//   anything the widget shows has changed. Scenes, with their swatches, are read every 10 minutes.
// - The poll keeps the on-for times, and raises hue.onTooLong for a room that has been on
//   longer than the owner's hours (ADR-0015).
// - Room locks (#489) live in lock.ts: the poll keeps each locked room in its colour. Every action
//   that changes a light sends its writes through the locks' `gate` (#1257): an automation's
//   change to a light a lock holds waits for the lock to end, and the call answers as done.
// - Sensors (#511): the poll reads motion sensors and buttons after the lights, and sends
//   hue.motion and hue.buttonPressed for what is new since the last poll.
// - Themes and animations (#938) live in themes.ts and effects.ts: the job hue.effects steps the
//   running animations every second, and any other change to their lights ends them first.
// - The Lights card's all-lights switch (hue.switchAll) saves the lights that are on in
//   hue_all_off as it turns every light off, and puts them back as they were when switched on.
// Logs carry counts, states and sensor ids only, never room, light or sensor names.
import {
  ActionError,
  defineAlert,
  defineCommand,
  defineJob,
  definePlugin,
  failing,
  implement,
  NOT_SET_UP,
  READY,
  type AlertDef,
  type PluginContext,
} from '@silas/sdk'
import { and, eq, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { stateHex } from '../colour.ts'
import {
  apply,
  applyTheme,
  buttonPressed,
  clearSignal,
  cue,
  dashboard,
  deleteTheme,
  isOn,
  lightFor,
  lights as lightsList,
  lock,
  lockChanged,
  mood,
  motion,
  paint,
  rooms,
  roomSwitched,
  roomTimers as roomTimersList,
  setRoomTimer,
  saveTheme,
  sensors,
  set,
  signal,
  signalCleared,
  startEffect,
  status,
  stopEffect,
  switchAll,
  themes as themesList,
  unlock,
  unlockAll,
  updated,
  type Dashboard,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { automations } from './automations.ts'
import { dailyLine } from './daily.ts'
import { createEffects, TICK_SCHEDULE } from './effects.ts'
import { hueGlance } from './glance.ts'
import { createLocks, restoreBody, snapOf, SnapLightSchema, type Gated } from './lock.ts'
import { bridgeConfig, openBridge, type BridgeScene, type Fetch, type HueBridge } from './bridge.ts'
import {
  dashboardOf,
  findLight,
  findScene,
  findSceneByName,
  findTarget,
  kindOf,
  lightNames,
  minutes,
  moodLights,
  moodSystem,
  onFor,
  roomNames,
  sensorKind,
  sensorStep,
  statusOf,
  withHeld,
  type SensorSeen,
  type Groups,
  type Lights,
  type Scenes,
} from './model.ts'
import { miredsFor, xyFor } from './paint.ts'
import { allOff, holds, onSince, type SnapLight } from './schema.ts'
import { LIGHT_ID, lightPut, roomLightIds, sendPaced, type Put } from './send.ts'
import { createSignals } from './signal.ts'
import { createRoomTimers } from './timers.ts'
import { createThemes, themePuts } from './themes.ts'
import { backfill, roomMoment } from './timeline.ts'

/** A sensor's bridge id, as the v1 API numbers them. */
const SENSOR_ID = /^\d{1,4}$/
/** A sensor read this long after the last good one sends no news, only keeps (#511). */
const SENSOR_GAP_MS = 60_000
/** How long the scene list and swatches are kept before the bridge is asked again. */
const SCENES_MS = 10 * 60_000
/** A dashboard younger than this is answered from memory. */
const FRESH_MS = 10_000
/** v0.1's wait before reading a change back from the bridge. */
const VERIFY_MS = 1_500
/** v0.1's widget lists at most this many scenes as /hue buttons. */
const SCENE_BUTTONS = 12
/**
 * hue.updated goes out at least this often while the bridge answers, so an automation's "latest
 * hue.updated at most 5 minutes old" means the bridge was read lately, not that a light changed.
 */
const HEARTBEAT_MS = 60_000
/** How long a hold hue.lightFor hasn't read back yet is left to that call (it runs in seconds). */
const PENDING_MS = 60_000

/** The lights of a room that are on now, with their brightness: what a hold compares. */
function onLights(
  group: { lights: readonly string[] },
  lights: Lights,
): Record<string, number | null> {
  const out: Record<string, number | null> = {}
  for (const id of group.lights) {
    const st = lights[id]?.state
    if (st?.on === true) out[id] = st.bri ?? null
  }
  return out
}

/** Whether a room still shows what a hold set: the same lights on, at the same brightness. */
function sameLights(
  now: Record<string, number | null>,
  held: Record<string, number | null> | null,
): boolean {
  if (held === null) return false
  const a = Object.keys(now)
  const b = Object.keys(held)
  return a.length === b.length && a.every((id) => id in held && held[id] === now[id])
}

const OnTooLongOptions = z.object({
  hours: z
    .number()
    .min(0)
    .max(24)
    .default(3)
    .describe('Hours a room is on before I ask (0 = never)'),
  snoozeMinutes: z.int().min(5).max(720).default(60).describe('Snooze, in minutes'),
})

/** A room's timer (#1240) has its minutes on the room itself, so its warning takes no option. */
const AutoOffOptions = z.object({})

const MoodReply = z.object({
  summary: z.string(),
  lights: z.array(
    z.object({
      id: z.string(),
      on: z.boolean().nullable(),
      bri: z.number().nullable(),
      xy: z.array(z.number()).nullable(),
      ct: z.number().nullable(),
    }),
  ),
})

const utf8 = new TextEncoder()

/**
 * A button's command within Telegram's 64 bytes ("wb:" + it), cut at a character boundary: by
 * code points, so an emoji is never cut in half (Telegram refuses a lone half).
 */
function fitCommand(command: string, maxBytes = 61): string {
  const chars = Array.from(command)
  while (utf8.encode(chars.join('')).length > maxBytes) chars.pop()
  return chars.join('')
}

export interface HueOptions {
  /** The bridge's HTTP; tests pass a fake bridge. */
  fetch?: Fetch
  /** v0.1's pause before reading a change back; tests skip it. */
  sleep?: (ms: number) => Promise<void>
}

export function huePlugin(opts: HueOptions = {}) {
  const fetchFn: Fetch = opts.fetch ?? ((url, init) => fetch(url, init))
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))

  // Per core process: the scene list with swatches and the last dashboard.
  let scenes: { list: Scenes; at: number } | null = null
  let last: Dashboard | null = null
  let lastJson = ''
  /** When hue.updated last went out (ctx.now() ms). */
  let lastEmitAt = -Infinity
  /** The code of the last read's failure, or null when it worked (for the portal's state). */
  let lastFailure: string | null = null
  /** Each sensor's last `lastupdated` and button code (#511), in memory: a restart replays none. */
  const sensorsSeen = new Map<string, SensorSeen>()
  /** The last `/sensors` failure's code, so each kind of failure is logged once. */
  let sensorsFailure: string | null = null
  /** Sensors whose unknown button code was logged, once each. */
  const unknownCodes = new Set<string>()
  /** When `/sensors` was last read (ctx.now() ms): after a longer gap, the next read only keeps. */
  let sensorsReadAt = -Infinity
  /** How many lights hue_all_off holds, read once and then kept by hue.switchAll; null unread. */
  let restorable: number | null = null

  const bridgeFor = (ctx: PluginContext) => openBridge(ctx, fetchFn)
  const roomLocks = createLocks(bridgeFor)
  const lightSignals = createSignals({ bridgeFor, locks: roomLocks })
  const themes = createThemes()
  const animations = createEffects({ bridgeFor, locks: roomLocks, sleep, findTheme: themes.find })
  // A room's own timer (#1240): timers.ts; its alert is defined below with the others.
  const timers = createRoomTimers({
    bridgeFor,
    locks: roomLocks,
    release: (ctx, bridge, room) => animations.release(ctx, bridge, { room }),
    alert: () => autoOff,
  })

  /**
   * The poll's sensor part (#511), after the lights and in its own try: a failed `/sensors` read
   * is logged once per kind of failure and leaves the lights and the locks as the poll left them.
   * Each sensor's news goes out as hue.motion or hue.buttonPressed, with its id, never its name.
   * A read more than SENSOR_GAP_MS after the last good one (the PC slept, the bridge was away)
   * only keeps what the sensors last did, as the first read after start does: no old news.
   */
  async function readSensors(ctx: PluginContext): Promise<void> {
    let list: Awaited<ReturnType<HueBridge['sensors']>>
    try {
      list = await (await bridgeFor(ctx)).sensors()
    } catch (err) {
      if (!(err instanceof ActionError)) throw err
      if (sensorsFailure !== err.code) ctx.log.warn({ error: err.code }, "sensors couldn't be read")
      sensorsFailure = err.code
      return
    }
    sensorsFailure = null
    const now = ctx.now().getTime()
    if (now - sensorsReadAt > SENSOR_GAP_MS) sensorsSeen.clear()
    sensorsReadAt = now
    let motions = 0
    const pressed: string[] = []
    for (const [id, sensor] of Object.entries(list)) {
      if (!SENSOR_ID.test(id) || sensorKind(sensor.type) === null) continue
      const { seen, event } = sensorStep(sensor.type, sensorsSeen.get(id), sensor.state)
      sensorsSeen.set(id, seen)
      if (event?.kind === 'motion') {
        ctx.emit(motion, { sensorId: id, at: event.at })
        motions++
      } else if (event?.kind === 'button') {
        ctx.emit(buttonPressed, { sensorId: id, button: event.button, at: event.at })
        pressed.push(id)
      } else if (event?.kind === 'unknownCode' && !unknownCodes.has(id)) {
        unknownCodes.add(id)
        ctx.log.warn({ sensor: id }, 'a button sent a code the portal does not know')
      }
    }
    if (motions + pressed.length > 0) {
      ctx.log.info({ motions, presses: pressed.length }, 'sensors seen')
    }
    // A press of a dimmer in a signal's room clears it (#1259); the next poll shows the change.
    if (pressed.length > 0) {
      try {
        await lightSignals.pressed(ctx, pressed)
      } catch (err) {
        if (!(err instanceof ActionError)) throw err
        ctx.log.warn(
          { error: err.code },
          'a press did not clear its signal: the bridge did not answer',
        )
      }
    }
  }

  /** The scene list, with each room scene's light states for its swatches; cached. */
  async function readScenes(ctx: PluginContext, bridge: HueBridge, force: boolean) {
    const now = ctx.now().getTime()
    if (!force && scenes !== null && now - scenes.at < SCENES_MS) return scenes.list
    const list = await bridge.scenes()
    const previous = scenes?.list ?? {}
    const out: Scenes = {}
    for (const [id, s] of Object.entries(list)) {
      if (s.group === undefined) {
        out[id] = s
        continue
      }
      const known = previous[id]
      if (known?.lightstates !== undefined && known.lastupdated === s.lastupdated) {
        out[id] = { ...s, lightstates: known.lightstates }
        continue
      }
      const full: BridgeScene | null = await bridge.scene(id).catch(() => null)
      out[id] = full === null ? s : { ...s, lightstates: full.lightstates }
    }
    scenes = { list: out, at: now }
    return out
  }

  const roomRows = (ctx: PluginContext) => ctx.db.select().from(onSince)

  /**
   * A room seen on gets an on-since time, kept until it's seen off; then its alert
   * ends, so the next time it's on the timer (and any "keep on") starts afresh, as in v0.1.
   * Each change sends hue.roomSwitched.
   */
  async function track(ctx: PluginContext, groups: Groups): Promise<void> {
    const known = new Map((await roomRows(ctx)).map((r) => [r.room, r]))
    const now = ctx.now().toISOString()
    for (const [id, g] of Object.entries(groups)) {
      if (g.type !== 'Room' && g.type !== 'Zone') continue
      const row = known.get(id)
      if (g.state?.any_on !== true) {
        if (row === undefined) continue
        const gone = await ctx.db
          .delete(onSince)
          .where(eq(onSince.room, id))
          .returning({ room: onSince.room })
        await ctx.alerts.resolve(onTooLong, id)
        // A room's timer warning (#1240) is over too: the next time on, it starts afresh.
        await ctx.alerts.resolve(autoOff, id)
        // Only the read that removed the row says so: a refresh racing the poll sends nothing.
        // The same goes on the shared timeline (#1402), by the room's id.
        if (gone.length > 0) {
          ctx.emit(roomSwitched, { roomId: id, type: g.type, on: false, at: now })
          await roomMoment(ctx, id, false, now)
        }
      } else if (row === undefined) {
        const added = await ctx.db
          .insert(onSince)
          .values({ room: id, name: g.name, since: now, type: g.type })
          .onConflictDoNothing()
          .returning({ room: onSince.room })
        if (added.length > 0) {
          ctx.emit(roomSwitched, { roomId: id, type: g.type, on: true, at: now })
          await roomMoment(ctx, id, true, now)
        }
      } else if (row.name !== g.name || row.type !== g.type) {
        await ctx.db.update(onSince).set({ name: g.name, type: g.type }).where(eq(onSince.room, id))
      }
    }
  }

  /** Asks about each room on longer than the owner's hours (rooms, not zones). */
  async function checkAlerts(ctx: PluginContext, groups: Groups): Promise<void> {
    const { hours, snoozeMinutes } = await ctx.alerts.options(onTooLong)
    if (hours <= 0) return
    const limit = hours * 3_600_000
    const now = ctx.now().getTime()
    const locked = await roomLocks.lockedTest(ctx)
    // A room with its own timer (#1240) follows that instead of this general ask.
    const timed = await timers.rooms(ctx)
    for (const row of await roomRows(ctx)) {
      const g = groups[row.room]
      // A room under a lock (#489) is meant to stay on.
      if (g?.type !== 'Room' || locked(row.room, g.lights) || timed.has(row.room)) continue
      const age = now - Date.parse(row.since)
      if (age <= limit) continue
      await ctx.alerts.raise(onTooLong, row.room, {
        text: `💡 **${row.name}** has been on for ${onFor(age)}. Turn it off?`,
        buttons: [
          [
            { text: 'Turn off', id: 'off' },
            { text: `Snooze ${minutes(snoozeMinutes)}`, id: 'snooze' },
          ],
          [{ text: 'Keep on until I turn it off', id: 'keep' }],
        ],
      })
    }
  }

  /**
   * Ends hue.lightFor's holds (#160). A room someone changed since (a light switched, the
   * brightness moved) loses its hold at once and stays as they left it; a due one that still
   * shows what the hold set is turned off. A refused or failed turn-off keeps the hold, so the
   * next poll tries again. Answers whether it turned a room off.
   */
  async function endHolds(
    ctx: PluginContext,
    bridge: HueBridge,
    groups: Groups,
    lights: Lights,
  ): Promise<boolean> {
    const rows = await ctx.db.select().from(holds)
    const now = ctx.now().getTime()
    const locked = rows.length > 0 ? await roomLocks.lockedTest(ctx) : () => false
    let off = false
    for (const h of rows) {
      const g = groups[h.room]
      const mine = and(eq(holds.room, h.room), eq(holds.until, h.until))
      // A room under a lock (#489) is the lock's: the hold goes, and turns nothing off.
      if (locked(h.room, g?.lights ?? [])) {
        await ctx.db.delete(holds).where(mine)
        continue
      }
      if (h.lights === null) {
        // A hold hue.lightFor wrote before turning the room on, and never read back (it failed
        // or core stopped): left alone while that call may still run, then it takes what the
        // room shows, or goes when nothing came on.
        if (now - Date.parse(h.createdAt) < PENDING_MS) continue
        const lit = g === undefined ? {} : onLights(g, lights)
        if (Object.keys(lit).length === 0) await ctx.db.delete(holds).where(mine)
        else
          await ctx.db
            .update(holds)
            .set({ lights: lit })
            .where(and(mine, isNull(holds.lights)))
        continue
      }
      if (g === undefined || !sameLights(onLights(g, lights), h.lights)) {
        await ctx.db.delete(holds).where(mine)
        ctx.log.info({ room: h.room }, 'hold dropped: the room was changed')
        continue
      }
      if (Date.parse(h.until) > now) continue
      const error = await bridge.put(`/groups/${h.room}/action`, { on: false })
      if (error !== null) {
        ctx.log.warn({ room: h.room }, 'hold not ended: the bridge refused; trying again')
        continue
      }
      await ctx.db.delete(holds).where(mine)
      ctx.log.info({ room: h.room }, 'hold ended: room off')
      off = true
    }
    return off
  }

  /** Reads the bridge, keeps the on-for times, and sends hue.updated if anything changed. */
  async function refresh(ctx: PluginContext, opts: { scenes?: boolean } = {}): Promise<Dashboard> {
    let next: Dashboard
    let groups: Groups | null = null
    try {
      const bridge = await bridgeFor(ctx)
      // When the lights were asked for: an animation's first step sent while the answer was on
      // its way isn't in it, so it can't tell the animation the room was switched off (#938).
      let readAt = ctx.now().getTime()
      let [g, lights] = await Promise.all([bridge.groups(), bridge.lights()])
      if (await endHolds(ctx, bridge, g, lights)) {
        readAt = ctx.now().getTime()
        ;[g, lights] = await Promise.all([bridge.groups(), bridge.lights()])
      }
      // Locked rooms (#489): each due light set back to the lock's colour, ended locks put back.
      if (await roomLocks.step(ctx, bridge, g, lights)) {
        readAt = ctx.now().getTime()
        ;[g, lights] = await Promise.all([bridge.groups(), bridge.lights()])
      }
      // Signals (#1259), one level below: cleared ones put back, waiting ones shown once free.
      if (await lightSignals.step(ctx, bridge, lights)) {
        readAt = ctx.now().getTime()
        ;[g, lights] = await Promise.all([bridge.groups(), bridge.lights()])
      }
      groups = g
      animations.observe(lights, readAt)
      const sceneList = await readScenes(ctx, bridge, opts.scenes === true)
      await track(ctx, g)
      // A room's own timer (#1240), from the on-for times just kept.
      if (await timers.step(ctx, bridge, g)) {
        ;[g, lights] = await Promise.all([bridge.groups(), bridge.lights()])
        groups = g
        await track(ctx, g)
      }
      next = dashboardOf({
        groups: g,
        lights,
        scenes: sceneList,
        onSince: new Map((await roomRows(ctx)).map((r) => [r.room, r.since])),
        updatedAt: ctx.now().toISOString(),
        error: null,
        effects: await animations.running(ctx),
      })
      lastFailure = null
    } catch (err) {
      if (!(err instanceof ActionError)) throw err
      // Keep showing the last state, marked with why it's stale.
      next =
        last === null
          ? {
              ...dashboardOf({
                groups: {},
                lights: {},
                scenes: {},
                onSince: new Map(),
                updatedAt: null,
                error: null,
              }),
            }
          : { ...last }
      next.error = err.message
      next.effects = await animations.running(ctx)
      lastFailure = err.code
    }
    // Which lights the game holds now (#1257) and which a signal shows on (#1259), true to the
    // rows at this read, and the signals.
    next = await withHolds(ctx, next)
    next.restorable = await restorableCount(ctx)
    last = next
    const json = JSON.stringify({ ...next, updatedAt: null })
    const at = ctx.now().getTime()
    const changed = json !== lastJson
    // A failing bridge's state isn't sent again: its last hue.updated grows old.
    if (changed || (next.error === null && at - lastEmitAt >= HEARTBEAT_MS)) {
      lastJson = json
      lastEmitAt = at
      ctx.emit(updated, next)
      if (changed) {
        ctx.log.info(
          { rooms: next.rooms.length, on: next.lightsOn, error: next.error !== null },
          'lights changed',
        )
      }
    }
    if (groups !== null) await checkAlerts(ctx, groups)
    return next
  }

  /** The lights the all-lights switch saved, as stored; a light that doesn't read is left out. */
  async function savedLights(ctx: PluginContext): Promise<Record<string, SnapLight>> {
    const [row] = await ctx.db.select().from(allOff).where(eq(allOff.id, 1))
    const out: Record<string, SnapLight> = {}
    const raw: unknown = row?.snapshot
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out
    for (const [id, value] of Object.entries(raw)) {
      const parsed = SnapLightSchema.safeParse(value)
      if (LIGHT_ID.test(id) && parsed.success) out[id] = snapOf(parsed.data)
    }
    return out
  }

  async function restorableCount(ctx: PluginContext): Promise<number> {
    restorable ??= Object.keys(await savedLights(ctx)).length
    return restorable
  }

  async function current(ctx: PluginContext): Promise<Dashboard> {
    const updatedAt = last?.updatedAt
    if (last !== null && last.error === null && updatedAt !== null && updatedAt !== undefined) {
      // Fresh lights, with the locks as they are now: a lock since the read holds its lights.
      if (ctx.now().getTime() - Date.parse(updatedAt) < FRESH_MS) {
        return await withHolds(ctx, last)
      }
    }
    return await refresh(ctx)
  }

  /** The dashboard with each light's `heldBy` and the signals, as the rows are now. */
  async function withHolds(ctx: PluginContext, d: Dashboard): Promise<Dashboard> {
    const held = withHeld(d, await roomLocks.heldLights(ctx), await lightSignals.showing(ctx))
    return await timers.decorate(ctx, { ...held, signals: await lightSignals.active(ctx) })
  }

  /**
   * Sends the writes the locks' gate let through when it held some back or split a room
   * (#1257): paced, one refused doesn't stop the rest, and all refused is the bridge refusing.
   */
  async function sendFree(bridge: HueBridge, gated: Gated): Promise<void> {
    const refused = await sendPaced(bridge, gated.send, sleep)
    if (gated.send.length > 0 && refused === gated.send.length) {
      throw new ActionError('bridge_refused', "The Hue bridge didn't take the change.", 422)
    }
  }

  /** The light ids of these writes, for those that write one light. */
  const lightsOf = (puts: readonly Put[]) =>
    puts.flatMap((p) => /^\/lights\/(\d{1,4})\/state$/.exec(p.path)?.[1] ?? [])

  const roomName = async (ctx: PluginContext, id: string) =>
    (await ctx.db.select().from(onSince).where(eq(onSince.room, id)))[0]?.name ?? `Room ${id}`

  const onTooLong: AlertDef<typeof OnTooLongOptions> = defineAlert({
    name: 'hue.onTooLong',
    title: 'A room has been on too long',
    description:
      'Asks over Telegram whether to turn off a room that has been on for longer than the set hours.',
    options: OnTooLongOptions,
    onButton: async ({ key, button }, ctx) => {
      const name = await roomName(ctx, key)
      if (button === 'off') {
        const bridge = await bridgeFor(ctx)
        await animations.release(ctx, bridge, { room: key })
        const error = await bridge.put(`/groups/${key}/action`, { on: false })
        if (error !== null)
          throw new ActionError('bridge_refused', `Couldn't turn off ${name}: ${error}`)
        const gone = await ctx.db
          .delete(onSince)
          .where(eq(onSince.room, key))
          .returning({ type: onSince.type })
        // The poll finds no row once it's gone, so the off is said here, as the poll would.
        const type = gone[0]?.type
        if (type === 'Room' || type === 'Zone') {
          const at = ctx.now().toISOString()
          ctx.emit(roomSwitched, { roomId: key, type, on: false, at })
          await roomMoment(ctx, key, false, at)
        }
        return { text: `✅ ${name} turned off.`, resolve: true }
      }
      if (button === 'keep') {
        return {
          text: `💡 Keeping ${name} on. I won't ask again until it's been turned off.`,
          mute: true,
        }
      }
      const { snoozeMinutes } = await ctx.alerts.options(onTooLong)
      return {
        text: `⏰ Keeping ${name} on. I'll ask again in ${minutes(snoozeMinutes)} if it's still on.`,
        snoozeMinutes,
      }
    },
  })

  // A room's own timer's warning (#1240): sent once, a few minutes before the off, only for a
  // room the owner gave a timer with a warning.
  const autoOff: AlertDef<typeof AutoOffOptions> = defineAlert({
    name: 'hue.autoOff',
    title: "A room's timer is about to turn it off",
    description:
      'Warns over Telegram a few minutes before a room with its own timer turns off, with Keep on and Turn off now.',
    options: AutoOffOptions,
    onButton: (press, ctx) => timers.onButton(press, ctx),
  })

  return definePlugin({
    manifest,
    knows: { dailyLine },
    // The shared timeline (#1402, timeline.ts): rooms on and off by id, written as they happen;
    // Hue keeps no history, so its backfill has nothing to rebuild.
    timeline: { backfill },
    // The rail's line (#1272): how many lights are on, from the poll's last read (glance.ts).
    glance: hueGlance(dailyLine, () => last),
    // Needs setup without a usable bridge secret; failing while the last read failed (#206).
    // The poll reads the bridge every 10 seconds, so its last answer is fresh enough.
    // The cause is Hue's own sentence, never the bridge's words (#206): they reach Silas's turn.
    status: async (ctx) => {
      await bridgeConfig(ctx)
      // Not set up at the last poll, but the bridge is stored now: the next poll reads it.
      if (lastFailure === null || lastFailure === NOT_SET_UP) return READY
      return failing(
        lastFailure === 'bridge_refused'
          ? 'The Hue bridge refuses to answer: check its key in hue.bridge.'
          : "The Hue bridge isn't answering.",
      )
    },
    actions: [
      implement(status, async (_input, ctx) => {
        const bridge = await bridgeFor(ctx)
        const [groups, lights, list] = await Promise.all([
          bridge.groups(),
          bridge.lights(),
          bridge.scenes(),
        ])
        return statusOf(groups, lights, list)
      }),

      implement(set, async ({ target, power, brightness, scene }, ctx) => {
        const bridge = await bridgeFor(ctx)
        const [groups, lights] = await Promise.all([bridge.groups(), bridge.lights()])
        const hit = findTarget(groups, lights, target)
        if (hit === null) {
          throw new ActionError(
            'not_found',
            `No room or light named "${target}". Rooms: ${roomNames(groups)}`,
            404,
          )
        }
        const body: { on?: boolean; bri?: number; scene?: string } = {}
        if (power !== undefined) body.on = power === 'on'
        if (brightness !== undefined) {
          body.bri = Math.max(1, Math.min(254, Math.round(brightness * 2.54)))
          if (body.on !== false) body.on = true
        }
        if (scene !== undefined) {
          if (hit.kind !== 'group') {
            throw new ActionError('not_a_room', 'Scenes apply to rooms, not single lights')
          }
          const id = findScene(await bridge.scenes(), scene, hit.id)
          if (id === null) throw new ActionError('not_found', `No scene "${scene}"`, 404)
          body.scene = id
        }
        if (Object.keys(body).length === 0)
          throw new ActionError('nothing_to_change', 'Nothing to change')
        // A running animation over these lights would undo the change: it ends first.
        await animations.release(
          ctx,
          bridge,
          hit.kind === 'group'
            ? { room: hit.id, lights: groups[hit.id]?.lights ?? [] }
            : { lights: [hit.id] },
        )
        const path = hit.kind === 'group' ? `/groups/${hit.id}/action` : `/lights/${hit.id}/state`
        const gated = await roomLocks.gate(ctx, bridge, [{ path, body }])
        const requested = { ...body, ...(scene === undefined ? {} : { scene }) }
        let verifiedState: { any_on?: boolean; all_on?: boolean; on?: boolean; bri?: number }
        let isOn: boolean
        if (!gated.whole) {
          // A rule's change with some lights held by a lock (#1257): the free ones are read back.
          await sendFree(bridge, gated)
          const sent = lightsOf(gated.send)
          if (sent.length > 0) await sleep(VERIFY_MS)
          const after = sent.length > 0 ? await bridge.lights() : {}
          const lit = sent.filter((id) => after[id]?.state.on === true)
          isOn = lit.length > 0
          verifiedState =
            sent.length === 0 ? {} : { any_on: isOn, all_on: lit.length === sent.length }
          const verified = sent.length === 0 || body.on === undefined || isOn === body.on
          ctx.log.info({ kind: hit.kind, verified, kept: gated.kept.size }, 'lights set')
          await refresh(ctx)
          return {
            ok: verified,
            target: hit.name,
            type: hit.kind,
            requested,
            verified_state: verifiedState,
            ...(verified ? {} : { error: 'Bridge accepted the command but state did not change' }),
          }
        }
        const error = await bridge.put(path, body)
        if (error !== null) throw new ActionError('bridge_refused', error, 422)
        await sleep(VERIFY_MS)
        if (hit.kind === 'group') {
          const g = await bridge.group(hit.id)
          isOn = g?.state?.any_on === true
          verifiedState = {
            ...(g?.state === undefined ? {} : { any_on: g.state.any_on, all_on: g.state.all_on }),
            ...(g?.action?.bri === undefined ? {} : { bri: g.action.bri }),
          }
        } else {
          const l = await bridge.light(hit.id)
          isOn = l?.state.on === true
          verifiedState = {
            ...(l === null ? {} : { on: l.state.on }),
            ...(l?.state.bri === undefined ? {} : { bri: l.state.bri }),
          }
        }
        const verified = body.on === undefined || isOn === body.on
        ctx.log.info({ kind: hit.kind, verified }, 'lights set')
        await refresh(ctx)
        return {
          ok: verified,
          target: hit.name,
          type: hit.kind,
          requested,
          verified_state: verifiedState,
          ...(verified ? {} : { error: 'Bridge accepted the command but state did not change' }),
        }
      }),

      implement(paint, async ({ lights: wanted }, ctx) => {
        const bridge = await bridgeFor(ctx)
        const lights = await bridge.lights()
        // Every light is checked before any is changed, so a request it refuses changes nothing.
        const plans: { id: string; name: string; body: Record<string, unknown> }[] = []
        const skipped: string[] = []
        for (const w of wanted) {
          const hit = findLight(lights, w.light)
          if (hit === undefined) {
            throw new ActionError(
              'not_found',
              `No light named "${w.light}". Lights: ${lightNames(lights)}`,
              404,
            )
          }
          const [id, l] = hit
          const name = l.name.trim()
          const kind = kindOf(l)
          if (w.color !== undefined && w.kelvin !== undefined) {
            throw new ActionError('colour_and_white', `Give ${name} a colour or a white, not both.`)
          }
          // Black would light it up white; dark means off.
          if (w.color === '#000000') {
            throw new ActionError(
              'black',
              `Black isn't a colour a light can show: for ${name} off, give on: false.`,
            )
          }
          if (w.color !== undefined && kind !== 'color') {
            const can = kind === 'ambiance' ? 'only whites (give kelvin)' : 'only brightness'
            throw new ActionError('cannot_show', `${name} can't show a colour: it does ${can}.`)
          }
          if (w.kelvin !== undefined && kind === 'dimmable') {
            throw new ActionError(
              'cannot_show',
              `${name} can't change its white: it does only brightness.`,
            )
          }
          const body: Record<string, unknown> = {}
          if (w.on !== undefined) body.on = w.on
          if (w.on !== false) {
            if (w.brightness !== undefined) {
              body.bri = Math.max(1, Math.min(254, Math.round(w.brightness * 2.54)))
            }
            if (w.color !== undefined) body.xy = xyFor(w.color.toLowerCase(), l)
            if (w.kelvin !== undefined) body.ct = miredsFor(w.kelvin, l)
          }
          if (Object.keys(body).length === 0) {
            throw new ActionError('nothing_to_change', `Nothing to change for ${name}.`)
          }
          // A colour or brightness turns the light on, as the bridge expects.
          body.on ??= true
          if (l.state.reachable === false) skipped.push(name)
          else plans.push({ id, name, body: { ...body, transitiontime: 4 } })
        }
        const errors = new Map<string, string>()
        if (plans.length > 0) {
          await animations.release(ctx, bridge, { lights: plans.map((p) => p.id) })
        }
        // A rule's change to a light a lock holds waits for the lock (#1257): done, not sent.
        const gated = await roomLocks.gate(
          ctx,
          bridge,
          plans.map((p) => lightPut(p.id, p.body)),
        )
        const going = new Set(lightsOf(gated.send))
        const sending = plans.filter((p) => going.has(p.id))
        for (const p of sending) {
          // A light the bridge refuses, or that it couldn't be reached for, doesn't stop the rest.
          try {
            const error = await bridge.put(`/lights/${p.id}/state`, p.body)
            if (error !== null) errors.set(p.id, error)
          } catch (err) {
            if (!(err instanceof ActionError)) throw err
            errors.set(p.id, err.message)
          }
        }
        // Read back, as hue.set does.
        if (sending.length > 0) await sleep(VERIFY_MS)
        const after = sending.length > 0 ? await bridge.lights() : {}
        const painted = plans.map((p) => {
          if (!going.has(p.id)) return { light: p.name, on: p.body.on === true, verified: true }
          const st = after[p.id]?.state
          const on = st?.on === true
          const error = errors.get(p.id)
          const bri = st?.bri
          return {
            light: p.name,
            on,
            ...(bri === undefined ? {} : { bri_pct: Math.round(bri / 2.54) }),
            // `on` is true only when the light was read back, so `st` is there.
            ...(on && (st.colormode === 'xy' || st.colormode === 'hs')
              ? { color: stateHex(st) }
              : {}),
            ...(on && st.colormode === 'ct' && st.ct !== undefined
              ? { kelvin: Math.round(1_000_000 / st.ct) }
              : {}),
            verified: error === undefined && st !== undefined && on === p.body.on,
            ...(error === undefined ? {} : { error }),
          }
        })
        const ok = painted.length > 0 && painted.every((p) => p.verified)
        ctx.log.info({ painted: painted.length, skipped: skipped.length, ok }, 'lights painted')
        if (plans.length > 0) await refresh(ctx)
        return {
          ok,
          painted,
          skipped_unreachable: skipped,
          ...(ok
            ? {}
            : {
                error:
                  painted.length === 0
                    ? 'No reachable lights were changed'
                    : 'The bridge did not carry out every change',
              }),
        }
      }),

      implement(mood, async ({ description }, ctx) => {
        const bridge = await bridgeFor(ctx)
        const [groups, lights] = await Promise.all([bridge.groups(), bridge.lights()])
        const reply = await ctx.ai.askJson(MoodReply, {
          model: 'claude-sonnet-5-5',
          effort: 'low',
          maxTokens: 4_000,
          system: moodSystem(moodLights(groups, lights)),
          messages: [{ role: 'user', content: description }],
        })
        let skipped = 0
        await animations.release(ctx, bridge, { lights: reply.output.lights.map((x) => x.id) })
        const puts: Put[] = []
        for (const x of reply.output.lights) {
          const light = lights[x.id]
          if (light === undefined || light.state.reachable === false) {
            skipped++
            continue
          }
          const kind = kindOf(light)
          const state: Record<string, unknown> = { transitiontime: 4 }
          if (x.on !== null) state.on = x.on
          if (x.on !== false) {
            if (x.bri !== null) state.bri = Math.max(1, Math.min(254, Math.round(x.bri)))
            const [cx, cy] = x.xy ?? []
            const unit = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 10_000) / 10_000
            if (cx !== undefined && cy !== undefined && x.xy?.length === 2 && kind === 'color') {
              state.xy = [unit(cx), unit(cy)]
            } else if (x.ct !== null && kind !== 'dimmable') {
              state.ct = Math.max(153, Math.min(500, Math.round(x.ct)))
            }
          }
          puts.push(lightPut(x.id, state))
        }
        // A rule's change to a light a lock holds waits for the lock (#1257); it counts as done.
        // Paced like every other write here; a light the bridge refuses (one left off, say, given
        // a colour and no "on") didn't change.
        const gated = await roomLocks.gate(ctx, bridge, puts)
        const refused = await sendPaced(bridge, gated.send, sleep)
        const changed = puts.length - refused
        ctx.log.info({ changed, refused, skipped, usd: reply.usd }, 'mood applied')
        await refresh(ctx)
        const error =
          changed === 0
            ? 'No reachable lights were changed'
            : refused > 0
              ? `The bridge refused ${String(refused)} ${refused === 1 ? 'light' : 'lights'}`
              : null
        return {
          ok: changed > 0,
          result: reply.output.summary,
          lights_changed: changed,
          skipped_unreachable: skipped,
          ...(error === null ? {} : { error }),
        }
      }),

      implement(dashboard, (_input, ctx) => current(ctx)),

      implement(apply, async ({ kind, id, on, bri, hue, sat, ct, scene }, ctx) => {
        const bridge = await bridgeFor(ctx)
        const body: Record<string, unknown> = {}
        if (scene !== undefined) {
          if (kind !== 'room')
            throw new ActionError('not_a_room', 'Scenes apply to rooms, not single lights')
          body.scene = scene
        }
        if (on !== undefined) body.on = on
        if (bri !== undefined) body.bri = bri
        if (hue !== undefined) body.hue = hue
        if (sat !== undefined) body.sat = sat
        if (ct !== undefined) body.ct = ct
        if (Object.keys(body).length === 0)
          throw new ActionError('nothing_to_change', 'Nothing to change')
        // A colour or brightness turns the light on, as the bridge expects.
        if (body.on === undefined && body.scene === undefined) body.on = true
        await animations.release(ctx, bridge, kind === 'room' ? { room: id } : { lights: [id] })
        const path = kind === 'room' ? `/groups/${id}/action` : `/lights/${id}/state`
        const gated = await roomLocks.gate(ctx, bridge, [{ path, body }])
        if (gated.whole) {
          const error = await bridge.put(path, body)
          if (error !== null) throw new ActionError('bridge_refused', error, 422)
        } else await sendFree(bridge, gated)
        return await refresh(ctx)
      }),

      // The Lights card's all-lights switch. Off: the lights that are on (and reachable) are
      // saved as they are, then every light goes off; with none on, an earlier save is kept, so
      // on still brings back what was on. On: the saved lights are put back as they were, paced,
      // and the save goes; with none saved, every light comes on.
      // A rule's switch leaves the lights a lock holds to their lock (#1257): they aren't saved,
      // and their change waits for the lock to end.
      implement(switchAll, async ({ on }, ctx) => {
        const bridge = await bridgeFor(ctx)
        /** Every light on or off, the bridge's group 0, through the locks' gate. */
        const all = async (gated: Gated, body: Record<string, unknown>) => {
          if (gated.whole) {
            const error = await bridge.put('/groups/0/action', body)
            if (error !== null) throw new ActionError('bridge_refused', error, 422)
          } else await sendFree(bridge, gated)
        }
        if (!on) {
          const lights = await bridge.lights()
          const off = { on: false }
          const gated = await roomLocks.gate(ctx, bridge, [{ path: '/groups/0/action', body: off }])
          const saved: Record<string, SnapLight> = {}
          for (const [id, l] of Object.entries(lights)) {
            if (gated.kept.has(id)) continue
            if (LIGHT_ID.test(id) && l.state.on && l.state.reachable !== false) {
              saved[id] = snapOf(l.state)
            }
          }
          const count = Object.keys(saved).length
          if (count > 0) {
            const row = { snapshot: saved, at: ctx.now().toISOString() }
            await ctx.db
              .insert(allOff)
              .values({ id: 1, ...row })
              .onConflictDoUpdate({ target: allOff.id, set: row })
            restorable = count
          }
          await animations.release(ctx, bridge, { room: '0' })
          await all(gated, off)
          ctx.log.info({ saved: count }, 'all lights off')
          return await refresh(ctx)
        }
        const saved = await savedLights(ctx)
        const ids = Object.keys(saved)
        if (ids.length === 0) {
          const body = { on: true }
          const gated = await roomLocks.gate(ctx, bridge, [{ path: '/groups/0/action', body }])
          await animations.release(ctx, bridge, { room: '0' })
          await all(gated, body)
          ctx.log.info({ saved: 0 }, 'all lights on')
          return await refresh(ctx)
        }
        const lights = await bridge.lights()
        const known = ids.filter((id) => lights[id] !== undefined)
        await animations.release(ctx, bridge, { lights: known })
        const gated = await roomLocks.gate(
          ctx,
          bridge,
          known.flatMap((id) => {
            const snap = saved[id]
            return snap === undefined ? [] : [lightPut(id, restoreBody({ ...snap, on: true }))]
          }),
        )
        const puts = gated.send
        const refused = await sendPaced(bridge, puts, sleep)
        // Every write refused: the save stays, so the switch can try again.
        if (puts.length > 0 && refused === puts.length) {
          throw new ActionError(
            'bridge_refused',
            "The Hue bridge didn't turn the lights back on.",
            422,
          )
        }
        await ctx.db.delete(allOff).where(eq(allOff.id, 1))
        restorable = 0
        ctx.log.info({ lights: puts.length, refused }, 'all lights back')
        return await refresh(ctx)
      }),

      // For automations (#160): on for a while, never over a light someone turned on.
      implement(lightFor, async ({ roomId, minutes: mins, brightness }, ctx) => {
        const bridge = await bridgeFor(ctx)
        const until = new Date(ctx.now().getTime() + mins * 60_000).toISOString()
        const [groups, lights] = await Promise.all([bridge.groups(), bridge.lights()])
        const g = groups[roomId]
        if (g === undefined || (g.type !== 'Room' && g.type !== 'Zone')) {
          throw new ActionError('not_found', 'No such room or zone.', 404)
        }
        // A room under a lock (#489) is the lock's.
        if ((await roomLocks.lockedTest(ctx))(roomId, g.lights)) {
          return { changed: false, extended: false, until: null }
        }
        const [held] = await ctx.db.select().from(holds).where(eq(holds.room, roomId))
        const lit = onLights(g, lights)
        // Still as this plugin left it: a second call extends the hold, never shortens it.
        if (held !== undefined && Object.keys(lit).length > 0 && sameLights(lit, held.lights)) {
          const later = held.until > until ? held.until : until
          const kept = await ctx.db
            .update(holds)
            .set({ until: later })
            .where(and(eq(holds.room, roomId), eq(holds.until, held.until)))
            .returning({ room: holds.room })
          // The poll ended it meanwhile: nothing is held now.
          if (kept.length === 0) return { changed: false, extended: false, until: null }
          ctx.log.info({ room: roomId, minutes: mins }, 'hold extended')
          return { changed: false, extended: true, until: later }
        }
        // Any light on: someone else's, so nothing changes and nothing is held.
        if (Object.keys(lit).length > 0) return { changed: false, extended: false, until: null }
        const body: Record<string, unknown> = { on: true }
        if (brightness !== undefined) {
          body.bri = Math.max(1, Math.min(254, Math.round(brightness * 2.54)))
        }
        // The hold is written first, so a room this turns on always has one, even if core stops
        // right after; the poll fills in a hold that was never read back (endHolds).
        const mine = and(eq(holds.room, roomId), eq(holds.until, until))
        const row = { room: roomId, until, lights: null, createdAt: ctx.now().toISOString() }
        await ctx.db.insert(holds).values(row).onConflictDoUpdate({ target: holds.room, set: row })
        let error: string | null
        try {
          error = await bridge.put(`/groups/${roomId}/action`, body)
        } catch (err) {
          await ctx.db.delete(holds).where(mine)
          throw err
        }
        if (error !== null) {
          await ctx.db.delete(holds).where(mine)
          throw new ActionError('bridge_refused', error, 422)
        }
        await sleep(VERIFY_MS)
        let set: Record<string, number | null>
        try {
          set = onLights(g, await bridge.lights())
        } catch (err) {
          if (!(err instanceof ActionError)) throw err
          // Not read back: the hold stays, and the poll reads the room for it.
          ctx.log.warn({ room: roomId }, 'room held on, not read back yet')
          return { changed: true, extended: false, until }
        }
        if (Object.keys(set).length === 0) {
          // Nothing came on (every light unreachable): nothing to hold.
          await ctx.db.delete(holds).where(mine)
          await refresh(ctx)
          return { changed: false, extended: false, until: null }
        }
        await ctx.db
          .update(holds)
          .set({ lights: set })
          .where(and(mine, isNull(holds.lights)))
        ctx.log.info(
          { room: roomId, minutes: mins, lights: Object.keys(set).length },
          'room held on',
        )
        await refresh(ctx)
        return { changed: true, extended: false, until }
      }),

      // Room locks and cues (#489), for the nudge engine, the hub and cli: lock.ts.
      implement(lock, async (input, ctx) => {
        // An animation over the lock's lights goes first, put back, so the lock's snapshot is the
        // room's real look and not one of its frames.
        const bridge = await bridgeFor(ctx)
        if (input.room !== undefined) {
          await animations.release(ctx, bridge, { room: input.room }, true)
        }
        if (input.lights !== undefined) {
          await animations.release(ctx, bridge, { lights: input.lights }, true)
        }
        return await roomLocks.lock(input, ctx)
      }),
      implement(unlock, ({ key }, ctx) => roomLocks.unlock(key, ctx)),
      implement(unlockAll, (_input, ctx) => roomLocks.unlockAll(ctx)),

      // Signals (#1259): signal.ts. An animation over the signal's lights ends first, put back,
      // so the signal's snapshot is the room's real look.
      implement(signal, async (input, ctx) => {
        const bridge = await bridgeFor(ctx)
        await animations.release(
          ctx,
          bridge,
          input.target.kind === 'room' ? { room: input.target.id } : { lights: [input.target.id] },
          true,
        )
        const out = await lightSignals.signal(input, ctx)
        await refresh(ctx)
        return out
      }),
      // A room's own timer (#1240): timers.ts.
      implement(roomTimersList, (_input, ctx) => timers.list(ctx)),
      implement(setRoomTimer, async (input, ctx) => {
        const out = await timers.set(input, ctx)
        await refresh(ctx)
        return out
      }),
      implement(clearSignal, async (input, ctx) => {
        const out = await lightSignals.clear(input, ctx)
        if (out.cleared > 0) await refresh(ctx)
        return out
      }),
      implement(cue, async ({ room, strength }, ctx) => {
        await animations.release(ctx, await bridgeFor(ctx), { room })
        return await roomLocks.cue(room, strength, ctx)
      }),

      // Light themes and animations (#938): themes.ts and effects.ts.
      implement(themesList, (_input, ctx) => themes.list(ctx)),
      implement(applyTheme, async ({ room, theme: id }, ctx) => {
        const theme = await themes.find(ctx, id)
        if (theme === null) throw new ActionError('unknown_theme', 'There is no such theme.', 404)
        const bridge = await bridgeFor(ctx)
        const [groups, lights] = await Promise.all([bridge.groups(), bridge.lights()])
        const ids = roomLightIds(room, groups, lights)
        if (ids === null) throw new ActionError('not_found', 'No such room or zone.', 404)
        // The owner is told; a rule's theme paints the free lights now and the held ones after
        // their lock (#1257).
        if (ctx.automation === null && (await roomLocks.lockedTest(ctx))(room, ids)) {
          throw new ActionError(
            'locked',
            'That room is under a lock: its lights stay as they are until the lock ends.',
            409,
          )
        }
        await animations.release(ctx, bridge, { room, lights: ids })
        const gated = await roomLocks.gate(ctx, bridge, themePuts(theme, ids, lights))
        const refused = await sendPaced(bridge, gated.send, sleep)
        ctx.log.info(
          { room, lights: gated.send.length, kept: gated.kept.size, refused },
          'theme applied',
        )
        return await refresh(ctx)
      }),
      implement(saveTheme, (input, ctx) => themes.save(input, ctx)),
      implement(deleteTheme, ({ id }, ctx) => themes.remove(id, ctx)),
      implement(startEffect, async (input, ctx) => {
        const out = await animations.start(input, ctx)
        if (out.started) await refresh(ctx)
        return out
      }),
      implement(stopEffect, async ({ room, restore }, ctx) => {
        const out = await animations.stop(room, restore, ctx)
        if (out.stopped) await refresh(ctx)
        return out
      }),

      implement(rooms, async (_input, ctx) => {
        const groups = await (await bridgeFor(ctx)).groups()
        return {
          choices: Object.entries(groups)
            .filter(([id, g]) => /^\d{1,4}$/.test(id) && (g.type === 'Room' || g.type === 'Zone'))
            .slice(0, 200)
            .map(([id, g]) => ({
              id,
              label: g.type === 'Zone' ? `${g.name.trim()} (zone)` : g.name.trim(),
            })),
        }
      }),
      // Every light by its bridge name (#642), for Red Light's list of bulbs: names, a kind and two
      // booleans, nothing more.
      implement(isOn, async ({ kind, id }, ctx) => {
        const d = await current(ctx)
        if (kind === 'room') return { on: d.rooms.find((r) => r.id === id)?.anyOn ?? false }
        const light = d.rooms.flatMap((r) => r.lights).find((l) => l.id === id)
        return { on: light !== undefined && light.on && light.reachable }
      }),
      implement(lightsList, async (_input, ctx) => {
        const bridge = await bridgeFor(ctx)
        const [groups, all] = await Promise.all([bridge.groups(), bridge.lights()])
        const held = await roomLocks.heldLights(ctx)
        const roomOf = (id: string) =>
          Object.values(groups)
            .find((g) => g.type === 'Room' && g.lights.includes(id))
            ?.name.trim() ?? null
        return {
          choices: Object.entries(all)
            .filter(([id]) => /^\d{1,4}$/.test(id))
            .slice(0, 200)
            .map(([id, l]) => ({
              id,
              label: l.name.trim(),
              room: roomOf(id),
              kind: kindOf(l),
              reachable: l.state.reachable !== false,
              locked: held.has(id),
            })),
        }
      }),
      // The motion sensors and buttons by their bridge names (#511), for an automation's setting.
      implement(sensors, async ({ kind }, ctx) => {
        const list = await (await bridgeFor(ctx)).sensors()
        return {
          choices: Object.entries(list)
            .filter(([id, s]) => {
              const k = sensorKind(s.type)
              return SENSOR_ID.test(id) && k !== null && (kind === undefined || k === kind)
            })
            .slice(0, 200)
            .map(([id, s]) => ({ id, label: s.name.trim() })),
        }
      }),
    ],
    events: [updated, roomSwitched, lockChanged, motion, buttonPressed, signalCleared],
    automations,
    // A message with a room or light name, as last read, gets these tools (#140). Of the scene
    // names, only those of two words or more: one-word ones ("Read", "Relax") are common words.
    terms: () =>
      (last?.rooms ?? []).flatMap((r) => [
        r.name,
        ...r.lights.map((l) => l.name),
        ...r.scenes.map((s) => s.name).filter((n) => n.trim().split(/\s+/).length > 1),
      ]),
    jobs: [
      defineJob({
        name: 'hue.poll',
        description:
          'Reads the lights every 10 seconds, keeps on-for times and alerts, then reads the motion sensors and buttons.',
        schedule: '*/10 * * * * *',
        catchUp: false,
        quiet: true,
        timeoutMs: 60_000,
        run: async (ctx) => {
          await refresh(ctx)
          // Only the poll reads the sensors: an action's re-read sends no sensor events. Not
          // when the lights' read just failed: the bridge is away, and a second wait helps none.
          if (lastFailure === null) await readSensors(ctx)
        },
      }),
      defineJob({
        name: 'hue.effects',
        description:
          "Steps the running light animations every second, within the bridge's limits; does nothing while none runs.",
        schedule: TICK_SCHEDULE,
        catchUp: false,
        quiet: true,
        timeoutMs: 30_000,
        run: (ctx) => animations.tick(ctx),
      }),
    ],
    commands: [
      defineCommand({
        command: 'hue',
        description: 'The lights: on, off or a scene by name',
        run: async (arg, ctx) => {
          const a = arg.trim()
          const bridge = await bridgeFor(ctx)
          if (a === '') {
            const names = [...new Set(Object.values(await bridge.scenes()).map((s) => s.name))]
            return {
              text: 'Usage: /hue on | off | <scene name>',
              buttons: [
                [
                  { text: 'On', command: '/hue on' },
                  { text: 'Off', command: '/hue off' },
                ],
                ...names
                  .slice(0, SCENE_BUTTONS)
                  .map((n) => [{ text: n, command: fitCommand(`/hue ${n}`) }]),
              ],
            }
          }
          if (/^(on|off)$/i.test(a)) {
            await animations.release(ctx, bridge, 'all')
            const error = await bridge.put('/groups/0/action', { on: /^on$/i.test(a) })
            await refresh(ctx)
            return { text: error === null ? `💡 Lights ${a.toLowerCase()}` : `Hue error: ${error}` }
          }
          const found = findSceneByName(await bridge.scenes(), a)
          if (found === null) return { text: `No scene matching "${a}"` }
          const [id, s] = found
          await animations.release(ctx, bridge, { room: s.group ?? '0' })
          const error = await bridge.put(`/groups/${s.group ?? '0'}/action`, { scene: id })
          await refresh(ctx)
          return { text: error === null ? `💡 Scene "${s.name}" activated` : `Hue error: ${error}` }
        },
      }),
    ],
    alerts: [onTooLong, autoOff],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default huePlugin()
