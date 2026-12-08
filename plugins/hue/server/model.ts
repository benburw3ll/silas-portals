// Hue's logic without the bridge or the database, ported from v0.1 so it can be tested on its
// own: hue_status's shape, how hue_set finds a room or light by name, the alert's wording, and
// what the widget shows.
import type { z } from 'zod'
import { stateHex } from '../colour.ts'
import type { Dashboard, Light, Room, RunningEffect, status } from '../contract.ts'
import type { BridgeGroup, BridgeLight, BridgeScene } from './bridge.ts'

export type Groups = Record<string, BridgeGroup>
export type Lights = Record<string, BridgeLight>
export type Scenes = Record<string, BridgeScene>

const isRoomOrZone = (g: BridgeGroup): g is BridgeGroup & { type: 'Room' | 'Zone' } =>
  g.type === 'Room' || g.type === 'Zone'

/** v0.1's name matching: lower case, without "the", "light(s)" and "lamp(s)". */
export const norm = (s: string): string =>
  s
    .toLowerCase()
    .replace(/\b(the|lights?|lamps?)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim()

/** Brightness 0–254 as a percentage, as v0.1's hub rounds it. */
const pct = (bri: number | undefined) => (bri === undefined ? undefined : Math.round(bri / 2.54))

const reachable = (l: BridgeLight) => l.state.reachable !== false

/** hue_status, as v0.1's hub builds it. */
export function statusOf(
  groups: Groups,
  lights: Lights,
  scenes: Scenes,
): z.input<typeof status.output> {
  const roomOf = (id: string) =>
    Object.values(groups).find((g) => g.type === 'Room' && g.lights.includes(id))?.name
  const sceneNames = Object.values(scenes).map((s) => {
    const group = s.group === undefined ? undefined : groups[s.group]
    return group === undefined ? s.name : `${s.name} (${group.name})`
  })
  return {
    ok: true,
    rooms: Object.values(groups)
      .filter(isRoomOrZone)
      .map((g) => {
        const bri = pct(g.action?.bri)
        return {
          name: g.name,
          type: g.type,
          on: g.state?.all_on === true ? 'all' : g.state?.any_on === true ? 'some' : 'off',
          ...(bri === undefined ? {} : { bri_pct: bri }),
        }
      }),
    lights: Object.entries(lights).map(([id, l]) => {
      const room = roomOf(id)
      const bri = pct(l.state.bri)
      return {
        name: l.name,
        ...(room === undefined ? {} : { room }),
        on: l.state.on,
        ...(bri === undefined ? {} : { bri_pct: bri }),
        reachable: reachable(l),
        kind: kindOf(l),
      }
    }),
    scenes: [...new Set(sceneNames)].slice(0, 60),
  }
}

export interface Target {
  kind: 'group' | 'light'
  id: string
  name: string
}

/** The first entry whose name, normalised and not empty, passes `pred`. */
const pick = <T extends { name: string }>(obj: Record<string, T>, pred: (k: string) => boolean) =>
  Object.entries(obj).find(([, x]) => {
    const k = norm(x.name)
    return k !== '' && pred(k)
  })

/**
 * The room, zone or light a name means, as v0.1's hue_set finds it: "all" (or nothing) is every
 * light; then a group by exact name, then by either name containing the other; then a light by
 * exact name, then by its name containing the target.
 */
export function findTarget(groups: Groups, lights: Lights, target: string): Target | null {
  const n = norm(target)
  if (/^(all|everything|house|home)?$/.test(n))
    return { kind: 'group', id: '0', name: 'All lights' }
  const group = pick(groups, (x) => x === n) ?? pick(groups, (x) => x.includes(n) || n.includes(x))
  if (group !== undefined) return { kind: 'group', id: group[0], name: group[1].name }
  const light = findLight(lights, target)
  return light === undefined ? null : { kind: 'light', id: light[0], name: light[1].name }
}

/**
 * A light by name, as hue_set finds one: its exact name, then a name containing it. A name that
 * is only "the", "lamp" or "light" matches only a light named exactly that.
 */
export function findLight(lights: Lights, name: string): [string, BridgeLight] | undefined {
  const n = norm(name)
  if (n === '') {
    const plain = name.trim().toLowerCase()
    return Object.entries(lights).find(([, l]) => l.name.trim().toLowerCase() === plain)
  }
  return pick(lights, (x) => x === n) ?? pick(lights, (x) => x.includes(n))
}

/** The lights' names, for a name that matched none. */
export const lightNames = (lights: Lights): string =>
  Object.values(lights)
    .map((l) => l.name.trim())
    .join(', ')

/** v0.1's "Rooms: …" list for a name it couldn't find. */
export const roomNames = (groups: Groups): string =>
  Object.values(groups)
    .filter((g) => g.type === 'Room')
    .map((g) => g.name)
    .join(', ')

/** A scene for a group, as hue_set finds it: exact name in that group, else a name containing it. */
export function findScene(scenes: Scenes, name: string, groupId: string): string | null {
  const n = norm(name)
  const exact = Object.entries(scenes).find(
    ([, s]) => norm(s.name) === n && (groupId === '0' || s.group === groupId),
  )
  const loose = Object.entries(scenes).find(
    ([, s]) => norm(s.name).includes(n) && (groupId === '0' || s.group === groupId),
  )
  return (exact ?? loose)?.[0] ?? null
}

/** /hue's scene search: exact name (any case), else a name containing it. */
export function findSceneByName(scenes: Scenes, arg: string): [string, BridgeScene] | null {
  const a = arg.toLowerCase()
  const entries = Object.entries(scenes)
  return (
    entries.find(([, s]) => s.name.toLowerCase() === a) ??
    entries.find(([, s]) => s.name.toLowerCase().includes(a)) ??
    null
  )
}

/** "3h 5m", as v0.1's alert says how long a room has been on. */
export function onFor(ms: number): string {
  const m = Math.floor(ms / 60_000)
  return `${String(Math.floor(m / 60))}h ${String(m % 60)}m`
}

/** "60 min" or "2h", as v0.1's snooze button says it. */
export const minutes = (m: number): string =>
  m % 60 !== 0 ? `${String(m)} min` : `${String(m / 60)}h`

/** The kind of light, from what its state reports (v0.1's hue-ai.ps1). */
export function kindOf(l: BridgeLight): Light['kind'] {
  if (l.state.xy !== undefined || l.state.hue !== undefined) return 'color'
  if (l.state.ct !== undefined) return 'ambiance'
  return 'dimmable'
}

/** The default white range, when a light doesn't say (v0.1's picker). */
export const CT_RANGE = { min: 153, max: 500 } as const

function lightOf(id: string, l: BridgeLight): Light {
  const on = l.state.on && reachable(l)
  const range = l.capabilities?.control?.ct
  return {
    id,
    name: l.name.trim(),
    on: l.state.on,
    reachable: reachable(l),
    bri: l.state.bri ?? null,
    color: on ? stateHex(l.state) : null,
    kind: kindOf(l),
    ct: range === undefined ? CT_RANGE : { min: range.min, max: range.max },
    hue: l.state.hue ?? null,
    sat: l.state.sat ?? null,
    ctNow: l.state.ct ?? null,
    heldBy: null,
  }
}

/** The dashboard with each light's `heldBy` (#1257): `game` while an active lock holds it. */
export function withHeld(
  d: Dashboard,
  held: ReadonlySet<string>,
  signalled: ReadonlySet<string> = new Set(),
): Dashboard {
  return {
    ...d,
    rooms: d.rooms.map((r) => ({
      ...r,
      lights: r.lights.map((l): Light => ({
        ...l,
        heldBy: held.has(l.id) ? 'game' : signalled.has(l.id) ? 'signal' : null,
      })),
    })),
  }
}

export interface DashboardInput {
  groups: Groups
  lights: Lights
  /** Scenes with their light states, for swatches. */
  scenes: Scenes
  /** Room id → since (UTC). */
  onSince: ReadonlyMap<string, string>
  updatedAt: string | null
  error: string | null
  /** The animations running now (#938). */
  effects?: readonly RunningEffect[]
}

/** What the widget shows, as v0.1's widget lays it out (Build and Apply in hue-widget.ps1). */
export function dashboardOf(input: DashboardInput): Dashboard {
  const rooms: Room[] = []
  let lightsOn = 0
  let lightsTotal = 0
  for (const [id, g] of Object.entries(input.groups)) {
    if (!isRoomOrZone(g) || g.lights.length === 0) continue
    const lights = g.lights.flatMap((lid) => {
      const l = input.lights[lid]
      return l === undefined ? [] : [lightOf(lid, l)]
    })
    const lit = lights.filter((l) => l.on && l.reachable)
    const avg = lit.length > 0 ? lit.reduce((s, l) => s + (l.bri ?? 0), 0) / lit.length : null
    const anyOn = g.state?.any_on === true
    const scenes = Object.entries(input.scenes)
      .filter(([, s]) => s.group === id)
      .map(([sid, s]) => {
        const states = Object.values(s.lightstates ?? {}).filter((st) => st.on !== false)
        const swatches = states.slice(0, 4).map((st) => stateHex(st))
        return { id: sid, name: s.name, swatches: swatches.length > 0 ? swatches : ['#ffd6a0'] }
      })
    rooms.push({
      id,
      name: g.name,
      type: g.type,
      anyOn,
      allOn: g.state?.all_on === true,
      bri: avg === null ? (g.action?.bri ?? null) : Math.round(avg),
      lightsOn: lit.length,
      lightsTotal: lights.length,
      onSince: anyOn ? (input.onSince.get(id) ?? null) : null,
      colors: lit.flatMap((l) => (l.color === null ? [] : [l.color])),
      lights,
      scenes,
      timer: null,
    })
    if (g.type === 'Room') {
      lightsOn += lit.length
      lightsTotal += lights.length
    }
  }
  return {
    rooms,
    lightsOn,
    lightsTotal,
    error: input.error,
    updatedAt: input.updatedAt,
    effects: [...(input.effects ?? [])],
    restorable: 0,
    signals: [],
  }
}

/** What hue_mood tells Claude about each light (v0.1's hue-ai.ps1). */
export function moodLights(groups: Groups, lights: Lights): string[] {
  return Object.entries(lights).map(([id, l]) => {
    const room = Object.values(groups).find((g) => g.type === 'Room' && g.lights.includes(id))?.name
    const kind = kindOf(l)
    const gradient = /gradient|Signe|Play/.test(l.name)
      ? '; gradient strip (single color only)'
      : ''
    const reach = reachable(l) ? 'reachable' : 'UNREACHABLE (do not use)'
    const now = l.state.on ? `on bri ${String(l.state.bri ?? 0)}` : 'off'
    return `- id ${id}: "${l.name.trim()}" in ${room ?? ''}; ${kind}${gradient}; ${reach}; currently ${now}`
  })
}

/** v0.1's mood prompt, around the light list. */
export function moodSystem(lightLines: readonly string[]): string {
  return [
    'You control Philips Hue lights. Lights:',
    ...lightLines,
    "Turn the user's description into light settings: a short friendly summary sentence, and the lights to change. For each light give on (true or false) and bri (1-254), and either xy (two numbers) or ct (153-500), or neither. Use xy only for color lights; ct for ambiance or color lights; dimmable lights get only on/bri. Omit lights that should stay unchanged. Never include unreachable lights.",
    'Reference xy (Gamut C): red 0.6915,0.3083; orange 0.58,0.40; yellow 0.44,0.52; green 0.17,0.70; cyan 0.16,0.30; blue 0.16,0.05 to 0.17,0.10; indigo 0.20,0.08; purple 0.25,0.10; violet 0.28,0.12; magenta 0.38,0.16; pink 0.45,0.25; warm white = ct 400.',
    'When several colors are named, spread them across lights and rooms so each named color is clearly visible (alternate within rooms). If the user says "all" or "everything", include EVERY reachable light. Gradient strips take one color each.',
  ].join('\n')
}

/** A sensor the portal reports (#511): a motion sensor, a button or dimmer switch, or neither. */
export function sensorKind(type: string): 'motion' | 'button' | null {
  if (type === 'ZLLPresence') return 'motion'
  if (type === 'ZLLSwitch' || type === 'ZGPSwitch') return 'button'
  return null
}

/** The Hue tap's codes (`ZGPSwitch`), one per press, for buttons 1 to 4. */
const TAP_CODES: Readonly<Record<number, number>> = { 34: 1, 16: 2, 17: 3, 18: 4 }

/**
 * A button code as its button (1 to 4) and its phase (#511). A `ZLLSwitch` (dimmer switch,
 * smart button) sends `<button>00<phase>`: 0 initial press, 1 hold repeat, 2 short release,
 * 3 long release. A `ZGPSwitch` (the Hue tap) sends one code per press (TAP_CODES), phase 0.
 * Null for a code neither table knows.
 */
export function buttonOf(type: string, code: number): { button: number; phase: number } | null {
  if (type === 'ZGPSwitch') {
    const button = TAP_CODES[code]
    return button === undefined ? null : { button, phase: 0 }
  }
  if (type !== 'ZLLSwitch' || !Number.isInteger(code)) return null
  const button = Math.floor(code / 1000)
  const phase = code % 1000
  return button >= 1 && button <= 4 && phase <= 3 ? { button, phase } : null
}

/** What the poll keeps of a sensor between polls (#511), in memory only. */
export interface SensorSeen {
  /** Its `lastupdated` as the bridge sent it ("none" before any event). */
  readonly lastupdated: string | undefined
  /** A button's last code seen, or null. */
  readonly code: number | null
}

/** The bridge's `lastupdated` (UTC with no zone) as ms, or null for "none" or anything odd. */
const bridgeTime = (s: string | undefined): number | null => {
  if (s === undefined || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(s)) return null
  const ms = Date.parse(`${s}Z`)
  return Number.isNaN(ms) ? null : ms
}

export type SensorEvent =
  | { kind: 'motion'; at: string }
  | { kind: 'button'; button: number; at: string }
  | { kind: 'unknownCode' }

/**
 * One sensor at one poll (#511): what to keep for the next poll, and what to publish. A sensor
 * seen for the first time since start, or with no time yet, is only kept, so a restart never
 * replays an old press or motion. Then a newer `lastupdated` is news: motion when `presence` is
 * true; a press of a button. A 10-second poll sees only a button's latest code, so a short press
 * usually shows as its release: a `ZLLSwitch` publishes once per press, on the first poll that
 * sees any code of it. A newer code continues the same press (nothing published) when the last
 * one was that button's initial press or hold repeat and the new one is its hold repeat or a
 * release; anything else is a new press. A `ZGPSwitch` sends one code per press. The bridge's
 * time has whole seconds, so a button's other code in the same second is news too. A time that
 * went back (the bridge's clock set) is only kept.
 */
export function sensorStep(
  type: string,
  before: SensorSeen | undefined,
  state: {
    lastupdated?: string | undefined
    presence?: boolean | undefined
    buttonevent?: number | null | undefined
  },
): { seen: SensorSeen; event: SensorEvent | null } {
  const code = typeof state.buttonevent === 'number' ? state.buttonevent : null
  const seen: SensorSeen = { lastupdated: state.lastupdated, code }
  const at = bridgeTime(state.lastupdated)
  if (before === undefined || at === null) return { seen, event: null }
  const was = bridgeTime(before.lastupdated)
  const otherCode = sensorKind(type) === 'button' && code !== null && code !== before.code
  if (was !== null && (at < was || (at === was && !otherCode))) return { seen, event: null }
  const iso = new Date(at).toISOString()
  if (sensorKind(type) === 'motion') {
    return { seen, event: state.presence === true ? { kind: 'motion', at: iso } : null }
  }
  if (code === null) return { seen, event: null }
  const now = buttonOf(type, code)
  if (now === null) return { seen, event: { kind: 'unknownCode' } }
  const last = type === 'ZLLSwitch' && before.code !== null ? buttonOf(type, before.code) : null
  const continues = last !== null && last.button === now.button && last.phase <= 1 && now.phase >= 1
  return { seen, event: continues ? null : { kind: 'button', button: now.button, at: iso } }
}
