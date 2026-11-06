// `cli telegram status|enable|disable`: whether core runs the Telegram bot (ADR-0011). Core reads
// the mode when it starts, so restart the shell after a change. Enabling refuses while no token
// is stored. `cli telegram profile` sets the bot's name, descriptions and command menu from the
// assistant's settings (ADR-0018).
import type { PluginDef } from '@silas/sdk'
import { pino } from 'pino'
import { AssistantStore } from '../assistant/store.ts'
import type { Config } from '../config.ts'
import type { Db } from '../db/client.ts'
import { PLUGINS } from '../plugins/plugins.gen.ts'
import { PluginRegistry } from '../plugins/registry.ts'
import { PortalSwitches } from '../plugins/switches.ts'
import { resolvePaths } from '../paths.ts'
import { fileProvider, keyringProvider } from '../secrets/key-provider.ts'
import { Scrubber } from '../secrets/scrubber.ts'
import { SecretStore } from '../secrets/store.ts'
import { TELEGRAM_KEY_SECRETS, type BotCommand, type TelegramClient } from '../telegram/client.ts'
import { checkToken, describeLive, liveOf, type LiveLevel } from '../telegram/live.ts'
import { createTelegramClient } from '../telegram/setup.ts'
import { probeCore } from '../core-file.ts'
import { TelegramStore, type TelegramMode } from '../telegram/store.ts'
import { CliError, withDatabase } from './database.ts'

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
  use: (store: TelegramStore, secrets: SecretStore, db: Db) => Promise<T>,
): Promise<T> {
  return withDatabase(config, async (db) => {
    const paths = resolvePaths(config.home)
    const keys =
      config.keyProvider === 'file'
        ? fileProvider(paths.devMasterKey)
        : keyringProvider(config.home)
    const secrets = await SecretStore.open(db, await keys.loadOrCreateKey(), new Scrubber())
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
  return withStores(config, async (store, secrets) => {
    const r = await report(config, store, secrets)
    const probe = await probeCore(resolvePaths(config.home).coreFile)
    const live = probe?.health == null ? null : liveOf(probe.health)
    if (live !== null) return { ...r, live: { from: 'core', ...describeLive(live) } }
    const client =
      opts.client ??
      (config.telegramClient === 'fake' || !r.tokenStored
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

/** Telegram's limits for a bot's profile. */
const MAX_DESCRIPTION = 512
const MAX_SHORT_DESCRIPTION = 120
const MAX_COMMAND_DESCRIPTION = 256

/** Core's own commands for the menu (telegram/dispatch.ts answers them); /start stays out of it. */
const CORE_MENU: readonly BotCommand[] = [
  { command: 'ask', description: 'Ask me anything (or just type it)' },
  { command: 'think', description: 'Ask with the larger model' },
  { command: 'rules', description: 'The rules I follow' },
  { command: 'reset', description: 'Clear our conversation memory' },
  { command: 'help', description: 'What I can do' },
]

export interface BotProfile {
  name: string
  description: string
  shortDescription: string
  commands: BotCommand[]
}

/** The bot's profile for the assistant's name: core's commands, then every plugin's. */
export function botProfile(
  name: string,
  pluginCommands: readonly { command: string; description: string }[],
): BotProfile {
  return {
    name,
    description:
      `${name} is the assistant in Silas Portals, a personal hub with many portals. Telegram is one of them. ${name} answers its owner's chat only.`.slice(
        0,
        MAX_DESCRIPTION,
      ),
    shortDescription: `${name}, the assistant in Silas Portals.`.slice(0, MAX_SHORT_DESCRIPTION),
    commands: [
      ...CORE_MENU,
      ...pluginCommands.map((c) => ({
        command: c.command,
        description: c.description.slice(0, MAX_COMMAND_DESCRIPTION),
      })),
    ],
  }
}

/**
 * `cli telegram profile`: sets the bot's name, descriptions and command menu from the assistant's
 * settings, on the bot the config picks (live or dev). Run it again after renaming the assistant.
 */
export function setTelegramProfile(
  config: Config,
  opts: { client?: TelegramClient; plugins?: readonly PluginDef[] } = {},
): Promise<BotProfile> {
  return withStores(config, async (_store, secrets, db) => {
    const token = TELEGRAM_KEY_SECRETS[config.telegramKey]
    if (opts.client === undefined && !(await secrets.has(token))) {
      throw new CliError(`No "${token}" bot token is stored. Run "cli secrets set ${token}" first.`)
    }
    const today = new Date().toISOString().slice(0, 10)
    const settings = (await AssistantStore.open(db, pino({ level: 'silent' }), () => today)).get()
    // The portals switched on in this home (#201) give the menu its commands.
    const registry = new PluginRegistry(
      await new PortalSwitches(db, opts.plugins ?? PLUGINS, config.devPlugins).on(),
    )
    const profile = botProfile(
      settings.name,
      registry.commands.map((c) => c.def),
    )
    const client = opts.client ?? createTelegramClient(config, secrets, new Scrubber())
    await client.setMyName(profile.name)
    await client.setMyDescription(profile.description)
    await client.setMyShortDescription(profile.shortDescription)
    await client.setMyCommands(profile.commands)
    return profile
  })
}
