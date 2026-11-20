// How themes and animations reach the bridge (#938): a room's lights in the bridge's order, and
// writes paced under the bridge's limits. A bridge carries about 10 light writes and 1 group write
// a second; more queue up or are dropped, and the lights stutter.
import type { HueBridge } from './bridge.ts'
import type { Groups, Lights } from './model.ts'

/** A light id as the bridge gives it: it goes into a bridge path. */
export const LIGHT_ID = /^\d{1,4}$/

/** Light writes a second, everything this portal sends together. */
export const LIGHTS_PER_SECOND = 10

/** One write: a light's state or a group's action. */
export interface Put {
  path: string
  body: Record<string, unknown>
}

/** A light's write. */
export const lightPut = (id: string, body: Record<string, unknown>): Put => ({
  path: `/lights/${id}/state`,
  body,
})

/** A percentage as the bridge's brightness, 1–254. */
export const briOf = (pct: number): number => Math.max(1, Math.min(254, Math.round(pct * 2.54)))

/** Whether the bridge says a light can be reached; one that doesn't say can. */
export const reachableIn = (lights: Lights, id: string): boolean =>
  lights[id] !== undefined && lights[id].state.reachable !== false

/**
 * A room's or zone's lights in the bridge's order, or every light for room "0" (the bridge's
 * group 0); null for a group that isn't a room or zone.
 */
export function roomLightIds(room: string, groups: Groups, lights: Lights): string[] | null {
  if (room === '0') return Object.keys(lights).filter((id) => LIGHT_ID.test(id))
  const g = groups[room]
  if (g === undefined || (g.type !== 'Room' && g.type !== 'Zone')) return null
  return g.lights.filter((id) => LIGHT_ID.test(id) && lights[id] !== undefined)
}

/**
 * Sends writes one after another, pausing a second after each LIGHTS_PER_SECOND of them. A write
 * the bridge refuses doesn't stop the rest; a bridge that doesn't answer does (its ActionError).
 * Answers how many it refused.
 */
export async function sendPaced(
  bridge: HueBridge,
  puts: readonly Put[],
  sleep: (ms: number) => Promise<void>,
): Promise<number> {
  let refused = 0
  for (const [i, p] of puts.entries()) {
    if (i > 0 && i % LIGHTS_PER_SECOND === 0) await sleep(1_000)
    if ((await bridge.put(p.path, p.body)) !== null) refused++
  }
  return refused
}
