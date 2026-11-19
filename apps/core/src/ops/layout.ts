// `cli layout list`, `cli layout scene` and `cli layout keep|unkeep`: each portal's cluster and
// the desktop scene's settings (#387, #700). The scene is the only mode (ADR-0039).
import type { Config } from '../config.ts'
import type { Scene, ScenePart } from '../layout/settings.ts'
import { LayoutError, LayoutStore, setScenePart, type WidgetLayout } from '../layout/store.ts'
import { WIDGET_IDS } from '../plugins/plugins.gen.ts'
import { CliError, withDatabase } from './database.ts'
import { listPlugins } from './plugins.ts'

/** The portals on in this home that have a widget: the ones the portal order holds. */
async function onPortals(config: Config): Promise<string[]> {
  return (await listPlugins(config)).filter((p) => p.on && WIDGET_IDS.has(p.id)).map((p) => p.id)
}

/** `cli layout list`: each portal on with a widget, and each with a saved cluster. */
export async function listLayout(config: Config): Promise<WidgetLayout[]> {
  const portals = await onPortals(config)
  return withDatabase(config, (db) => new LayoutStore(db).list(portals))
}

/** `cli layout scene show` (#387): the scene as the scene window reads it. */
export async function showScene(config: Config): Promise<Scene> {
  const portals = await onPortals(config)
  return withDatabase(config, (db) => new LayoutStore(db).scene(portals))
}

/**
 * `cli layout scene set <part> <json>`: the same schemas as the hub's PATCH, so a value the hub
 * refuses is refused here too and nothing is saved. Safe with core quit or running: a running
 * core publishes the change within a second.
 */
export async function setScene(config: Config, part: ScenePart, body: unknown): Promise<unknown> {
  const portals = await onPortals(config)
  return withDatabase(config, async (db) => {
    try {
      return await setScenePart(new LayoutStore(db), part, body, new Date(), portals)
    } catch (err) {
      if (err instanceof LayoutError) throw new CliError(err.message)
      throw err
    }
  })
}

/**
 * `cli layout keep|unkeep <portal>` (#700): keeps one portal's body open beside the console, or
 * lets it go, through the store's one-id step, as `PUT /v1/layout/<portal>/kept` does: a portal
 * that isn't on with a widget, or a seventh, is refused and nothing is saved. A running core
 * publishes the change within a second.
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
