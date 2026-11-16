// The Hue bridge's v1 API over plain HTTP on the home network, as v0.1's hub calls it
// (hue() in widgets/hue/tools.mjs). The address and key come from the secret "hue.bridge"
// (imported from v0.1's secrets\hue.json). The key is part of every URL, so URLs and fetch
// errors never reach an error message or a log: failures say only what went wrong.
// Why v1 and polling, not v2's event stream: see the README.
import { ActionError, NotSetUpError, type PluginContext } from '@silas/sdk'
import { z } from 'zod'

/** v0.1's limit for one bridge call. */
const TIMEOUT_MS = 6_000

export type Fetch = (url: string, init: RequestInit) => Promise<Response>

const Config = z.object({ bridge: z.string().min(1), username: z.string().min(1) })

/** A bridge address: a host name or IPv4/IPv6 address, with an optional port. Nothing else. */
const ADDRESS = /^(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(:\d{1,5})?$/

export const LightState = z
  .object({
    on: z.boolean().catch(false),
    bri: z.number().optional().catch(undefined),
    hue: z.number().optional().catch(undefined),
    sat: z.number().optional().catch(undefined),
    xy: z.array(z.number()).optional().catch(undefined),
    ct: z.number().optional().catch(undefined),
    colormode: z.string().optional().catch(undefined),
    reachable: z.boolean().optional().catch(undefined),
  })
  .loose()
export type LightState = z.output<typeof LightState>

export const BridgeLight = z
  .object({
    name: z.string(),
    state: LightState,
    capabilities: z
      .object({
        control: z
          .object({
            ct: z.object({ min: z.number(), max: z.number() }).optional(),
            /** The colours it can show: three xy corners (red, green, blue). */
            colorgamut: z
              .array(z.tuple([z.number(), z.number()]))
              .length(3)
              .optional()
              .catch(undefined),
            colorgamuttype: z.string().optional().catch(undefined),
          })
          .loose()
          .optional(),
      })
      .loose()
      .optional()
      .catch(undefined),
  })
  .loose()
export type BridgeLight = z.output<typeof BridgeLight>

export const BridgeGroup = z
  .object({
    name: z.string(),
    type: z.string(),
    lights: z.array(z.string()).catch([]).default([]),
    state: z
      .object({ any_on: z.boolean().catch(false), all_on: z.boolean().catch(false) })
      .loose()
      .optional()
      .catch(undefined),
    action: LightState.partial().optional().catch(undefined),
  })
  .loose()
export type BridgeGroup = z.output<typeof BridgeGroup>

export const BridgeScene = z
  .object({
    name: z.string(),
    type: z.string().optional().catch(undefined),
    group: z.string().optional().catch(undefined),
    lastupdated: z.string().nullable().optional().catch(undefined),
    lightstates: z.record(z.string(), LightState.partial()).optional().catch(undefined),
  })
  .loose()
export type BridgeScene = z.output<typeof BridgeScene>

/**
 * A sensor (#511): a motion sensor (`ZLLPresence`), a button or dimmer switch (`ZLLSwitch`,
 * `ZGPSwitch`), or one the portal doesn't use (daylight, temperature, the bridge's own). Only
 * the fields the poll reads; `lastupdated` is the bridge's UTC time without a zone, or "none".
 */
export const BridgeSensor = z
  .object({
    type: z.string(),
    name: z.string(),
    state: z
      .object({
        lastupdated: z.string().optional().catch(undefined),
        presence: z.boolean().optional().catch(undefined),
        buttonevent: z.number().nullable().optional().catch(undefined),
      })
      .loose()
      .catch({}),
  })
  .loose()
export type BridgeSensor = z.output<typeof BridgeSensor>

/** Entries that don't parse are left out, so one odd device can't hide the rest. */
function records<T>(schema: z.ZodType<T>, raw: unknown): Record<string, T> {
  const out: Record<string, T> = {}
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [id, value] of Object.entries(raw)) {
    const parsed = schema.safeParse(value)
    if (parsed.success) out[id] = parsed.data
  }
  return out
}

/** The first error in a v1 answer (an array of {error} or {success} items), if any. */
export function bridgeError(answer: unknown): string | null {
  if (!Array.isArray(answer)) return null
  for (const item of answer as unknown[]) {
    const desc = z.object({ error: z.object({ description: z.string() }) }).safeParse(item)
    if (desc.success) return desc.data.error.description
  }
  return null
}

export interface HueBridge {
  groups(): Promise<Record<string, BridgeGroup>>
  lights(): Promise<Record<string, BridgeLight>>
  /** The scene list, without light states. */
  scenes(): Promise<Record<string, BridgeScene>>
  /** One scene with its light states, or null when the bridge doesn't have it. */
  scene(id: string): Promise<BridgeScene | null>
  group(id: string): Promise<BridgeGroup | null>
  light(id: string): Promise<BridgeLight | null>
  /** Every sensor (#511): motion sensors, buttons and the rest. */
  sensors(): Promise<Record<string, BridgeSensor>>
  /** A PUT; answers the bridge's first error, or null when it worked. */
  put(path: string, body: Record<string, unknown>): Promise<string | null>
}

/** The one step that sets Hue up (#206), as its status, its tools and its widget say it. */
export const SET_UP_STEP =
  'Store the Hue bridge with `cli secrets set hue.bridge` (JSON with `bridge` and `username`).'
const UNREADABLE_STEP =
  "Store the Hue bridge again with `cli secrets set hue.bridge`: the stored settings can't be read."
const BAD_ADDRESS_STEP =
  "Store the Hue bridge again with `cli secrets set hue.bridge`: the stored address isn't valid."

/**
 * The bridge's address and key, from the plugin's secret; a NotSetUpError with the step to take
 * when there is none, or it can't be used. No network: the status hook reads it too.
 */
export async function bridgeConfig(ctx: PluginContext): Promise<z.output<typeof Config>> {
  const raw = await ctx.secrets.get('bridge')
  if (raw === null) throw new NotSetUpError(SET_UP_STEP)
  let config: z.output<typeof Config>
  try {
    config = Config.parse(JSON.parse(raw))
  } catch {
    throw new NotSetUpError(UNREADABLE_STEP)
  }
  if (!ADDRESS.test(config.bridge)) throw new NotSetUpError(BAD_ADDRESS_STEP)
  return config
}

/** The bridge, from the plugin's secret. */
export async function openBridge(ctx: PluginContext, fetchFn: Fetch): Promise<HueBridge> {
  const config = await bridgeConfig(ctx)
  const base = `http://${config.bridge}/api/${encodeURIComponent(config.username)}`

  const call = async (method: 'GET' | 'PUT', path: string, body?: unknown): Promise<unknown> => {
    let res: Response
    try {
      res = await fetchFn(`${base}${path}`, {
        method,
        ...(body === undefined
          ? {}
          : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
        signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(TIMEOUT_MS)]),
      })
    } catch {
      throw new ActionError('bridge_unreachable', "The Hue bridge didn't answer.", 503)
    }
    let answer: unknown
    try {
      answer = await res.json()
    } catch {
      throw new ActionError(
        'bridge_unreachable',
        `The Hue bridge sent something unexpected (HTTP ${String(res.status)}).`,
        503,
      )
    }
    if (method === 'GET') {
      const error = bridgeError(answer)
      if (error !== null)
        throw new ActionError('bridge_refused', `The Hue bridge said: ${error}`, 422)
    }
    return answer
  }

  const one = async <T>(schema: z.ZodType<T>, path: string): Promise<T | null> => {
    const parsed = schema.safeParse(await call('GET', path))
    return parsed.success ? parsed.data : null
  }

  return {
    groups: async () => records(BridgeGroup, await call('GET', '/groups')),
    lights: async () => records(BridgeLight, await call('GET', '/lights')),
    scenes: async () => records(BridgeScene, await call('GET', '/scenes')),
    scene: (id) => one(BridgeScene, `/scenes/${encodeURIComponent(id)}`),
    group: (id) => one(BridgeGroup, `/groups/${encodeURIComponent(id)}`),
    light: (id) => one(BridgeLight, `/lights/${encodeURIComponent(id)}`),
    sensors: async () => records(BridgeSensor, await call('GET', '/sensors')),
    put: async (path, body) => bridgeError(await call('PUT', path, body)),
  }
}
