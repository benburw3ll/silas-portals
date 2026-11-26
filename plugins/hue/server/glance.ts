// Hue's own `line` view (#1272): what the console's rail says for it. Core's free line is the
// day's daily line, else "No data yet", and Hue's daily line names only the rooms that are on, so
// a home with every light off read as empty. This line says how many lights are on, from the
// poll's last read of the bridge (in memory: the hook never asks the bridge), else the day's line
// before the first read, else null, which core shows as "No data yet": no bridge, or one with no
// lights in a room. Counts only, never a room or light name. The tone is neutral: nothing here
// waits on the owner.
import { FREE_LINE_VIEW, type GlanceHook, type LineGlance, type PluginContext } from '@silas/sdk'
import type { Dashboard } from '../contract.ts'

const said = (value: string): LineGlance => ({ value, state: '', tone: 'neutral' })

/**
 * Where the lights stand, as the dashboard counts them (rooms only, as v0.1 counts): "3 of 8
 * lights on", "All 8 lights off", "All 8 lights on". Null without a read or with no lights.
 */
export function lightsLine(
  dash: Pick<Dashboard, 'lightsOn' | 'lightsTotal'> | null,
): string | null {
  if (dash === null || dash.lightsTotal <= 0) return null
  const { lightsOn: on, lightsTotal: total } = dash
  if (total === 1) return on > 0 ? 'The light is on' : 'The light is off'
  if (on <= 0) return `All ${String(total)} lights off`
  if (on >= total) return `All ${String(total)} lights on`
  return `${String(on)} of ${String(total)} lights on`
}

/** The glance hook: the `line` view only, from the poll's last read, else the day's line. */
export const hueGlance =
  (
    dailyLine: (day: string, ctx: PluginContext) => Promise<string | null>,
    lastRead: () => Dashboard | null,
  ): GlanceHook =>
  async (viewId, ctx) => {
    if (viewId !== FREE_LINE_VIEW) return null
    const lights = lightsLine(lastRead())
    if (lights !== null) return said(lights)
    const day = await dailyLine(ctx.dayOf(), ctx)
    return day === null ? null : said(day)
  }
