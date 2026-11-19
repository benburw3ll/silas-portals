// `cli layout list`, `cli layout tidy`, `cli layout scene|mode` and `cli layout keep|unkeep`: the
// saved widget layout, a tidy without the tray, and the desktop scene's settings (#387, #700).
import type { Config } from '../config.ts'
import type { Compact, Scene, ScenePart } from '../layout/settings.ts'
import { LayoutError, LayoutStore, setScenePart, type WidgetLayout } from '../layout/store.ts'
import { WIDGET_IDS } from '../plugins/plugins.gen.ts'
import type { TidyResult } from '../layout/tidy.ts'
import { CliError, withDatabase } from './database.ts'
import { listPlugins } from './plugins.ts'

export const listLayout = (config: Config): Promise<WidgetLayout[]> =>
  withDatabase(config, (db) => new LayoutStore(db).list())

/**
 * The tray's Tidy on the monitors and sizes the shell last reported. A running shell shows the
 * new places when it next reads the layout: when it starts, or when core restarts.
 */
export const tidyLayout = (config: Config, at = new Date()): Promise<TidyResult> =>
  withDatabase(config, (db) => new LayoutStore(db).tidy(undefined, at))

/** `cli layout list`'s compact line (#295): the default and the widgets that override it. */
export const listCompact = (config: Config): Promise<Compact> =>
  withDatabase(config, (db) => new LayoutStore(db).compact())

/** The portals on in this home that have a widget: the ones the belt may show. */
async function onPortals(config: Config): Promise<string[]> {
  return (await listPlugins(config)).filter((p) => p.on && WIDGET_IDS.has(p.id)).map((p) => p.id)
}

/** `cli layout scene show` (#387): the scene as the scene window reads it. */
export async function showScene(config: Config): Promise<Scene> {
  const portals = await onPortals(config)
  return withDatabase(config, (db) => new LayoutStore(db).scene(portals))
}

/**
 * `cli layout scene set <part> <json>` and `cli layout mode windows|scene`: the same schemas as
 * the hub's PATCH, so a value the hub refuses is refused here too and nothing is saved. Safe with
 * core quit or running: a running core publishes the change within a second, and restarts itself
 * for a new mode.
 */
export function setScene(config: Config, part: ScenePart, body: unknown): Promise<unknown> {
  return withDatabase(config, async (db) => {
    try {
      return await setScenePart(new LayoutStore(db), part, body)
    } catch (err) {
      if (err instanceof LayoutError) throw new CliError(err.message)
      throw err
    }
  })
}

/**
 * `cli layout keep|unkeep <portal>` (#700): keeps one portal's body open beside the console, or
 * lets it go, through the store's one-id step, as `PUT /v1/layout/<portal>/kept` does: a portal
 * that isn't on with a widget, or a fifth, is refused and nothing is saved. A running core
 * publishes the change within a second; it applies in the console style only.
 */
export async function keepPortal(config: Config, portal: string, kept: boolean): Promise<string[]> {
  const portals = await onPortals(config)
  return withDatabase(config, async (db) => {
    const store = new LayoutStore(db)
    try {
      await store.setKept(portal, kept, portals)
    } catch (err) {
      if (err instanceof LayoutError) throw new CliError(err.message)
      throw err
    }
    return (await store.scene(portals)).kept.ids
  })
}
