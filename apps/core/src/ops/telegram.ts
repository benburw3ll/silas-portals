// `cli telegram status|enable|disable`: whether core runs the Telegram bot (ADR-0011). Core reads
// the mode when it starts, so restart the shell after a change. Enabling refuses while no token
// is stored. `cli telegram profile` sets the bot's name, descriptions and command menu from the
// assistant's settings (ADR-0018); core also sets them by itself at start when they changed
// (#203).
import type { PluginDef } from '@silas/sdk'
import { pino } from 'pino'
import { AssistantStore } from '../assistant/store.ts'
import type { Config } from '../config.ts'
import type { Db } from '../db/client.ts'
import { PLUGINS } from '../plugins/plugins.gen.ts'
import { PluginRegistry } from '../plugins/registry.ts'
import { PortalSwitches } from '../plugins/switches.ts'
import { resolvePaths } from '../paths.ts'
import { ProfileStore } from '../profile/store.ts'
import { keyProviderFor } from '../secrets/key-provider.ts'
import { Scrubber } from '../secrets/scrubber.ts'
import { SecretStore } from '../secrets/store.ts'
import { TELEGRAM_KEY_SECRETS, type TelegramClient } from '../telegram/client.ts'
import { botKey, botProfile, profileMarks, type BotProfile } from '../telegram/menu.ts'
import { checkToken, describeLive, liveOf, type LiveLevel } from '../telegram/live.ts'
import { createTelegramClient } from '../telegram/setup.ts'
import { probeCore } from '../core-file.ts'
import { TelegramStore, type TelegramMode } from '../telegram/store.ts'
import { dayKey } from '../time.ts'
import { CliError, withDatabase } from './database.ts'

export interface TelegramReport {
  mode: TelegramMode
  /** Which bot core uses: the live one or the dev bot. */
  key: Config['telegramKey']
  tokenStored: boolean
  chatSet: boolean
  offset: number
}

/** `secrets` is null on a home with no master key yet: nothing can be stored there (#960). */
async function report(config: Config, store: TelegramStore, secrets: SecretStore | null) {
  const s = await store.get()
  return {
    mode: s.mode,
    key: config.telegramKey,
    tokenStored: secrets !== null && (await secrets.has(TELEGRAM_KEY_SECRETS[config.telegramKey])),
    chatSet: s.chatId !== null,
    offset: s.offset,
  }
}

/** For a command that changes something: makes the home's master key when there is none. */
function withStores<T>(
  config: Config,
  use: (store: TelegramStore, secrets: SecretStore, db: Db) => Promise<T>,
): Promise<T> {
  return withDatabase(config, async (db) => {
    const key = await keyProviderFor(config).loadOrCreateKey()
    const secrets = await SecretStore.open(db, key, new Scrubber())
    return await use(new TelegramStore(db), secrets, db)
  })
}

/**
 * For a read (#960): never writes a master key. A home with none has no secret to read, so
 * `secrets` is null there, and a mistyped SILAS_HOME leaves nothing behind in the keyring.
 */
function withStoresForRead<T>(
  config: Config,
  use: (store: TelegramStore, secrets: SecretStore | null, db: Db) => Promise<T>,
): Promise<T> {
  return withDatabase(config, async (db) => {
    const key = await keyProviderFor(config).loadKey()
    const secrets = key === null ? null : await SecretStore.open(db, key, new Scrubber())
    return await use(new TelegramStore(db), secrets, db)
  })
}

export interface TelegramStatusReport extends TelegramReport {
  /**
   * What the poller is doing (#195): the running core's own word, or, with no core running and
   * Telegram on, whether getMe takes the token. Null when there is nothing to ask.
   */
  live: { from: 'core' | 'token'; level: LiveLevel; detail: string } | null
}

export function telegramStatus(
  config: Config,
  opts: { client?: TelegramClient } = {},
): Promise<TelegramStatusReport> {
  return withStoresForRead(config, async (store, secrets) => {
    const r = await report(config, store, secrets)
    const probe = await probeCore(resolvePaths(config.home).coreFile)
    const live = probe?.health == null ? null : liveOf(probe.health)
    if (live !== null) return { ...r, live: { from: 'core', ...describeLive(live) } }
    const client =
      opts.client ??
      (config.telegramClient === 'fake' || secrets === null || !r.tokenStored
        ? null
        : createTelegramClient(config, secrets, new Scrubber()))
    if (r.mode !== 'on' || client === null) return { ...r, live: null }
    return { ...r, live: { from: 'token', ...(await checkToken(client)) } }
  })
}

export function setTelegramMode(config: Config, mode: TelegramMode): Promise<TelegramReport> {
  return withStores(config, async (store, secrets) => {
    if (mode === 'on') {
      const token = TELEGRAM_KEY_SECRETS[config.telegramKey]
      if (!(await secrets.has(token))) {
        throw new CliError(
          `No "${token}" bot token is stored. Run "cli secrets set ${token}" first.`,
        )
      }
    }
    await store.update({ mode })
    return await report(config, store, secrets)
  })
}

/**
 * `cli telegram profile`: sets the bot's name, descriptions and command menu from the assistant's
 * settings, on the bot the config picks (live or dev). Core does the same by itself at start when
 * they changed (#203); this sets them now, and notes them so the next start needn't.
 */
export function setTelegramProfile(
  config: Config,
  opts: { client?: TelegramClient; plugins?: readonly PluginDef[] } = {},
): Promise<BotProfile> {
  return withStores(config, async (store, secrets, db) => {
    const token = TELEGRAM_KEY_SECRETS[config.telegramKey]
    if (opts.client === undefined && !(await secrets.has(token))) {
      throw new CliError(`No "${token}" bot token is stored. Run "cli secrets set ${token}" first.`)
    }
    // Read only, but in the owner's day all the same, as core's own store has it.
    const log = pino({ level: 'silent' })
    const owner = await ProfileStore.open(db, log)
    const today = () => dayKey(new Date(), owner.timeZone())
    const settings = (await AssistantStore.open(db, log, today)).get()
    // The portals switched on in this home (#201) give the menu its commands.
    const on = await new PortalSwitches(db, opts.plugins ?? PLUGINS, config.devPlugins).on()
    const profile = botProfile(settings.name, new PluginRegistry(on).plugins)
    const client = opts.client ?? createTelegramClient(config, secrets, new Scrubber())
    await client.setMyName(profile.name)
    await client.setMyDescription(profile.description)
    await client.setMyShortDescription(profile.shortDescription)
    await client.setMyCommands(profile.commands)
    const bot = botKey({ key: config.telegramKey, client: config.telegramClient })
    await store.noteMenu(bot, { ...profileMarks(profile), retryAt: null })
    return profile
  })
}

/** Where the owner makes a pairing code while a running core can't take a request from here. */
export const PAIR_IN_HUB = 'Make the code in the hub: Silas page, Pair a chat.'

/**
 * `cli telegram pair` (#297). The code lives in the running core's memory, so only that core can
 * make one, and only for an admin token it knows. It knows the tokens it read when it started
 * and the shell's, held in memory (`auth/tokens.ts`), so a token this process stored now would
 * be refused: the command finds the running core and says where to make the code instead.
 */
export function telegramPair(config: Config): Promise<string> {
  return withStores(config, async (store) => {
    if ((await store.get()).chatId !== null) {
      throw new CliError('A chat is already set: there is nothing to pair.')
    }
    const probe = await probeCore(resolvePaths(config.home).coreFile)
    if (probe?.health == null) {
      throw new CliError('Core is not running: start Silas Portals, then run this again.')
    }
    return PAIR_IN_HUB
  })
}
