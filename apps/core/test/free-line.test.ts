// Which portals still show the free line on the console's rail (#1272, #1042). A widget portal
// with no `line` view of its own gets core's free line: its daily line, else "No data yet". A daily
// line covers today only, so on a quiet day a portal full of data read as empty (To-do, Deals,
// Photos, Hue and Ring did, until each declared a line view of its own; Quit That's leads with its
// sober counter and is the daily line with none). This names every widget
// portal still on the free line, so the next one is a choice someone makes here, not a surprise.
// To leave the list, declare a `line` view and answer it from where the portal stands, the day's
// line first: `plugins/deals/server/glance.ts` is the pattern.
import { FREE_LINE_VIEW, type PluginDef } from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { PLUGINS, WIDGET_IDS } from '../src/plugins/plugins.gen.ts'

/** A `line` view the portal declares and a glance hook to answer it. */
const ownLine = (p: PluginDef): boolean =>
  p.glance !== null && (p.manifest.scene?.glance ?? []).some((v) => v.shape === 'line')

/**
 * The widget portals still on the free line. Each shows its daily line, or "No data yet" on a day
 * with none, whatever it holds from earlier days. Adding a portal here is the choice that it may.
 */
const ON_THE_FREE_LINE = ['echo', 'meal', 'weight', 'whoop']

describe('portals on the free line (#1272)', () => {
  it('names every widget portal with no line view of its own', () => {
    expect(FREE_LINE_VIEW).toBe('line')
    const free = PLUGINS.filter((p) => WIDGET_IDS.has(p.manifest.id) && !ownLine(p))
      .map((p) => p.manifest.id)
      .sort()
    expect(free).toEqual([...ON_THE_FREE_LINE].sort())
  })
})
