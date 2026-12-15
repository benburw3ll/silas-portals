// `cli coach quiet [on|off]` (#513): the quiet check's switch, off by default. With it on, a
// portal used most days that goes quiet gets one question in the proposals inbox.
//
// `cli coach on|off`, `run`, `preview` and `notices` (#147, #1482): the weekly report's switch,
// the report sent now whatever its day, time or switch, the same only printed, and what Silas
// noticed. `run` writes it as the job does (one AI call, or plain sentences with no key or a cap
// that refuses) into the Telegram chat and the desktop chat, and leaves the week's slot as it was.
// A running core's strip shows it unread at its next scene read, and answers its buttons.
import type { PluginDef } from '@silas/sdk'
import { pino } from 'pino'
import { createAiService } from '../ai/setup.ts'
import type { AiService } from '../ai/service.ts'
import { DESKTOP_CHAT } from '../assistant/actions.ts'
import { ChatMemory } from '../assistant/memory.ts'
import { AssistantStore } from '../assistant/store.ts'
import { BRIEF_DAYS, CLOCK, type BriefDay } from '../assistant/settings.ts'
import { BriefMark, WeeklyBrief, type BriefSent } from '../coach/brief.ts'
import { QuietSwitch } from '../coach/quiet.ts'
import type { Config } from '../config.ts'
import { ConfirmService } from '../confirm/service.ts'
import { Consent } from '../consent/consent.ts'
import { ConsentStore } from '../consent/store.ts'
import { DailySummary } from '../daily/summary.ts'
import { EventBus } from '../events/bus.ts'
import { MasterStore } from '../masters/masters.ts'
import { Notices } from '../notices/service.ts'
import { PluginHost, unavailable } from '../plugins/host.ts'
import { PLUGINS } from '../plugins/plugins.gen.ts'
import { PluginRegistry } from '../plugins/registry.ts'
import { PortalSwitches } from '../plugins/switches.ts'
import { ProfileStore } from '../profile/store.ts'
import { goalKind, reminderKind } from '../proposals/appliers.ts'
import { ProposalService } from '../proposals/service.ts'
import { ProposalStore } from '../proposals/store.ts'
import { keyProviderFor } from '../secrets/key-provider.ts'
import { Scrubber } from '../secrets/scrubber.ts'
import { SecretStore } from '../secrets/store.ts'
import { FakeTelegramClient } from '../telegram/fake-client.ts'
import { createTelegramClient } from '../telegram/setup.ts'
import { TelegramStore } from '../telegram/store.ts'
import { dayKey } from '../time.ts'
import { Timeline } from '../timeline/timeline.ts'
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

const DAYS = BRIEF_DAYS.join(', ')

/** `cli coach on [--day sun] [--at 18:00]` and `cli coach off` (#1482): the weekly report's switch. */
export async function reportSwitch(
  config: Config,
  on: boolean,
  args: readonly string[],
): Promise<string> {
  const usage = new CliError(
    `Use: coach on [--day ${BRIEF_DAYS.join('|')}] [--at HH:MM], or coach off`,
  )
  const brief: { on: boolean; day?: BriefDay; at?: string } = { on }
  for (let i = 0; i < args.length; i += 2) {
    const [name, value] = [args[i], args[i + 1]]
    if (!on || value === undefined) throw usage
    if (name === '--day') {
      const day = BRIEF_DAYS.find((d) => d === value)
      if (day === undefined) throw new CliError(`A day is one of ${DAYS}.`)
      brief.day = day
    } else if (name === '--at') {
      if (!CLOCK.test(value)) throw new CliError('A time is HH:MM, such as 18:00.')
      brief.at = value
    } else throw usage
  }
  return await withDatabase(config, async (db) => {
    const log = pino({ level: 'silent' })
    const profile = await ProfileStore.open(db, log)
    const store = await AssistantStore.open(db, log, () => dayKey(new Date(), profile.timeZone()))
    const now = (await store.update({ brief })).brief
    return now.on
      ? `The weekly report is on: ${now.day} at ${now.at}.`
      : 'The weekly report is off.'
  })
}

/** The weekly report and what it stands on, for one command: no master key is ever made. */
function withReport<T>(
  config: Config,
  plugins: readonly PluginDef[],
  use: (made: { brief: WeeklyBrief; notices: Notices }) => Promise<T>,
): Promise<T> {
  return withDatabase(config, async (db) => {
    const log = pino({ level: 'silent' })
    const registry = new PluginRegistry(
      await new PortalSwitches(db, plugins, config.devPlugins).on(),
    )
    const running = () => registry.plugins
    const profile = await ProfileStore.open(db, log)
    const timeZone = () => profile.timeZone()
    const store = await AssistantStore.open(db, log, () => dayKey(new Date(), timeZone()))
    const masters = await MasterStore.open(db)
    const consent = new Consent({ store: await ConsentStore.open(db), plugins: running, log })
    const key = await keyProviderFor(config).loadKey()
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
    const timeline = new Timeline({ db, log, plugins: running })
    const daily = new DailySummary({ db, host, log, timeZone, consent })
    const notices = new Notices({
      db,
      timeline: () => timeline,
      host: () => host,
      masters,
      plugins: running,
      daily: () => daily,
      timeZone,
      log,
    })
    const proposals = new ProposalService({ store: new ProposalStore(db), log, timeZone })
    proposals.register('goal', goalKind({ plugins: running, masters }))
    proposals.register('reminder', reminderKind({ plugins: running, masters }))
    const telegramStore = new TelegramStore(db)
    const client =
      secrets === null ? new FakeTelegramClient() : createTelegramClient(config, secrets, scrubber)
    const brief = new WeeklyBrief({
      db,
      mark: new BriefMark(db),
      ai: secrets === null ? null : createAiService({ config, db, secrets, profile, log, consent }),
      settings: () => store.get(),
      ownerName: () => profile.get().name,
      timeZone,
      notices,
      proposals,
      confirms: new ConfirmService({ db, client, log }),
      memory: new ChatMemory(db),
      telegram: secrets === null ? null : { client, state: () => telegramStore.get() },
      desktopChat: DESKTOP_CHAT,
      log,
    })
    return await use({ brief, notices })
  })
}

const howOf = (r: Pick<BriefSent, 'via' | 'reason'>): string =>
  r.via === 'ai'
    ? 'worded by the AI'
    : r.via === 'none'
      ? 'nothing new to tell, so no AI call'
      : `in plain sentences (${r.reason ?? ''})`

/** `cli coach run`: the weekly report, now. */
export function briefRun(config: Config, plugins: readonly PluginDef[] = PLUGINS): Promise<string> {
  return withReport(config, plugins, async ({ brief }) => {
    const sent = await brief.send(new Date())
    return `Sent the weekly report, ${howOf(sent)}, to ${sent.telegram ? 'Telegram and ' : ''}the desktop chat.`
  })
}

/** `cli coach preview` (#1482): the report as it would go now; nothing is sent or filed. */
export function briefPreview(
  config: Config,
  plugins: readonly PluginDef[] = PLUGINS,
): Promise<string> {
  return withReport(config, plugins, async ({ brief }) => {
    const made = await brief.preview(new Date())
    return `${made.text}\n\n(${howOf(made)}; nothing was sent)`
  })
}

/** `cli coach notices` (#1482): looks now, and lists what holds. */
export function noticesList(
  config: Config,
  plugins: readonly PluginDef[] = PLUGINS,
): Promise<string> {
  return withReport(config, plugins, async ({ notices }) => {
    await notices.run(new Date())
    const { notices: found, resting } = await notices.list()
    const lines = found.flatMap((n) => [
      `${String(n.id)}. ${n.text}`,
      `   ${n.evidence}`,
      `   ${n.strength}, since ${n.first}${n.toldAt === null ? '' : `, told ${n.toldAt.slice(0, 10)}`}${n.answer === null ? '' : ', not useful'}`,
    ])
    if (found.length === 0) lines.push('Nothing stands out.')
    for (const r of resting) lines.push(`Resting until ${r.until}: ${r.name}`)
    return lines.join('\n')
  })
}
