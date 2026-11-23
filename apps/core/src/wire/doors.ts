// The doors' wiring (#1154): Telegram, the phone's door, and the alerts that go out through it.
// The alerts are needed before the host exists and the bot only once Silas does, so wireDoors()
// returns the bot as a later step, and that step returns the one that says core is back. A new
// door (another way for the owner to reach Silas) is wired here, beside Telegram.
import type { AlertDef } from '@silas/sdk'
import { CORE_ALERTS } from '../alerts/core-alerts.ts'
import { AlertService } from '../alerts/service.ts'
import type { Assistant } from '../assistant/assistant.ts'
import {
  AUTOMATION_ALERT,
  AUTOMATION_STOPPED,
  type AutomationEngine,
} from '../automations/engine.ts'
import type { BuildStart } from '../build-start.ts'
import type { MayTrust } from '../coach/trust.ts'
import type { Plans } from '../confirm/plan.ts'
import type { ConfirmService } from '../confirm/service.ts'
import type { CoreBase } from '../core.ts'
import type { DailySummary } from '../daily/summary.ts'
import type { FindingsStore } from '../findings/store.ts'
import type { PluginHost } from '../plugins/host.ts'
import type { PluginRegistry } from '../plugins/registry.ts'
import type { ProposalService } from '../proposals/service.ts'
import { BACK_ALERT, sayBack, type Alive } from '../telegram/back.ts'
import type { TelegramClient } from '../telegram/client.ts'
import { PluginCommands } from '../telegram/commands.ts'
import { syncMenu, type MenuSync } from '../telegram/menu.ts'
import type { TelegramService } from '../telegram/service.ts'
import { createTelegram, createTelegramClient } from '../telegram/setup.ts'
import { TelegramStore } from '../telegram/store.ts'
import { BUILD, DEV_BUILD } from '../version.ts'
import type { Stores } from './storage.ts'

/** What this start says through the bot once it runs; neither promise ever rejects. */
export interface Announced {
  /** Whether this start said Silas is back (#195), once it has decided. */
  back: Promise<Awaited<ReturnType<typeof sayBack>>>
  /** What this start did about the bot's profile and menu (#203), once done. */
  menu: Promise<MenuSync>
  /** At the stop: neither waits for the poller any longer. */
  abort: () => void
}

export interface TelegramWiring {
  /** The portals' commands, built once for the bot and the command bar (#504). */
  commands: PluginCommands
  telegram: TelegramService
  /** After `telegram.start()`: the back line, then the bot's profile and menu. Not awaited. */
  announce: (deps: {
    build: BuildStart
    /** The last record that core was alive before this start wrote its own (#195). */
    previous: Alive | null
    now: Date
  }) => Announced
}

export interface DoorsWiring {
  telegramClient: TelegramClient
  telegramStore: TelegramStore
  alerts: AlertService
  /** The portals' commands, then the bot. */
  telegram: (deps: {
    host: PluginHost
    daily: DailySummary
    assistant: Assistant
    proposals: ProposalService
    confirms: ConfirmService
    automations: AutomationEngine
    findings: FindingsStore
    trust: MayTrust
    plans: Plans
  }) => TelegramWiring
}

export function wireDoors(
  base: CoreBase,
  deps: {
    registry: PluginRegistry
    pluginIds: readonly string[]
    stores: Pick<Stores, 'secrets' | 'timeZone' | 'assistantStore'>
    /** The nudges' hidden alerts (wire/automations.ts). */
    nudgeDefs: readonly AlertDef[]
    /** The host and Silas, made after this step: read at call time, never while wiring. */
    host: () => PluginHost
    assistant: () => Assistant
  },
): DoorsWiring {
  const { config, opts, db, log, scrubber, bus } = base
  const { registry } = deps
  const { secrets, timeZone, assistantStore } = deps.stores
  const telegramClient = opts.telegramClient ?? createTelegramClient(config, secrets, scrubber)
  const telegramStore = new TelegramStore(db)
  const alerts = new AlertService({
    defs: [...registry.alerts, ...deps.nudgeDefs, ...CORE_ALERTS],
    hidden: deps.nudgeDefs.map((d) => d.name),
    db,
    telegram: telegramStore,
    client: telegramClient,
    host: deps.host,
    log,
    off: (id) => registry.offPlugin(id),
    timeZone,
    // Nothing answers them, so the next raise sends afresh.
    closeOnSend: [BACK_ALERT.name, AUTOMATION_ALERT.name, AUTOMATION_STOPPED.name],
    portalName: (id) => registry.plugins.find((p) => p.manifest.id === id)?.manifest.name ?? id,
    // What went joins the owner's conversation (#208); alerts go only to the owner's chat.
    noteSent: (chat, note) => deps.assistant().noteSent('telegram', String(chat), note),
    bus,
  })
  return {
    telegramClient,
    telegramStore,
    alerts,
    telegram: (made) => {
      const { host, assistant, plans } = made
      // Once, for the bot and the command bar (#504), so a home with no bot still has the bar.
      const commands = new PluginCommands(host, log)
      const telegram = createTelegram({
        config,
        db,
        secrets,
        scrubber,
        assistant,
        log,
        host,
        commands,
        client: telegramClient,
        store: telegramStore,
        alerts,
        daily: made.daily,
        proposals: made.proposals,
        confirms: made.confirms,
        automations: { door: made.automations, timeZone },
        findings: made.findings,
        bus,
        trust: made.trust,
        plans,
      })
      const announce: TelegramWiring['announce'] = ({ build, previous, now }) => {
        // Tests shorten how long both wait for the poller to settle.
        const settle =
          opts.backSettleMs === undefined ? {} : { settleMs: opts.backSettleMs, tickMs: 10 }
        const stop = new AbortController()
        // Not awaited: the line waits for the poller, and the start never waits for the line.
        const back = sayBack({
          name: () => assistantStore.get().name,
          build,
          previous,
          plugins: deps.pluginIds,
          now,
          alerts: alerts.forOwner('core'),
          telegram,
          store: telegramStore,
          log,
          signal: stop.signal,
          ...settle,
        })
        // The bot's profile and menu follow the portals (#203): set once the poller is up, and
        // only what changed since core last set it. Not awaited either.
        const menu = syncMenu({
          client: telegramClient,
          store: telegramStore,
          bot: { key: config.telegramKey, client: config.telegramClient },
          name: assistant.store.updatedAt === null ? null : assistant.store.get().name,
          plugins: registry.plugins,
          dev: config.devPlugins || (opts.build ?? BUILD).id === DEV_BUILD.id,
          telegram,
          log,
          signal: stop.signal,
          ...settle,
        })
        return {
          back,
          menu,
          abort: () => {
            stop.abort()
          },
        }
      }
      return { commands, telegram, announce }
    },
  }
}
