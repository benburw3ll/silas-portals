// `cli layout list`: the saved widget layout.
import type { Config } from '../config.ts'
import { LayoutStore, type WidgetLayout } from '../layout/store.ts'
import { withDatabase } from './database.ts'

export const listLayout = (config: Config): Promise<WidgetLayout[]> =>
  withDatabase(config, (db) => new LayoutStore(db).list())
