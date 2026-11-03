// `cli layout ...`: the saved widget layout, and bringing a widget's place over from v0.1 at its
// cutover. The shell reads the layout when core starts, so restart the shell after an import.
import type { Config } from '../config.ts'
import {
  importLegacyLayout,
  LegacyLayoutError,
  type LayoutImport,
} from '../layout/import-legacy.ts'
import { LayoutStore, WidgetId, type WidgetLayout } from '../layout/store.ts'
import { CliError, legacyRootOf, withDatabase } from './database.ts'

export const listLayout = (config: Config): Promise<WidgetLayout[]> =>
  withDatabase(config, (db) => new LayoutStore(db).list())

export async function importLayout(
  config: Config,
  widgets: readonly string[],
): Promise<LayoutImport[]> {
  const root = legacyRootOf(config)
  if (widgets.length === 0) throw new CliError('Name the widgets to import, such as "usage".')
  const bad = widgets.filter((w) => !WidgetId.safeParse(w).success)
  if (bad.length > 0) throw new CliError(`Not a widget id: ${bad.join(', ')}`)
  return await withDatabase(config, async (db) => {
    try {
      return await importLegacyLayout(new LayoutStore(db), root, widgets)
    } catch (err) {
      if (err instanceof LegacyLayoutError) throw new CliError(err.message)
      throw err
    }
  })
}
