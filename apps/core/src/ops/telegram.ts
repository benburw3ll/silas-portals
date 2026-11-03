// `cli telegram status|enable|disable`: whether core runs the Telegram bot (ADR-0011). Core reads
// the mode when it starts, so restart the shell after a change. Enabling refuses while another
// poller may hold the bot's token, or while no token is stored.
import type { Config } from '../config.ts'
import { resolvePaths } from '../paths.ts'
import { fileProvider, keyringProvider } from '../secrets/key-provider.ts'
import { Scrubber } from '../secrets/scrubber.ts'
import { SecretStore } from '../secrets/store.ts'
import { TELEGRAM_KEY_SECRETS } from '../telegram/client.ts'
import { importTelegramState, type TelegramImport } from '../telegram/import-legacy.ts'
import { telegramInterlock } from '../telegram/interlock.ts'
import { TelegramStore, type TelegramMode } from '../telegram/store.ts'
import { CliError, legacyRootOf, withDatabase } from './database.ts'

export interface TelegramReport {
  mode: TelegramMode
  /** Which bot core uses: the live one or the dev bot. */
  key: Config['telegramKey']
  tokenStored: boolean
  chatSet: boolean
  offset: number
}

async function report(config: Config, store: TelegramStore, secrets: SecretStore) {
  const s = await store.get()
  return {
    mode: s.mode,
    key: config.telegramKey,
    tokenStored: await secrets.has(TELEGRAM_KEY_SECRETS[config.telegramKey]),
    chatSet: s.chatId !== null,
    offset: s.offset,
  }
}

function withStores<T>(
  config: Config,
  use: (store: TelegramStore, secrets: SecretStore) => Promise<T>,
): Promise<T> {
  return withDatabase(config, async (db) => {
    const paths = resolvePaths(config.home)
    const keys =
      config.keyProvider === 'file'
        ? fileProvider(paths.devMasterKey)
        : keyringProvider(config.home)
    const secrets = await SecretStore.open(db, await keys.loadOrCreateKey(), new Scrubber())
    return await use(new TelegramStore(db), secrets)
  })
}

export const telegramStatus = (config: Config): Promise<TelegramReport> =>
  withStores(config, (store, secrets) => report(config, store, secrets))

export function setTelegramMode(config: Config, mode: TelegramMode): Promise<TelegramReport> {
  return withStores(config, async (store, secrets) => {
    if (mode === 'on') {
      const token = TELEGRAM_KEY_SECRETS[config.telegramKey]
      if (!(await secrets.has(token))) {
        throw new CliError(
          `No "${token}" bot token is stored. Run "cli secrets import-legacy" first ` +
            '(with --with-telegram for the live bot, at the cutover).',
        )
      }
      const blocked = await telegramInterlock(config)
      if (blocked !== null) throw new CliError(`Telegram stays off: ${blocked}.`)
    }
    await store.update({ mode })
    return await report(config, store, secrets)
  })
}

/** Copies v0.1's chat and update offset (data\hub\config.json), at the cutover. */
export function importTelegram(
  config: Config,
): Promise<{ result: TelegramImport; report: TelegramReport }> {
  const root = legacyRootOf(config)
  return withStores(config, async (store, secrets) => ({
    result: await importTelegramState(store, root),
    report: await report(config, store, secrets),
  }))
}
