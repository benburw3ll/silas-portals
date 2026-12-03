// `cli coach quiet [on|off]` (#513): the quiet check's switch, off by default. With it on, a
// portal used most days that goes quiet gets one question in the proposals inbox.
//
// `cli coach run` (#147): sends the weekly brief now, whatever its day, time or switch, for trying
// it on a dev home. It writes it as the job does (one AI call, or the template with no key or a
// cap that refuses) into the Telegram chat and the desktop chat, and leaves the week's slot as it
// was. A running core's strip shows it unread at its next scene read.
import type { PluginDef } from '@silas/sdk'
import { pino } from 'pino'
import { createAiService } from '../ai/setup.ts'
import type { AiService } from '../ai/service.ts'
import { DESKTOP_CHAT } from '../assistant/actions.ts'
import { ChatMemory } from '../assistant/memory.ts'
import { AssistantStore } from '../assistant/store.ts'
import { BriefMark, WeeklyBrief } from '../coach/brief.ts'
import { QuietSwitch } from '../coach/quiet.ts'
import type { Config } from '../config.ts'
import { Consent } from '../consent/consent.ts'
import { ConsentStore } from '../consent/store.ts'
import { DailySummary } from '../daily/summary.ts'
import { EventBus } from '../events/bus.ts'
import { MasterStore } from '../masters/masters.ts'
import { resolvePaths } from '../paths.ts'
import { PluginHost, unavailable } from '../plugins/host.ts'
import { PLUGINS } from '../plugins/plugins.gen.ts'
import { PluginRegistry } from '../plugins/registry.ts'
import { PortalSwitches } from '../plugins/switches.ts'
import { ProfileStore } from '../profile/store.ts'
import { ProposalStore } from '../proposals/store.ts'
import { fileProvider, keyringProvider } from '../secrets/key-provider.ts'
import { Scrubber } from '../secrets/scrubber.ts'
import { SecretStore } from '../secrets/store.ts'
import { createTelegramClient } from '../telegram/setup.ts'
import { TelegramStore } from '../telegram/store.ts'
import { dayKey } from '../time.ts'
import { CliError, withDatabase } from './database.ts'

export async function quietCommand(config: Config, args: readonly string[]): Promise<string> {
  const [to, ...more] = args
  if (more.length > 0 || (to !== undefined && to !== 'on' && to !== 'off')) {
    throw new CliError('Use: coach quiet [on|off]')
  }
  const on = await withDatabase(config, async (db) => {
    const sw = new QuietSwitch(db)
    return to === undefined ? await sw.get() : await sw.set(to === 'on')
  })
  return on
    ? 'The quiet check is on: a portal used most days that goes quiet gets one question.'
    : 'The quiet check is off.'
}

const keysOf = (config: Config) =>
  config.keyProvider === 'file'
    ? fileProvider(resolvePaths(config.home).devMasterKey)
    : keyringProvider(config.home)

/** `cli coach run`: the weekly brief, now. Never makes a master key: a home with none gets the template. */
export function briefRun(config: Config, plugins: readonly PluginDef[] = PLUGINS): Promise<string> {
  return withDatabase(config, async (db) => {
    const log = pino({ level: 'silent' })
    const registry = new PluginRegistry(
      await new PortalSwitches(db, plugins, config.devPlugins).on(),
    )
    const profile = await ProfileStore.open(db, log)
    const timeZone = () => profile.timeZone()
    const store = await AssistantStore.open(db, log, () => dayKey(new Date(), timeZone()))
    const masters = await MasterStore.open(db)
    const consent = new Consent({
      store: await ConsentStore.open(db),
      plugins: () => registry.plugins,
      log,
    })
    const key = await keysOf(config).loadKey()
    const scrubber = new Scrubber()
    const secrets = key === null ? null : await SecretStore.open(db, key, scrubber)
    // The portals' hooks only read, and never ask for AI.
    const noAi = { forPlugin: () => unavailable('AI') } as unknown as AiService
    const host = new PluginHost(registry, {
      bus: new EventBus(log),
      log,
      ai: noAi,
      profile: () => profile.get(),
      home: config.home,
      db: db.plugins,
    })
    const telegramStore = new TelegramStore(db)
    const brief = new WeeklyBrief({
      db,
      mark: new BriefMark(db),
      ai: secrets === null ? null : createAiService({ config, db, secrets, profile, log, consent }),
      settings: () => store.get(),
      ownerName: () => profile.get().name,
      timeZone,
      daily: new DailySummary({ db, host, log, timeZone, consent }),
      plugins: () => registry.plugins,
      host,
      masters,
      proposals: new ProposalStore(db),
      memory: new ChatMemory(db),
      telegram:
        secrets === null
          ? null
          : {
              client: createTelegramClient(config, secrets, scrubber),
              state: () => telegramStore.get(),
            },
      desktopChat: DESKTOP_CHAT,
      log,
    })
    const sent = await brief.send(new Date())
    const how = sent.via === 'ai' ? 'written by the AI' : `the free template (${sent.reason ?? ''})`
    return `Sent the weekly brief, ${how}, to ${sent.telegram ? 'Telegram and ' : ''}the desktop chat.`
  })
}
