// `cli assistant import-legacy`: brings v0.1's bot settings (rules, tool switches, limits) into
// the assistant, for the final copy at the Telegram cutover. Core keeps the settings in memory,
// so restart the shell afterwards.
import { pino } from 'pino'
import { importAssistantSettings, type AssistantImport } from '../assistant/import-legacy.ts'
import { AssistantStore } from '../assistant/store.ts'
import type { Config } from '../config.ts'
import { ProfileStore } from '../profile/store.ts'
import { dayKey } from '../time.ts'
import { legacyRootOf, withDatabase } from './database.ts'

export async function importAssistant(
  config: Config,
  overwrite: boolean,
): Promise<AssistantImport> {
  const root = legacyRootOf(config)
  const log = pino({ level: 'silent' })
  return await withDatabase(config, async (db) => {
    const profile = await ProfileStore.open(db, log)
    const store = await AssistantStore.open(db, log, () => dayKey(new Date(), profile.timeZone()))
    return await importAssistantSettings(store, root, log, { overwrite })
  })
}
