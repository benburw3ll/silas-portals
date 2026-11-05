// Builds core's Telegram bot from the config: the real Bot API, or the fake for dev runs and
// tests (which never reach Telegram), and the live or the dev bot's token (ADR-0011).
import type { Assistant } from '../assistant/assistant.ts'
import type { Config } from '../config.ts'
import type { Db } from '../db/client.ts'
import type { LegacyBridge } from '../legacy/bridge.ts'
import type { Logger } from '../log.ts'
import type { PluginHost } from '../plugins/host.ts'
import type { Scrubber } from '../secrets/scrubber.ts'
import type { SecretStore } from '../secrets/store.ts'
import { TELEGRAM_KEY_SECRETS, telegramClient, type TelegramClient } from './client.ts'
import { PluginCommands } from './commands.ts'
import { TelegramDispatch, type AlertButtons } from './dispatch.ts'
import { FakeTelegramClient } from './fake-client.ts'
import { legacyButtonCommand, legacyHelp, LegacyTelegramForwarder } from './forward.ts'
import { telegramInterlock } from './interlock.ts'
import { TelegramService } from './service.ts'
import { TelegramStore } from './store.ts'

/** The Telegram client the config picks: the real Bot API, or the fake that reaches nothing. */
export function createTelegramClient(
  config: Config,
  secrets: SecretStore,
  scrubber: Scrubber,
): TelegramClient {
  return config.telegramClient === 'fake'
    ? new FakeTelegramClient()
    : telegramClient(secrets, TELEGRAM_KEY_SECRETS[config.telegramKey], scrubber)
}

export function createTelegram(deps: {
  config: Config
  db: Db
  secrets: SecretStore
  scrubber: Scrubber
  assistant: Assistant
  log: Logger
  /** The plugins, whose Telegram commands core answers (ADR-0014). */
  host: PluginHost
  /** v0.1's hub, which takes the commands and buttons core doesn't own; null without a legacy root. */
  bridge: LegacyBridge | null
  /** A client a test drives; otherwise the config decides. */
  client?: TelegramClient
  /** The state store, shared with the alerts; a new one when not given. */
  store?: TelegramStore
  /** Where alerts' button presses go (ADR-0015). */
  alerts?: AlertButtons
}): TelegramService {
  const { config } = deps
  const client = deps.client ?? createTelegramClient(config, deps.secrets, deps.scrubber)
  const commands = new PluginCommands(deps.host, deps.log)
  const inCore = (command: string) => commands.find(command) !== undefined
  return new TelegramService({
    bot: { key: config.telegramKey, client: config.telegramClient },
    client,
    store: deps.store ?? new TelegramStore(deps.db),
    dispatch: new TelegramDispatch({
      client,
      assistant: deps.assistant,
      log: deps.log,
      forwarder: deps.bridge === null ? null : new LegacyTelegramForwarder(deps.bridge, deps.log),
      ...(deps.bridge === null ? {} : { moreHelp: () => legacyHelp(inCore) }),
      // Even without v0.1, its old messages' buttons run core's command once a plugin has it.
      legacyButton: (data) => legacyButtonCommand(data, inCore),
      commands,
      ...(deps.alerts === undefined ? {} : { alerts: deps.alerts }),
    }),
    log: deps.log,
    interlock: () => telegramInterlock(config),
  })
}
