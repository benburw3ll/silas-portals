// A Hue bridge in memory, answering the v1 calls the plugin makes: GETs of groups, lights, scenes
// and sensors, and PUTs that change them the way a bridge does. Synthetic rooms, lights and
// sensors only.
import type { Fetch } from '../server/bridge.ts'

export interface FakeLight {
  name: string
  state: {
    on: boolean
    bri?: number
    hue?: number
    sat?: number
    xy?: number[]
    ct?: number
    colormode?: string
    reachable?: boolean
  }
  capabilities?: {
    control: {
      ct?: { min: number; max: number }
      colorgamut?: [number, number][]
      colorgamuttype?: string
    }
  }
}

export interface FakeGroup {
  name: string
  type: 'Room' | 'Zone' | 'LightGroup'
  lights: string[]
  /** The sensors the bridge lists in it (#1259). */
  sensors?: string[]
  action?: { bri?: number }
}

export interface FakeScene {
  name: string
  type: 'GroupScene' | 'LightScene'
  group?: string
  lastupdated?: string
  lightstates?: Record<string, FakeLight['state']>
}

/** A sensor (#511): its `lastupdated` is the bridge's UTC time with no zone, or "none". */
export interface FakeSensor {
  name: string
  type: 'ZLLPresence' | 'ZLLSwitch' | 'ZGPSwitch' | 'ZLLLightLevel'
  state: { lastupdated: string; presence?: boolean; buttonevent?: number | null }
}

export const KEY = 'synthetic-user-key-0123456789'

export function fakeBridgeState() {
  const lights: Record<string, FakeLight> = {
    '1': {
      name: 'Desk lamp',
      state: {
        on: true,
        bri: 254,
        xy: [0.6915, 0.3083],
        colormode: 'xy',
        hue: 0,
        sat: 254,
        reachable: true,
      },
      capabilities: { control: { ct: { min: 153, max: 454 } } },
    },
    '2': {
      name: 'Shelf strip',
      state: { on: false, bri: 100, ct: 366, colormode: 'ct', reachable: true },
    },
    '3': {
      name: 'Floor light',
      state: { on: true, bri: 128, ct: 400, colormode: 'ct', reachable: true },
    },
    '4': { name: 'Porch bulb', state: { on: false, bri: 50, reachable: false } },
    '5': { name: 'Signe gradient', state: { on: false, bri: 10, xy: [0.3, 0.3], reachable: true } },
  }
  const groups: Record<string, FakeGroup> = {
    '1': { name: 'Den', type: 'Room', lights: ['1', '2'], action: { bri: 200 } },
    '2': { name: 'Studio', type: 'Room', lights: ['3', '4', '5'], action: { bri: 128 } },
    '3': { name: 'Reading corner', type: 'Zone', lights: ['1', '3'] },
    '4': { name: 'Entertainment', type: 'LightGroup', lights: ['1'] },
  }
  const scenes: Record<string, FakeScene> = {
    s1: {
      name: 'Relax',
      type: 'GroupScene',
      group: '1',
      lastupdated: '2026-01-01T00:00:00',
      lightstates: { '1': { on: true, ct: 400 }, '2': { on: false } },
    },
    s2: {
      name: 'Bright',
      type: 'GroupScene',
      group: '2',
      lastupdated: '2026-01-01T00:00:00',
      lightstates: { '3': { on: true, xy: [0.17, 0.7] } },
    },
    s3: { name: 'Relax', type: 'GroupScene', group: '2', lastupdated: '2026-01-01T00:00:00' },
    s4: { name: 'Wake up', type: 'LightScene' },
  }
  const sensors: Record<string, FakeSensor> = {
    '10': {
      name: 'Example Motion 1',
      type: 'ZLLPresence',
      state: { lastupdated: '2026-03-01T11:00:00', presence: false },
    },
    '11': {
      name: 'Example Button 1',
      type: 'ZLLSwitch',
      state: { lastupdated: '2026-03-01T11:00:00', buttonevent: 1002 },
    },
    '12': {
      name: 'Example Tap 1',
      type: 'ZGPSwitch',
      state: { lastupdated: 'none', buttonevent: null },
    },
    '13': {
      name: 'Example Light Level 1',
      type: 'ZLLLightLevel',
      state: { lastupdated: '2026-03-01T11:00:00' },
    },
  }
  return { lights, groups, scenes, sensors }
}

/** A test may leave the sensors out: the bridge then has none (#511). */
export type FakeBridgeState = Omit<ReturnType<typeof fakeBridgeState>, 'sensors'> & {
  sensors?: Record<string, FakeSensor>
}

export interface FakeBridge {
  state: FakeBridgeState
  fetch: Fetch
  calls: { method: string; path: string; body?: unknown }[]
  /** Answer every call as if the bridge were off the network. */
  down: boolean
  /** Answer `/sensors` with an error, the rest as usual (#511). */
  sensorsDown: boolean
  /** PUTs the bridge accepts but doesn't carry out. */
  ignorePuts: boolean
  /**
   * PUT paths the bridge refuses with an error, changing nothing ("/lights/2/state"). A light
   * reports itself unreachable with `state.reachable = false`.
   */
  refuse: Set<string>
  /** One of its lights, for a test to change. */
  light(id: string): FakeLight
}

export function fakeBridge(state: FakeBridgeState = fakeBridgeState()): FakeBridge {
  const fb: FakeBridge = {
    state,
    calls: [],
    down: false,
    sensorsDown: false,
    ignorePuts: false,
    refuse: new Set(),
    light: (id) => {
      const l = state.lights[id]
      if (l === undefined) throw new Error(`no light ${id}`)
      return l
    },
    fetch: (url, init) => {
      const prefix = `http://192.0.2.10/api/${KEY}`
      if (fb.down || !url.startsWith(prefix)) {
        // A real fetch error names the URL, key and all; the plugin must never pass it on.
        return Promise.reject(new TypeError(`fetch failed: ${url}`))
      }
      const path = url.slice(prefix.length)
      const method = init.method ?? 'GET'
      const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
      fb.calls.push({ method, path, ...(body === undefined ? {} : { body }) })
      const json = (v: unknown) => Promise.resolve(new Response(JSON.stringify(v)))
      const groupView = (id: string) => {
        const g = state.groups[id]
        const ids = id === '0' ? Object.keys(state.lights) : (g?.lights ?? [])
        const on = ids.map((l) => state.lights[l]?.state.on === true)
        return {
          name: id === '0' ? 'Group 0' : (g?.name ?? ''),
          type: id === '0' ? 'LightGroup' : (g?.type ?? 'Room'),
          lights: ids,
          sensors: g?.sensors ?? [],
          state: { any_on: on.some(Boolean), all_on: on.length > 0 && on.every(Boolean) },
          action: { on: on.some(Boolean), ...(g?.action ?? {}) },
        }
      }
      if (method === 'GET') {
        if (path === '/groups') {
          return json(
            Object.fromEntries(Object.keys(state.groups).map((id) => [id, groupView(id)])),
          )
        }
        if (path === '/lights') return json(state.lights)
        if (path === '/sensors') {
          if (fb.sensorsDown) {
            return json([{ error: { type: 901, description: 'Internal error, 500' } }])
          }
          return json(state.sensors ?? {})
        }
        if (path === '/scenes') {
          return json(
            Object.fromEntries(
              Object.entries(state.scenes).map(([id, s]) => [
                id,
                Object.fromEntries(Object.entries(s).filter(([k]) => k !== 'lightstates')),
              ]),
            ),
          )
        }
        const m = /^\/(groups|lights|scenes)\/([^/]+)$/.exec(path)
        if (m?.[1] === 'groups') return json(groupView(m[2] ?? ''))
        if (m?.[1] === 'lights') {
          const l = state.lights[m[2] ?? '']
          return json(l ?? [{ error: { type: 3, description: 'resource not available' } }])
        }
        if (m?.[1] === 'scenes') return json(state.scenes[m[2] ?? ''] ?? [])
        return json([{ error: { type: 3, description: 'resource not available' } }])
      }
      if (fb.refuse.has(path)) {
        return json([{ error: { type: 901, description: 'Internal error, 404' } }])
      }
      const b = (body ?? {}) as Record<string, unknown>
      const set = (id: string) => {
        const l = state.lights[id]
        if (l === undefined || fb.ignorePuts) return
        for (const k of ['on', 'bri', 'hue', 'sat', 'xy', 'ct'] as const) {
          if (b[k] !== undefined) (l.state as Record<string, unknown>)[k] = b[k]
        }
        // As a bridge does: the last colour set decides the light's colour mode.
        if (b.xy !== undefined) l.state.colormode = 'xy'
        else if (b.hue !== undefined || b.sat !== undefined) l.state.colormode = 'hs'
        else if (b.ct !== undefined) l.state.colormode = 'ct'
      }
      const room = /^\/groups\/(\d+)\/action$/.exec(path)
      if (room !== null) {
        const id = room[1] ?? ''
        if (id !== '0' && state.groups[id] === undefined) {
          return json([
            { error: { type: 3, description: `resource, /groups/${id}, not available` } },
          ])
        }
        const ids = id === '0' ? Object.keys(state.lights) : (state.groups[id]?.lights ?? [])
        if (typeof b.scene === 'string') {
          const sc = state.scenes[b.scene]
          for (const [lid, st] of Object.entries(sc?.lightstates ?? {})) {
            const l = state.lights[lid]
            if (l !== undefined && !fb.ignorePuts) Object.assign(l.state, st)
          }
        } else {
          ids.forEach(set)
        }
        return json([{ success: { [`/groups/${id}/action/on`]: b.on } }])
      }
      const light = /^\/lights\/(\d+)\/state$/.exec(path)
      if (light !== null) {
        set(light[1] ?? '')
        return json([{ success: {} }])
      }
      return json([{ error: { type: 3, description: 'resource not available' } }])
    },
  }
  return fb
}

/** The plugin's secrets, as fakeContext takes them. */
export const secrets = () =>
  new Map([['bridge', JSON.stringify({ bridge: '192.0.2.10', username: KEY })]])
