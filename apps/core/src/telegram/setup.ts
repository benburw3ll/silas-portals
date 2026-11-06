// Builds core's Telegram bot from the config: the real Bot API, or the fake for dev runs and
// tests (which never reach Telegram), and the live or the dev bot's token (ADR-0011).
import type { Assistant } from '../assistant/assistant.ts'
import type { Config } from '../config.ts'
import type { DailySummary } from '../daily/summary.ts'
import { HELD_KIND, heldHandler } from '../confirm/held.ts'
import { ConfirmService } from '../confirm/service.ts'
import type { Db } from '../db/client.ts'
import type { Logger } from '../log.ts'
import type { PluginHost } from '../plugins/host.ts'
import type { Scrubber } from '../secrets/scrubber.ts'
import type { SecretStore } from '../secrets/store.ts'
import { TELEGRAM_KEY_SECRETS, telegramClient, type TelegramClient } from './client.ts'
import { PluginCommands } from './commands.ts'
import { TelegramDispatch, type AlertButtons } from './dispatch.ts'
import { FakeTelegramClient } from './fake-client.ts'
import { TelegramJournal } from './journal.ts'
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
  /** A client a test drives; otherwise the config decides. */
  client?: TelegramClient
  /** The state store, shared with the alerts; a new one when not given. */
  store?: TelegramStore
  /** Where alerts' button presses go (ADR-0015). */
  alerts?: AlertButtons
  /** The daily summary, which /day prints (#108). */
  daily?: DailySummary
}): TelegramService {
  const { config } = deps
  const client = deps.client ?? createTelegramClient(config, deps.secrets, deps.scrubber)
  // Core asks before it acts on an old message (#86); held tool calls run through the host.
  const confirms = new ConfirmService({ db: deps.db, client, log: deps.log })
  confirms.on(
    HELD_KIND,
    heldHandler({
      host: deps.host,
      may: (action) => deps.assistant.may(action),
      log: deps.log,
    }),
  )
  return new TelegramService({
    bot: { key: config.telegramKey, client: config.telegramClient },
    client,
    store: deps.store ?? new TelegramStore(deps.db),
    // Every update and how far it got, with the action calls it made (#202).
    journal: new TelegramJournal(deps.db),
    host: deps.host,
    dispatch: new TelegramDispatch({
      client,
      assistant: deps.assistant,
      log: deps.log,
      commands: new PluginCommands(deps.host, deps.log),
      ...(deps.alerts === undefined ? {} : { alerts: deps.alerts }),
      ...(deps.daily === undefined ? {} : { daily: deps.daily }),
      confirms,
    }),
    log: deps.log,
  })
}
