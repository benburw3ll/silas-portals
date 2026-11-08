// `cli layout list` and `cli layout tidy`: the saved widget layout, and a tidy without the tray.
import type { Config } from '../config.ts'
import type { Compact } from '../layout/settings.ts'
import { LayoutStore, type WidgetLayout } from '../layout/store.ts'
import type { TidyResult } from '../layout/tidy.ts'
import { withDatabase } from './database.ts'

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
