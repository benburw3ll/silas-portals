// The bot's profile and command menu (#203). `cli telegram profile` sets them by hand; core sets
// them by itself once per start, when what it would set differs from what it last set on this bot.
// /help lists the same portals and commands. Both come from the portals switched on in this home
// (#201), so an off portal's commands are in neither.
import { createHash } from 'node:crypto'
import { COMMAND_NAME, type PluginDef } from '@silas/sdk'
import type { Logger } from '../log.ts'
import { pollerUp, type PollerWait } from './back.ts'
import { TelegramError, type BotCommand, type TelegramClient } from './client.ts'
import type { TelegramBot } from './service.ts'
import type { MenuMarks, TelegramStore } from './store.ts'

/** Telegram's limits for a bot's profile and menu. */
const MAX_DESCRIPTION = 512
const MAX_SHORT_DESCRIPTION = 120
const MAX_COMMAND_DESCRIPTION = 256
const MAX_COMMANDS = 100

/**
 * Core's own commands for the menu (telegram/dispatch.ts answers them), around the portals' own
 * (#1439): /day first, then the portals' log commands, then the rest. /start stays out of it, and
 * so does /ask, which is the same as typing: it still works.
 */
const CORE_FIRST: readonly BotCommand[] = [
  { command: 'day', description: 'How a day went: a line from each portal' },
]
const CORE_REST: readonly BotCommand[] = [
  { command: 'think', description: 'Ask with the larger model' },
  { command: 'hold', description: 'Tell me your day: I list what I would save first' },
  { command: 'rules', description: 'The rules I follow' },
  { command: 'memory', description: 'What I keep about you, and forgetting it' },
  { command: 'proposals', description: 'What I suggest, waiting for your yes' },
  { command: 'automations', description: 'Your automations: see and switch them' },
  { command: 'finding', description: 'Save a finding about the app' },
  { command: 'reset', description: 'Clear our conversation memory and any list waiting for Save' },
  { command: 'help', description: 'What I can do' },
]

/** A running portal with its commands: the one source of the menu and of /help. */
interface PortalMenu {
  name: string
  description: string
  commands: BotCommand[]
}

/** The portals that run, in plugin order, each with its commands. */
export const portalMenus = (plugins: readonly PluginDef[]): PortalMenu[] =>
  plugins.map(({ manifest, commands }) => ({
    name: manifest.name,
    description: manifest.description,
    commands: commands
      .filter((c) => c.listed !== false)
      .map((c) => ({ command: c.command, description: c.description })),
  }))

export interface BotProfile {
  name: string
  description: string
  shortDescription: string
  commands: BotCommand[]
}

/** At most `max` characters (not UTF-16 units, so no emoji is cut in half). */
const cut = (s: string, max: number) => Array.from(s).slice(0, max).join('')

/**
 * The menu inside Telegram's limits: at most 100 commands, each a valid name with a description
 * of 1–256 characters. What doesn't fit is dropped or trimmed with one log line, never an error.
 */
function fitMenu(commands: readonly BotCommand[], log: Logger | null): BotCommand[] {
  const fitted: BotCommand[] = []
  const dropped: string[] = []
  const trimmed: string[] = []
  for (const c of commands) {
    const description = c.description.trim()
    const valid = COMMAND_NAME.test(c.command) && description !== ''
    if (!valid || fitted.length === MAX_COMMANDS || fitted.some((f) => f.command === c.command)) {
      dropped.push(c.command)
      continue
    }
    if (Array.from(description).length > MAX_COMMAND_DESCRIPTION) trimmed.push(c.command)
    fitted.push({ command: c.command, description: cut(description, MAX_COMMAND_DESCRIPTION) })
  }
  if (dropped.length > 0 || trimmed.length > 0) {
    log?.warn({ dropped, trimmed }, "the bot's menu didn't fit Telegram's limits, so it was cut")
  }
  return fitted
}

/** The bot's profile for the assistant's name: /day, every running portal's commands, the rest. */
export function botProfile(
  name: string,
  plugins: readonly PluginDef[],
  log: Logger | null = null,
): BotProfile {
  return {
    name,
    description: cut(
      `${name} is a coach for focus, routines and habits, in Silas Portals: a personal hub with a portal for each area of its owner's life. This chat is one door to it. ${name} answers its owner's chat only.`,
      MAX_DESCRIPTION,
    ),
    shortDescription: cut(
      `${name}, a coach for focus, routines and habits.`,
      MAX_SHORT_DESCRIPTION,
    ),
    commands: fitMenu(
      [...CORE_FIRST, ...portalMenus(plugins).flatMap((p) => p.commands), ...CORE_REST],
      log,
    ),
  }
}

/** A stable fingerprint: the same value always gives the same one (arrays only, no timestamps). */
const fingerprint = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)

/** The fingerprints of what a profile sets: its name and descriptions, and its menu. */
export const profileMarks = (p: BotProfile): Pick<MenuMarks, 'profile' | 'commands'> => ({
  profile: fingerprint([p.name, p.description, p.shortDescription]),
  commands: fingerprint(p.commands.map((c) => [c.command, c.description])),
})

/** Which bot the marks belong to: the fake, the live or the dev bot never share them. */
export const botKey = (bot: TelegramBot): string => `${bot.client}:${bot.key}`

/** Sets one part of the profile: the name and descriptions, or the menu. */
async function setPart(client: TelegramClient, part: 'profile' | 'commands', p: BotProfile) {
  if (part === 'commands') {
    await client.setMyCommands(p.commands)
    return
  }
  await client.setMyName(p.name)
  await client.setMyDescription(p.description)
  await client.setMyShortDescription(p.shortDescription)
}

/** What a start did about the menu; one log line says it too. */
export type MenuSync =
  'off' | 'dev' | 'unchanged' | 'set' | 'waiting' | 'failed' | 'gave-up' | 'stopped'

interface MenuSyncDeps extends PollerWait {
  client: TelegramClient
  store: TelegramStore
  bot: TelegramBot
  /**
   * The assistant's name from the home's settings, or null while they were never saved: the name
   * and descriptions are then left as they are, never set to the defaults over the owner's.
   */
  name: string | null
  /** The portals that run in this home. */
  plugins: readonly PluginDef[]
  /**
   * Dev portals are on (SILAS_DEV_PLUGINS) or core runs from source: the live bot is then left
   * alone, so a dev run never puts dev commands in its menu.
   */
  dev: boolean
  log: Logger
  now?: () => Date
}

/**
 * Sets the parts of the bot's profile that differ from what core last set on this bot, once the
 * poller is up. Never throws and never blocks the start (core calls it without waiting). A part's
 * fingerprint is stored only once Telegram took it, so a failure is tried again at the next start,
 * and a 429's retry_after is kept so no start calls before it. Nothing is ever retried in a loop.
 */
export async function syncMenu(deps: MenuSyncDeps): Promise<MenuSync> {
  const log = deps.log.child({ component: 'telegram-menu' })
  const now = deps.now ?? (() => new Date())
  const bot = botKey(deps.bot)
  try {
    if ((await deps.store.get()).mode !== 'on') return 'off'
    if (deps.dev && deps.bot.key === 'live') {
      log.info({}, "a dev run leaves the live bot's profile and menu alone")
      return 'dev'
    }
    let marks = await deps.store.menu(bot)
    if (marks.retryAt !== null && Date.parse(marks.retryAt) > now().getTime()) {
      log.info({ retryAt: marks.retryAt }, "the bot's menu waits until Telegram lets core call")
      return 'waiting'
    }
    const profile = botProfile(deps.name ?? '', deps.plugins, log)
    const want = profileMarks(profile)
    if (deps.name === null) log.debug({}, "the assistant's settings were never saved: name kept")
    // The menu first: a rate-limited name call must not hold a new command out of it.
    const todo = (['commands', 'profile'] as const).filter(
      (part) => !(part === 'profile' && deps.name === null) && want[part] !== marks[part],
    )
    if (todo.length === 0) return 'unchanged'
    if (!(await pollerUp(deps))) {
      if (deps.signal.aborted) return 'stopped'
      log.info({}, "the poller never came up, so the bot's menu waits for the next start")
      return 'gave-up'
    }
    for (const part of todo) {
      if (deps.signal.aborted) return 'stopped'
      await setPart(deps.client, part, profile)
      marks = { ...marks, [part]: want[part], retryAt: null }
      await deps.store.noteMenu(bot, marks)
    }
    log.info({ parts: todo, commands: profile.commands.length }, "set the bot's profile and menu")
    return 'set'
  } catch (err) {
    const retryAfter = err instanceof TelegramError ? err.retryAfter : null
    if (retryAfter !== null) {
      // Telegram's own wait, uncapped: setMyName can be limited for hours.
      const retryAt = new Date(now().getTime() + retryAfter * 1000).toISOString()
      await deps.store
        .menu(bot)
        .then((marks) => deps.store.noteMenu(bot, { ...marks, retryAt }))
        .catch(() => undefined)
    }
    log.warn({ err }, "couldn't set the bot's profile and menu; the next start tries again")
    return 'failed'
  }
}
