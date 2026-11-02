import { fileURLToPath } from 'node:url'
import type { MigrationSource } from './migrate.ts'

/** Core's own migrations; plugin sources are added by the plugin registry (M1.5). */
export const CORE_MIGRATIONS: MigrationSource = {
  owner: 'core',
  dir: fileURLToPath(new URL('../../migrations/core/', import.meta.url)),
}
