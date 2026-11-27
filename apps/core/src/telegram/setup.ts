// Builds core's Telegram bot from the config: the real Bot API, or the fake for dev runs and
// tests (which never reach Telegram), and the live or the dev bot's token (ADR-0011).
import type { Assistant } from '../assistant/assistant.ts'
import type { Config } from '../config.ts'
import type { DailySummary } from '../daily/summary.ts'
import type { FindingsStore } from '../findings/store.ts'
import type { MayTrust } from '../coach/trust.ts'
import type { TurnHistory } from '../assistant/turns.ts'
import { registerHeld } from '../confirm/held.ts'
import type { Plans } from '../confirm/plan.ts'
import { ConfirmService } from '../confirm/service.ts'
import type { Consent } from '../consent/consent.ts'
import type { Db } from '../db/client.ts'
import type { EventBus } from '../events/bus.ts'
import type { Logger } from '../log.ts'
import type { MemoryStore } from '../memory/store.ts'
import type { PluginHost } from '../plugins/host.ts'
import type { Scrubber } from '../secrets/scrubber.ts'
import type { SecretStore } from '../secrets/store.ts'
import type { AutomationsDoor } from './automations.ts'
import { TELEGRAM_KEY_SECRETS, telegramClient, type TelegramClient } from './client.ts'
import type { PluginCommands } from './commands.ts'
import { TelegramDispatch, type AlertButtons } from './dispatch.ts'
import { FakeTelegramClient } from './fake-client.ts'
import { TelegramJournal } from './journal.ts'
import { TelegramLocations } from './location.ts'
import { TelegramService } from './service.ts'
import { TelegramStore } from './store.ts'
import { ProposalTelegram } from './proposals.ts'
import type { ProposalService } from '../proposals/service.ts'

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
  /** The plugins' commands, built once by core and shared with the command bar (#504). */
  commands: PluginCommands
  /** A client a test drives; otherwise the config decides. */
  client?: TelegramClient
  /** The state store, shared with the alerts; a new one when not given. */
  store?: TelegramStore
  /** Where alerts' button presses go (ADR-0015). */
  alerts?: AlertButtons
  /** The daily summary, which /day prints (#108). */
  daily?: DailySummary
  /** The proposals inbox (#148): its messages, buttons and /proposals. */
  proposals?: ProposalService
  /** The questions' and proposals' clock; the real one unless a test says. */
  now?: () => Date
  /** Core's questions (#290: core builds them, so the hub and the tools reach them too). */
  confirms?: ConfirmService
  /** The automations, which /automations lists and switches (#159). */
  automations?: { door: AutomationsDoor; timeZone: () => string }
  /** The owner's findings (#505), which "Clunky:" and /finding save. */
  findings?: FindingsStore
  /** Core's bus, for `core.locationShared` (#509); none in a test that doesn't need it. */
  bus?: EventBus
  /** Counts the owner's Run and Cancel on held calls per action (#515). */
  trust?: Pick<MayTrust, 'answered'>
  /** The chats' open plans (ADR-0050, #1002): a Telegram chat's list, its Save and its Cancel. */
  plans?: Pick<Plans, 'pressed' | 'cancelled' | 'sent' | 'belongs' | 'open' | 'end'>
  /** The turns' record (ADR-0065): a held question's Run and Cancel are kept on its turn (#1200). */
  turns?: Pick<TurnHistory, 'answered'>
  /** Silas's memory (#152), which /memory lists and "forget …" asks to forget. */
  memory?: Pick<MemoryStore, 'get' | 'list' | 'forget'>
  /** The owner's consent by class (#112): a proposal kept off Telegram goes as a neutral line. */
  consent?: Pick<Consent, 'forProposal'>
}): TelegramService {
  const { config } = deps
  const client = deps.client ?? createTelegramClient(config, deps.secrets, deps.scrubber)
  // Core asks before it acts on an old message (#86); held tool calls run through the host.
  const now = deps.now === undefined ? {} : { now: deps.now }
  const confirms =
    deps.confirms ?? new ConfirmService({ db: deps.db, client, log: deps.log, ...now })
  registerHeld(confirms, {
    host: deps.host,
    may: (action) => deps.assistant.may(action),
    log: deps.log,
    ...(deps.trust === undefined ? {} : { trust: deps.trust }),
    ...(deps.turns === undefined
      ? {}
      : { turns: { turns: deps.turns, now: deps.now ?? (() => new Date()) } }),
  })
  const store = deps.store ?? new TelegramStore(deps.db)
  const proposals =
    deps.proposals === undefined
      ? null
      : new ProposalTelegram({
          proposals: deps.proposals,
          client,
          // Only while the bot is on, as alerts go (a paused bot sends nothing).
          owner: async () => {
            const { mode, chatId } = await store.get()
            return mode === 'on' ? chatId : null
          },
          log: deps.log,
          // A portal's name for the quiet check's question (#513).
          portalName: (id) =>
            deps.host.registry.plugins.find((pl) => pl.manifest.id === id)?.manifest.name ?? id,
          ...(deps.consent === undefined ? {} : { consent: deps.consent }),
          ...now,
        })
  return new TelegramService({
    bot: { key: config.telegramKey, client: config.telegramClient },
    client,
    store,
    // Every update and how far it got, with the action calls it made (#202).
    journal: new TelegramJournal(deps.db),
    host: deps.host,
    // The owner's own location goes to the presence portal's internal action (#509).
    locations: new TelegramLocations({
      host: deps.host,
      bus: deps.bus ?? null,
      log: deps.log,
      ...now,
    }),
    dispatch: new TelegramDispatch({
      client,
      assistant: deps.assistant,
      log: deps.log,
      commands: deps.commands,
      ...(deps.alerts === undefined ? {} : { alerts: deps.alerts }),
      ...(deps.daily === undefined ? {} : { daily: deps.daily }),
      ...(deps.automations === undefined ? {} : { automations: deps.automations }),
      ...(deps.findings === undefined ? {} : { findings: deps.findings }),
      confirms,
      proposals,
      ...(deps.plans === undefined ? {} : { plans: deps.plans }),
      ...(deps.memory === undefined
        ? {}
        : {
            memory: {
              store: deps.memory,
              portals: () =>
                deps.host.registry.plugins.map((p) => ({
                  id: p.manifest.id,
                  name: p.manifest.name,
                })),
            },
          }),
    }),
    log: deps.log,
  })
}
