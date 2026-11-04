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
import { TelegramDispatch } from './dispatch.ts'
import { FakeTelegramClient } from './fake-client.ts'
import { legacyHelp, LegacyTelegramForwarder } from './forward.ts'
import { telegramInterlock } from './interlock.ts'
import { TelegramService } from './service.ts'
import { TelegramStore } from './store.ts'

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
}): TelegramService {
  const { config } = deps
  const client =
    deps.client ??
    (config.telegramClient === 'fake'
      ? new FakeTelegramClient()
      : telegramClient(deps.secrets, TELEGRAM_KEY_SECRETS[config.telegramKey], deps.scrubber))
  return new TelegramService({
    bot: { key: config.telegramKey, client: config.telegramClient },
    client,
    store: new TelegramStore(deps.db),
    dispatch: new TelegramDispatch({
      client,
      assistant: deps.assistant,
      log: deps.log,
      forwarder: deps.bridge === null ? null : new LegacyTelegramForwarder(deps.bridge, deps.log),
      ...(deps.bridge === null ? {} : { moreHelp: legacyHelp }),
      commands: new PluginCommands(deps.host, deps.log),
    }),
    log: deps.log,
    interlock: () => telegramInterlock(config),
  })
}
