// Light animations (#938): hue.startEffect keeps a room's lights as they are (its snapshot) and
// stores the animation in `hue_effects`; the job `hue.effects` steps every running one each second
// and does nothing while none runs; hue.stopEffect puts the lights back.
// - The bridge carries about 10 light writes and 1 group write a second, so a tick sends at most
//   LIGHT_PUTS_PER_TICK light writes and one group write, over every room together: the lights
//   that waited longest go first, and the rest wait for the next tick. Each write's transition is
//   about as long as the light's step, so the lights glide instead of jumping.
// - A step is worked out from the time since the animation started, the light's place in the room
//   and a hash: nothing random is stored, and after a restart the job picks up from the table.
//   When each light is due again is kept in memory only, so after a restart every light is due.
// - One snapshot per run: an animation started in place of another keeps the first one's
//   snapshot, and one started over lights another room's animation holds takes their saved state
//   and ends that animation, whose other lights go back. Stopping (or `minutes` running out)
//   puts each light back as a lock's restore does (lock.ts); sunrise ends on its last look
//   instead. An end found more than a minute late (the PC slept) puts nothing back; a colorloop,
//   which the bridge runs by itself, still gets `effect: none` and stays on the colour it reached.
// - Only a run's first step turns a light on, so a light switched off since stays off; a reading
//   that finds every light of a run off ends it, not put back.
// - Any other change to a room's lights (hue.apply, hue.set, hue.paint, hue.mood, hue.cue,
//   hue.applyTheme, /hue, the alert's "Turn off") ends the animations over those lights first,
//   without putting them back (`release`); hue.lock puts them back first, so it saves the real
//   look. An animation whose room is locked otherwise ends unrestored.
// - colorloop is the bridge's own effect: it is sent once per colour light, and ending it, put
//   back or not, sends `effect: none` first.
// Logs carry room ids, effect names and counts only, never names or snapshots.
import { ActionError, type PluginContext } from '@silas/sdk'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { EffectId, EffectSpeed, type RunningEffect, type Theme } from '../contract.ts'
import type { BridgeLight, HueBridge } from './bridge.ts'
import { restoreBody, snapOf, SnapLightSchema, type Locks } from './lock.ts'
import { CT_RANGE, kindOf, type Lights } from './model.ts'
import { clampToGamut, gamutOf, hexToXy, miredsFor, xyFor, type Xy } from './paint.ts'
import { effects as effectsTable, type EffectState, type SnapLight } from './schema.ts'
import {
  briOf,
  LIGHT_ID,
  lightPut,
  reachableIn,
  roomLightIds,
  sendPaced,
  type Put,
} from './send.ts'

/** The job's tick; a tick sends at most this many light writes and group writes. */
export const TICK_SCHEDULE = '* * * * * *'
const LIGHT_PUTS_PER_TICK = 8
const GROUP_PUTS_PER_TICK = 1
/** A reading of the lights younger than this serves a tick; the poll keeps it fresh. */
const VIEW_MS = 10_000
/** A light's first step reaches the animation within this, then follows its own steps. */
const FIRST_MS = 2_000
/** sunrise's length when `minutes` isn't given. */
const SUNRISE_MINUTES = 20
/** Transition of a light put back, or of sunrise's last look, in tenths of a second. */
const END_TT = 20
/**
 * An end found later than this (the PC slept, core was stopped) is missed: the animation goes
 * without putting anything back or showing a last look, so no light changes hours late. A
 * colorloop still gets `effect: none`, or the bridge would loop on by itself.
 */
const MISSED_END_MS = 60_000

type Speed = 'slow' | 'medium' | 'fast'

/** One step's length, by speed: the time a light takes to glide to its next look. */
const STEP_MS = {
  drift: { slow: 20_000, medium: 10_000, fast: 4_000 },
  aurora: { slow: 20_000, medium: 10_000, fast: 4_000 },
  breathe: { slow: 6_000, medium: 4_000, fast: 2_000 },
  party: { slow: 4_000, medium: 2_000, fast: 1_000 },
} as const
/** A candle's flicker: each step's length is drawn between these. */
const CANDLE_MS = {
  slow: [2_000, 4_000],
  medium: [1_000, 3_000],
  fast: [1_000, 2_000],
} as const

/** Greens, teals and violets. */
const AURORA = ['#19ff8c', '#00ffc8', '#00c8d7', '#2a8cff', '#7f5bff', '#b14cff']
const AURORA_BRI = briOf(60)
/** The lights that show only whites take a cold one. */
const AURORA_KELVIN = 6500
/** How far drift (with no colours) and aurora move a light's brightness, as a share of it. */
const DRIFT_SWAY = 0.2
/** Seven saturated colours: a stride of 3 keeps neighbours apart. */
const PARTY = ['#ff0000', '#ff8000', '#ffe600', '#00ff40', '#00e5ff', '#2040ff', '#ff00d0']
const PARTY_STRIDE = 3
const PARTY_BRI = briOf(85)
const CANDLE_AMBERS = ['#ff5a00', '#ff6a00', '#ff7a10', '#ff8a1a']
const CANDLE_BRI = briOf(35)
/** sunrise's colours along the way, then 2700 K as xy, then that white itself. */
const SUNRISE_KELVIN = 2700
const SUNRISE_KEYS: readonly (readonly [number, Xy])[] = [
  [0, hexToXy('#ff1a00')],
  [0.3, hexToXy('#ff4000')],
  [0.6, hexToXy('#ff8000')],
  [0.85, hexToXy('#ffb04a')],
  [1, [0.4599, 0.4106]],
]

const StateSchema = z.object({
  order: z.array(z.string().regex(LIGHT_ID)).max(200),
  colors: z
    .array(z.string().regex(/^#[0-9a-f]{6}$/))
    .max(6)
    .optional(),
  kelvin: z.number().min(1000).max(10000).optional(),
  bri: z.number().min(1).max(254).optional(),
  wake: z.boolean().optional(),
})
const SnapshotSchema = z.record(z.string().regex(LIGHT_ID), SnapLightSchema)

type Row = typeof effectsTable.$inferSelect

/** A row as it reads, its snapshot and state checked. */
interface Running {
  room: string
  effect: EffectId
  theme: string | null
  speed: Speed
  startedIso: string
  started: number
  endsIso: string | null
  ends: number | null
  snapshot: Record<string, SnapLight>
  state: z.output<typeof StateSchema>
}

function readRow(row: Row): Running | null {
  const snapshot = SnapshotSchema.safeParse(row.snapshot)
  const state = StateSchema.safeParse(row.state)
  const started = Date.parse(row.startedAt)
  const ends = row.endsAt === null ? null : Date.parse(row.endsAt)
  // A newer build's effect or speed (read after a rollback) is a row this build can't step.
  const effect = EffectId.safeParse(row.effect)
  const speed = EffectSpeed.safeParse(row.speed)
  if (!snapshot.success || !state.success || !LIGHT_ID.test(row.room)) return null
  if (!effect.success || !speed.success) return null
  if (Number.isNaN(started) || (ends !== null && Number.isNaN(ends))) return null
  return {
    room: row.room,
    effect: effect.data,
    theme: row.theme,
    speed: speed.data,
    startedIso: row.startedAt,
    started,
    endsIso: row.endsAt,
    ends,
    snapshot: Object.fromEntries(Object.entries(snapshot.data).map(([id, s]) => [id, snapOf(s)])),
    state: state.data,
  }
}

const clampBri = (v: number) => Math.max(1, Math.min(254, Math.round(v)))
/** The bridge's transitiontime: tenths of a second, at least one. */
const tenths = (ms: number) => Math.max(1, Math.round(ms / 100))
const round4 = (v: number) => Math.round(v * 10_000) / 10_000

/** A number in [0, 1) from its parts: the same parts give the same number (FNV-1a). */
function noise(...parts: readonly (string | number)[]): number {
  let h = 2_166_136_261
  for (const ch of parts.join(':')) {
    h ^= ch.charCodeAt(0)
    h = Math.imul(h, 16_777_619)
  }
  return ((h >>> 0) % 100_000) / 100_000
}

/**
 * The step light `index` of `count` heads for after `elapsed` ms, and the ms until it should be
 * there. Phased, each light's steps start a share of a step after the one before it.
 */
function slot(elapsed: number, stepMs: number, index: number, count: number, phased: boolean) {
  const offset = phased ? (index * stepMs) / Math.max(1, count) : 0
  const k = Math.floor((elapsed + offset) / stepMs) + 1
  return { k, until: k * stepMs - offset - elapsed }
}

/** A slow wave in [-1, 1] along a light's steps, out of step with its neighbours. */
const wave = (k: number, index: number, count: number) =>
  Math.sin(2 * Math.PI * (k / 6 + index / Math.max(2, count)))

/** sunrise's xy at `p` (0 to 1), within the light's gamut. */
function sunriseXy(p: number, l: BridgeLight): [number, number] {
  let i = 0
  while (i < SUNRISE_KEYS.length - 2 && p > (SUNRISE_KEYS[i + 1]?.[0] ?? 1)) i++
  const [a, xa] = SUNRISE_KEYS[i] ?? [0, [0.7, 0.3]]
  const [b, xb] = SUNRISE_KEYS[i + 1] ?? [1, xa]
  const t = b > a ? Math.min(1, Math.max(0, (p - a) / (b - a))) : 1
  const [x, y] = clampToGamut(
    [xa[0] + (xb[0] - xa[0]) * t, xa[1] + (xb[1] - xa[1]) * t],
    gamutOf(l),
  )
  return [round4(x), round4(y)]
}

/** sunrise's look at `p` (0 to 1): dim deep red, orange, then bright warm white. No `on`. */
function sunriseLook(p: number, l: BridgeLight): Record<string, unknown> {
  const bri = clampBri(1 + 253 * p ** 1.8)
  const kind = kindOf(l)
  if (kind === 'color') {
    return p >= 1 ? { bri, ct: miredsFor(SUNRISE_KELVIN, l) } : { bri, xy: sunriseXy(p, l) }
  }
  if (kind === 'ambiance') {
    const warmest = (l.capabilities?.control?.ct ?? CT_RANGE).max
    const end = miredsFor(SUNRISE_KELVIN, l)
    return { bri, ct: Math.round(warmest + (end - warmest) * p) }
  }
  return { bri }
}

/** sunrise's step: about 120 steps over its length, 5 to 30 seconds each. */
const sunriseStep = (total: number) => Math.max(5_000, Math.min(30_000, total / 120))

interface LightStep {
  body: Record<string, unknown>
  /** Ms until its next step; null when it needs no more. */
  next: number | null
}

/**
 * One light's next write, or null when the animation doesn't write to it. The write has no `on`:
 * only a fresh run's first step turns a light on (the caller adds it), so a light switched off
 * since stays off (the bridge refuses the rest for an off light).
 */
function lightStep(
  r: Running,
  id: string,
  index: number,
  light: BridgeLight,
  now: number,
  first: boolean,
): LightStep | null {
  const count = r.state.order.length
  const elapsed = Math.max(0, now - r.started)
  const kind = kindOf(light)
  const glide = (until: number) => tenths(first ? Math.min(until, FIRST_MS) : until)
  switch (r.effect) {
    case 'drift':
    case 'aurora': {
      const s = slot(elapsed, STEP_MS[r.effect][r.speed], index, count, true)
      const aurora = r.effect === 'aurora'
      const colors = aurora ? AURORA : (r.state.colors ?? [])
      // Aurora, and a theme with no colours, sway in brightness; a theme's colours don't.
      const sway = aurora || colors.length === 0
      const base = aurora ? AURORA_BRI : (r.state.bri ?? 254)
      const bri = sway ? clampBri(base * (1 + DRIFT_SWAY * wave(s.k, index, count))) : base
      const colour = colors[(s.k - 1 + index) % Math.max(1, colors.length)]
      const body: Record<string, unknown> = { bri }
      if (kind === 'color' && colour !== undefined) body.xy = xyFor(colour, light)
      else if (kind !== 'dimmable') {
        body.ct = miredsFor(aurora ? AURORA_KELVIN : (r.state.kelvin ?? 4000), light)
      }
      // A light that takes only the theme's white or brightness needs it once.
      const still = !sway && (kind !== 'color' || colour === undefined)
      return { body: { ...body, transitiontime: glide(s.until) }, next: still ? null : s.until }
    }
    case 'candle': {
      const [min, max] = CANDLE_MS[r.speed]
      const rand = (salt: string) => noise(r.startedIso, id, Math.floor(now / 100), salt)
      const next = Math.round(min + (max - min) * rand('t'))
      const body: Record<string, unknown> = {
        bri: clampBri(CANDLE_BRI * (0.55 + 0.7 * rand('b'))),
      }
      const amber = CANDLE_AMBERS[Math.floor(rand('c') * CANDLE_AMBERS.length)]
      if (kind === 'color' && amber !== undefined) body.xy = xyFor(amber, light)
      else if (kind === 'ambiance') body.ct = miredsFor(Math.round(2000 + 300 * rand('c')), light)
      return { body: { ...body, transitiontime: tenths(next) }, next }
    }
    case 'party': {
      const stepMs = STEP_MS.party[r.speed]
      const s = slot(elapsed, stepMs, index, count, false)
      // Each step moves the colours on by 2 to 4 places, so no light keeps its colour.
      const start = PARTY_STRIDE * s.k + (noise(r.startedIso, s.k) < 0.5 ? 0 : 1)
      const body: Record<string, unknown> = {}
      const colour = PARTY[(start + PARTY_STRIDE * index) % PARTY.length]
      if (kind === 'color' && colour !== undefined) {
        body.xy = xyFor(colour, light)
        body.bri = PARTY_BRI
      } else {
        const high = (s.k + index) % 2 === 0
        body.bri = high ? 254 : briOf(40)
        if (kind === 'ambiance') body.ct = miredsFor(high ? 6500 : 2200, light)
      }
      return {
        body: { ...body, transitiontime: tenths(Math.min(s.until, stepMs) * 0.4) },
        next: s.until,
      }
    }
    case 'colorloop':
      return kind === 'color' ? { body: { effect: 'colorloop' }, next: null } : null
    case 'sunrise': {
      const total = Math.max(1, (r.ends ?? r.started) - r.started)
      const s = slot(elapsed, sunriseStep(total), index, count, true)
      const look = sunriseLook(Math.min(1, (elapsed + s.until) / total), light)
      return { body: { ...look, transitiontime: glide(s.until) }, next: s.until }
    }
    case 'breathe':
      // The room breathes as one: a group write (breatheStep).
      return null
  }
}

/**
 * breathe's next group write: up past the room's own level, then down well under it. `wake`: the
 * fresh run's first step in a room that was all off, which turns it on.
 */
function breatheStep(r: Running, now: number, wake: boolean): { put: Put; next: number } {
  const s = slot(Math.max(0, now - r.started), STEP_MS.breathe[r.speed], 0, 1, false)
  const base = r.state.bri ?? 127
  const bri = s.k % 2 === 1 ? clampBri(base * 1.3 + 20) : clampBri(base * 0.35)
  return {
    put: {
      path: `/groups/${r.room}/action`,
      body: {
        ...(wake ? { on: true } : {}),
        bri,
        transitiontime: tenths(s.until),
      },
    },
    next: s.until,
  }
}

const ALL = () => true
const NONE = () => false

/**
 * Ending an animation: colorloop's `effect: none`, then each saved light `back` names put back
 * from its snapshot; `keep` leaves lights out (the unreachable ones, in a tick).
 */
function endPuts(
  r: Running,
  back: (id: string) => boolean,
  keep: (id: string) => boolean = ALL,
): Put[] {
  const off =
    r.effect === 'colorloop'
      ? r.state.order.filter(keep).map((id) => lightPut(id, { effect: 'none' }))
      : []
  const put = Object.entries(r.snapshot)
    .filter(([id]) => keep(id) && back(id))
    .map(([id, s]) => lightPut(id, restoreBody(s)))
  return [...off, ...put]
}

/** The lights an animation holds: those it animates and those it saved. */
const heldBy = (r: Running) => [...new Set([...r.state.order, ...Object.keys(r.snapshot)])]

export interface StartInput {
  room: string
  effect: EffectId
  theme?: string | undefined
  speed: Speed
  minutes?: number | undefined
}

export type StartResult =
  | { started: true }
  | { started: false; reason: 'locked' | 'no-lights' | 'unknown-theme' | 'needs-theme' }

/** What another change names: a room (or "0", every light), its lights, or single lights. */
export type Release = 'all' | { room?: string; lights?: readonly string[] }

interface Memory {
  startedIso: string
  /** Per light, when its next step is due (ms). */
  next: Map<string, number>
  /** Lights that need no more steps. */
  done: Set<string>
  /** When the room's next group step is due (ms). */
  groupNext: number | null
  /** The writes that end it and how many went, once it is ending. */
  end: { puts: Put[]; sent: number; why: 'ended' | 'missed' | 'locked' | 'off' } | null
  /** A fresh run's lights whose first step turns them on; empty after a restart. */
  wake: Set<string>
  /** breathe: the fresh run's first group step turns the room on. */
  groupWake: boolean
  /**
   * When the bridge answered the last of those (ms): a reading asked for before then may not
   * show it, so it can't tell the room is off.
   */
  wokeAt: number
}

export function createEffects(deps: {
  bridgeFor: (ctx: PluginContext) => Promise<HueBridge>
  locks: Locks
  sleep: (ms: number) => Promise<void>
  findTheme: (ctx: PluginContext, id: string) => Promise<Theme | null>
}) {
  const { bridgeFor, locks, sleep, findTheme } = deps

  // One step at a time, per core process: a start, a stop and a tick never interleave.
  let queue: Promise<unknown> = Promise.resolve()
  let busy = 0
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    busy++
    const run = queue.then(fn, fn).finally(() => {
      busy--
    })
    queue = run.catch(() => undefined)
    return run
  }

  const memory = new Map<string, Memory>()
  function memOf(r: Running): Memory {
    const had = memory.get(r.room)
    if (had?.startedIso === r.startedIso) return had
    const fresh: Memory = {
      startedIso: r.startedIso,
      next: new Map(),
      done: new Set(),
      groupNext: null,
      end: null,
      wake: new Set(),
      groupWake: false,
      wokeAt: Number.NEGATIVE_INFINITY,
    }
    memory.set(r.room, fresh)
    return fresh
  }

  /** The lights as last read, by the poll or a tick: what a tick works from. */
  let view: { at: number; lights: Lights } | null = null
  /** The last failure's code, so a bridge that stays away is logged once. */
  let tickFailure: string | null = null

  async function rowsOf(ctx: PluginContext): Promise<{ good: Running[]; bad: string[] }> {
    const good: Running[] = []
    const bad: string[] = []
    for (const row of await ctx.db.select().from(effectsTable)) {
      const r = readRow(row)
      if (r === null) bad.push(row.room)
      else good.push(r)
    }
    good.sort((a, b) => a.started - b.started)
    return { good, bad }
  }

  /** Deletes these rows, each only as it was read, so a start meanwhile stays. */
  async function forget(ctx: PluginContext, rows: readonly Running[]): Promise<void> {
    for (const r of rows) {
      await ctx.db
        .delete(effectsTable)
        .where(and(eq(effectsTable.room, r.room), eq(effectsTable.startedAt, r.startedIso)))
      memory.delete(r.room)
    }
  }

  async function lightsNow(
    ctx: PluginContext,
    bridge: HueBridge,
  ): Promise<{ at: number; lights: Lights }> {
    const now = ctx.now().getTime()
    if (view !== null && now >= view.at && now - view.at < VIEW_MS) return view
    const read = { at: now, lights: await bridge.lights() }
    keepView(read.at, read.lights)
    return read
  }

  /**
   * Keeps a reading for the next ticks unless the one held was asked for later: a poll's reading
   * that took longer to come back than a tick's own never puts the older lights back in its place.
   */
  function keepView(at: number, lights: Lights): void {
    if (view === null || at >= view.at) view = { at, lights }
  }

  /** One tick: ends what is due to end, then steps the lights that are due, within the budget. */
  async function step(ctx: PluginContext, rows: readonly Running[]): Promise<void> {
    const bridge = await bridgeFor(ctx)
    const { at: readAt, lights } = await lightsNow(ctx, bridge)
    const now = ctx.now().getTime()
    const locked = await locks.lockedTest(ctx)
    const reach = (id: string) => reachableIn(lights, id)
    let budget = LIGHT_PUTS_PER_TICK
    let refused = 0
    const send = async (p: Put) => {
      if ((await bridge.put(p.path, p.body)) !== null) refused++
    }

    /**
     * Whether every reachable light of a run reads off, in a reading taken after its last turn on:
     * someone switched the room off (the Hue app, a switch, a hold ending), so it ends unrestored.
     */
    const switchedOff = (r: Running, m: Memory) => {
      const lit = r.state.order.filter(reach)
      return (
        !m.groupWake &&
        ![...m.wake].some(reach) &&
        readAt > m.wokeAt &&
        lit.length > 0 &&
        lit.every((id) => lights[id]?.state.on === false)
      )
    }

    for (const r of rows) {
      const m = memOf(r)
      if (m.end === null && locked(r.room, heldBy(r))) {
        m.end = { puts: endPuts(r, NONE, reach), sent: 0, why: 'locked' }
      } else if (m.end === null && r.ends !== null && now - r.ends > MISSED_END_MS) {
        m.end = { puts: endPuts(r, NONE, reach), sent: 0, why: 'missed' }
      } else if (m.end === null && r.ends !== null && now >= r.ends) {
        const puts =
          r.effect === 'sunrise'
            ? r.state.order.flatMap((id) => {
                const l = lights[id]
                return l === undefined || !reach(id)
                  ? []
                  : [lightPut(id, { ...sunriseLook(1, l), transitiontime: END_TT })]
              })
            : endPuts(r, ALL, reach)
        m.end = { puts, sent: 0, why: 'ended' }
      } else if (m.end === null && switchedOff(r, m)) {
        m.end = { puts: endPuts(r, NONE, reach), sent: 0, why: 'off' }
      }
      const ending = m.end
      if (ending === null) continue
      while (ending.sent < ending.puts.length && budget > 0) {
        const p = ending.puts[ending.sent]
        if (p !== undefined) await send(p)
        ending.sent++
        budget--
      }
      if (ending.sent < ending.puts.length) continue
      await forget(ctx, [r])
      ctx.log.info({ room: r.room, effect: r.effect, why: ending.why }, 'animation ended')
    }

    const active = rows.filter((r) => memory.get(r.room)?.end === null)
    // A room that breathes is one group write a step; at most one group write a tick.
    const breathing = active
      .filter((r) => r.effect === 'breathe')
      .map((r) => ({ r, at: memOf(r).groupNext ?? r.started }))
      .filter((x) => x.at <= now)
      .sort((a, b) => a.at - b.at)
      .slice(0, GROUP_PUTS_PER_TICK)
    for (const { r } of breathing) {
      const m = memOf(r)
      const s = breatheStep(r, now, m.groupWake)
      await send(s.put)
      if (m.groupWake) {
        m.groupWake = false
        m.wokeAt = ctx.now().getTime()
      }
      m.groupNext = now + s.next
    }

    const due: { r: Running; id: string; index: number; at: number; first: boolean }[] = []
    for (const r of active) {
      if (r.effect === 'breathe') continue
      const m = memOf(r)
      r.state.order.forEach((id, index) => {
        if (m.done.has(id) || !reach(id)) return
        const at = m.next.get(id)
        if (at === undefined || at <= now) {
          due.push({ r, id, index, at: at ?? r.started, first: at === undefined })
        }
      })
    }
    // The lights that waited longest go first; the rest wait for the next tick.
    due.sort((a, b) => a.at - b.at)
    for (const d of due) {
      if (budget <= 0) break
      const light = lights[d.id]
      if (light === undefined) continue
      const m = memOf(d.r)
      const s = lightStep(d.r, d.id, d.index, light, now, d.first)
      if (s === null) {
        m.done.add(d.id)
        continue
      }
      const wake = m.wake.delete(d.id)
      await send(lightPut(d.id, wake ? { on: true, ...s.body } : s.body))
      if (wake) m.wokeAt = ctx.now().getTime()
      budget--
      if (s.next === null) m.done.add(d.id)
      else m.next.set(d.id, now + s.next)
    }
    if (refused > 0) ctx.log.debug({ refused }, 'the bridge refused some animation steps')
  }

  /** Sends what ends these animations (`putsOf` each) and deletes them. */
  async function end(
    ctx: PluginContext,
    bridge: HueBridge,
    rows: readonly Running[],
    putsOf: (r: Running) => Put[],
  ): Promise<void> {
    if (rows.length === 0) return
    await sendPaced(bridge, rows.flatMap(putsOf), sleep)
    await forget(ctx, rows)
  }

  return {
    /**
     * The poll's reading of the lights, for the next ticks; `at` is when it was asked for, so a
     * step sent while it was on its way isn't taken as shown in it. One older than the reading
     * held is left out.
     */
    observe: (lights: Lights, at: number) => {
      keepView(at, lights)
    },

    /** The animations running now, for the dashboard: not those ending. */
    running: async (ctx: PluginContext): Promise<RunningEffect[]> => {
      const now = ctx.now().getTime()
      return (await rowsOf(ctx)).good
        .filter((r) => r.ends === null || r.ends > now)
        .map((r) => ({
          room: r.room,
          effect: r.effect,
          theme: r.theme,
          speed: r.speed,
          startedAt: r.startedIso,
          endsAt: r.endsIso,
        }))
    },

    /** The job's tick. A tick that finds a start or a stop still going leaves this second out. */
    tick: async (ctx: PluginContext): Promise<void> => {
      if (busy > 0) return
      await serial(async () => {
        const { good, bad } = await rowsOf(ctx)
        for (const room of bad) {
          await ctx.db.delete(effectsTable).where(eq(effectsTable.room, room))
          ctx.log.warn({ room }, "an animation doesn't read: ended")
        }
        for (const room of [...memory.keys()]) {
          if (!good.some((r) => r.room === room)) memory.delete(room)
        }
        if (good.length === 0) return
        try {
          await step(ctx, good)
          tickFailure = null
        } catch (err) {
          if (!(err instanceof ActionError)) throw err
          if (tickFailure !== err.code) {
            ctx.log.warn({ error: err.code }, "animations wait: the bridge didn't answer")
          }
          tickFailure = err.code
        }
      })
    },

    start: (input: StartInput, ctx: PluginContext) =>
      serial(async (): Promise<StartResult> => {
        const { room, effect, speed } = input
        let theme: Theme | null = null
        if (effect === 'drift') {
          if (input.theme === undefined) return { started: false, reason: 'needs-theme' }
          theme = await findTheme(ctx, input.theme)
          if (theme === null) return { started: false, reason: 'unknown-theme' }
        }
        const bridge = await bridgeFor(ctx)
        const [groups, lights] = await Promise.all([bridge.groups(), bridge.lights()])
        const nowMs = ctx.now().getTime()
        view = { at: nowMs, lights }
        const ids = roomLightIds(room, groups, lights)
        if (ids === null) return { started: false, reason: 'no-lights' }
        if ((await locks.lockedTest(ctx))(room, ids)) return { started: false, reason: 'locked' }
        const reach = ids.filter((id) => reachableIn(lights, id))
        const order =
          effect === 'colorloop'
            ? reach.filter((id) => {
                const l = lights[id]
                return l !== undefined && kindOf(l) === 'color'
              })
            : reach
        if (order.length === 0) return { started: false, reason: 'no-lights' }

        // The room's running animation, and any other over these lights, end; their saved states
        // are the originals, the room's own first. Another's lights this room doesn't take go
        // back, so an every-light animation doesn't leave the other rooms frozen mid-step.
        const rows = (await rowsOf(ctx)).good
        const own = rows.find((r) => r.room === room)
        const others = rows.filter(
          (r) => r.room !== room && reach.some((id) => heldBy(r).includes(id)),
        )
        const touching = own === undefined ? others : [own, ...others]
        const saved: Record<string, SnapLight> = {}
        for (const r of touching) {
          for (const [id, s] of Object.entries(r.snapshot)) {
            if (!Object.hasOwn(saved, id)) saved[id] = s
          }
        }
        const snapshot: Record<string, SnapLight> = {}
        for (const id of reach) {
          const l = lights[id]
          if (l !== undefined) snapshot[id] = saved[id] ?? snapOf(l.state)
        }
        // The room's own saved lights stay saved, reachable now or not.
        for (const [id, s] of Object.entries(own?.snapshot ?? {})) snapshot[id] ??= s
        await sendPaced(
          bridge,
          [
            ...(own === undefined ? [] : endPuts(own, NONE)),
            ...others.flatMap((r) => endPuts(r, (id) => !Object.hasOwn(snapshot, id))),
          ],
          sleep,
        )

        const state: EffectState = { order }
        if (theme !== null) {
          state.colors = [...theme.colors]
          state.kelvin = theme.kelvin
          state.bri = briOf(theme.brightness)
        }
        if (effect === 'breathe') {
          const on = order.flatMap((id) => {
            const s = snapshot[id]
            return s?.on === true ? [s.bri ?? 127] : []
          })
          state.bri = clampBri(on.length > 0 ? on.reduce((a, b) => a + b, 0) / on.length : 127)
          state.wake = on.length === 0
        }
        const minutes = effect === 'sunrise' ? (input.minutes ?? SUNRISE_MINUTES) : input.minutes
        const values = {
          effect,
          theme: theme?.id ?? null,
          speed,
          startedAt: new Date(nowMs).toISOString(),
          endsAt: minutes === undefined ? null : new Date(nowMs + minutes * 60_000).toISOString(),
          snapshot,
          state,
        }
        await ctx.db.batch([
          ...others.map((r) => ctx.db.delete(effectsTable).where(eq(effectsTable.room, r.room))),
          ctx.db
            .insert(effectsTable)
            .values({ room, ...values })
            .onConflictDoUpdate({ target: effectsTable.room, set: values }),
        ])
        for (const r of touching) memory.delete(r.room)
        // The fresh run turns its lights on with their first step (breathe: the room's first).
        memory.set(room, {
          startedIso: values.startedAt,
          next: new Map(),
          done: new Set(),
          groupNext: null,
          end: null,
          wake: new Set(effect === 'breathe' ? [] : order),
          groupWake: state.wake === true,
          wokeAt: Number.NEGATIVE_INFINITY,
        })
        ctx.log.info(
          { room, effect, lights: order.length, replaced: touching.length },
          'animation started',
        )
        return { started: true }
      }),

    /** hue.stopEffect: the room's animation ends (room "0": every one), put back or not. */
    stop: (room: string, restore: boolean, ctx: PluginContext) =>
      serial(async () => {
        const rows = (await rowsOf(ctx)).good.filter((r) => room === '0' || r.room === room)
        if (rows.length === 0) return { stopped: false }
        await end(ctx, await bridgeFor(ctx), rows, (r) => endPuts(r, restore ? ALL : NONE))
        ctx.log.info({ room, rooms: rows.length, restore }, 'animation stopped')
        return { stopped: true }
      }),

    /**
     * Before another change to some lights: every animation over them ends. The changed lights
     * are put back only with `restore` (a lock then saves the room's real look as its original);
     * an animation's other lights always go back, so none is left frozen mid-step. A room alone
     * is looked up on the bridge only when an animation runs.
     */
    release: (ctx: PluginContext, bridge: HueBridge, target: Release, restore = false) =>
      serial(async () => {
        const rows = (await rowsOf(ctx)).good
        if (rows.length === 0) return
        let hit = rows
        let changed: (id: string) => boolean = ALL
        if (target !== 'all' && target.room !== '0') {
          const ids =
            target.lights ??
            (target.room === undefined ? [] : ((await bridge.groups())[target.room]?.lights ?? []))
          changed = (id) => ids.includes(id)
          hit = rows.filter(
            (r) => r.room === target.room || ids.some((id) => heldBy(r).includes(id)),
          )
        }
        if (hit.length === 0) return
        await end(ctx, bridge, hit, (r) => endPuts(r, restore ? ALL : (id) => !changed(id)))
        ctx.log.info({ rooms: hit.length, restore }, 'animation ended: the lights were changed')
      }),
  }
}
