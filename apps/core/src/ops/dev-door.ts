// The Telegram door in dev (#199): the terminal chat (`pnpm dev:chat`, telegram/terminal.ts) and
// the dev-bot mode (`pnpm dev:bot`). Both run a dev core beside the installed app, so both refuse
// the real data home. The terminal chat always uses the fake Telegram client, whatever the
// environment says. The dev bot runs only with its own token (`telegram.dev-bot-token`), never
// the real bot's, on one shared dev home: its token and `/start` are set up once, and that home's
// lock keeps a second dev core off the dev bot, so two pollers never meet. The scripts that run
// them are scripts/dev-chat.ts and scripts/dev-bot.ts, which plain `node` runs too (no pnpm).
import type { PluginDef } from '@silas/sdk'
import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { DEFAULT_HOME_DIR, loadConfig, type Config } from '../config.ts'
import { startCore } from '../core.ts'
import { openDatabase } from '../db/client.ts'
import { resolvePaths } from '../paths.ts'
import { fileProvider } from '../secrets/key-provider.ts'
import { Scrubber } from '../secrets/scrubber.ts'
import { SecretStore } from '../secrets/store.ts'
import {
  TELEGRAM_KEY_SECRETS,
  TelegramError,
  TelegramNotConfigured,
  telegramClient,
} from '../telegram/client.ts'
import { FakeTelegramClient } from '../telegram/fake-client.ts'
import { GET_ME_TIMEOUT_MS } from '../telegram/live.ts'
import { TelegramStore } from '../telegram/store.ts'
import { CliError } from './database.ts'
import { legacyDefaultHome } from './legacy-home.ts'

type Env = Readonly<Record<string, string | undefined>>

/**
 * The real data home and, from before ADR-0018, its old folder: never a dev core's. Under
 * %LOCALAPPDATA%, and under the user's own AppData\Local too, so an unset or altered variable
 * can't hide them.
 */
export function realHomes(localAppData: string | null, userHome: string = homedir()): string[] {
  const local = join(userHome, 'AppData', 'Local')
  const bases = localAppData === null ? [local] : [local, localAppData]
  return bases.flatMap((base) => {
    const home = join(base, DEFAULT_HOME_DIR)
    const old = legacyDefaultHome(home, base)
    return old === null ? [home] : [home, old]
  })
}

/** A path as the file system has it, links and junctions followed, for the part that exists. */
export function canonical(path: string): string {
  let head = resolve(path)
  const tail: string[] = []
  for (;;) {
    try {
      return join(realpathSync.native(head), ...tail)
    } catch {
      const up = dirname(head)
      if (up === head) return resolve(path)
      tail.unshift(basename(head))
      head = up
    }
  }
}

/** Whether `path` is `root` or inside it, ignoring case (Windows paths). */
export function within(path: string, root: string): boolean {
  const rel = relative(canonical(root).toLowerCase(), canonical(path).toLowerCase())
  return rel === '' || (rel.split(/[\\/]/)[0] !== '..' && !isAbsolute(rel))
}

/** Refuses a home that is, or is inside, the real data home: a dev core never runs there. */
export function assertDevHome(
  home: string,
  localAppData: string | null,
  userHome: string = homedir(),
): void {
  for (const real of realHomes(localAppData, userHome)) {
    if (within(home, real)) {
      throw new CliError(
        `${home} is the real data home (or inside it), and a dev core never runs there. ` +
          'Leave SILAS_HOME unset, or point it at a dev home.',
      )
    }
  }
}

/** What both dev doors set: a dev home with a file key, dev plugins, and no inherited token. */
function devEnv(env: Env, home: string, realAi: boolean): Record<string, string | undefined> {
  return {
    ...env,
    SILAS_HOME: home,
    SILAS_KEY_PROVIDER: 'file',
    SILAS_DEV_PLUGINS: '1',
    // Real AI only when asked for, and then only on the dev key, under the home's caps.
    SILAS_AI_CLIENT: realAi ? 'anthropic' : 'fake',
    SILAS_AI_KEY: 'dev',
    SILAS_LOG_LEVEL: env.SILAS_LOG_LEVEL ?? 'warn',
    SILAS_BOOTSTRAP_TOKEN: undefined,
  }
}

export interface DevDoorOptions {
  /** AI through the dev key (`anthropic.dev-api-key`) instead of the fake client. */
  realAi?: boolean
}

/** The variables that are set, to start core or the cli with. */
const defined = (vars: Record<string, string | undefined>): Record<string, string> =>
  Object.fromEntries(Object.entries(vars).filter((e): e is [string, string] => e[1] !== undefined))

/**
 * The terminal chat's core: `SILAS_HOME` or the worktree's dev home, and the fake Telegram
 * client with the dev key whatever the environment says, so nothing reaches Telegram. Returns
 * the environment (for a `cli` command on the same home) and the config it makes.
 */
export function devChatEnv(
  env: Env,
  defaultHome: string,
  opts: DevDoorOptions = {},
): { env: Record<string, string>; config: Config } {
  const home = env.SILAS_HOME ?? defaultHome
  // Before loadConfig, which reads the home's config.json: the real home isn't even read.
  assertDevHome(home, env.LOCALAPPDATA ?? null)
  const vars: Record<string, string | undefined> = {
    ...devEnv(env, home, opts.realAi === true),
    SILAS_TELEGRAM_CLIENT: 'fake',
    SILAS_TELEGRAM_KEY: 'dev',
    SILAS_LIFELINE: 'none',
  }
  const config = loadConfig(vars)
  assertDevHome(config.home, config.localAppData)
  return { env: defined(vars), config }
}

/**
 * The dev bot's core: the real Bot API with the dev bot's token only, on `SILAS_HOME` or the
 * shared dev-bot home. Refuses any other key, rather than quietly replacing it. Returns the
 * environment to start core with, and the config it makes.
 */
export function devBotEnv(
  env: Env,
  sharedHome: string,
  opts: DevDoorOptions = {},
): { env: Record<string, string>; config: Config } {
  const key = env.SILAS_TELEGRAM_KEY ?? 'dev'
  if (key !== 'dev') {
    throw new CliError(
      `Dev-bot mode runs only the dev bot, but SILAS_TELEGRAM_KEY is "${key}": unset it, or set it to dev.`,
    )
  }
  const home = env.SILAS_HOME ?? sharedHome
  assertDevHome(home, env.LOCALAPPDATA ?? null)
  const vars: Record<string, string | undefined> = {
    ...devEnv(env, home, opts.realAi === true),
    SILAS_TELEGRAM_CLIENT: 'telegram',
    SILAS_TELEGRAM_KEY: 'dev',
  }
  const config = loadConfig(vars)
  assertDevBot(config)
  return { env: defined(vars), config }
}

/** The dev bot's rules, checked again wherever a config arrives. */
function assertDevBot(config: Config): void {
  if (config.telegramKey !== 'dev' || config.telegramClient !== 'telegram') {
    throw new CliError(
      'Dev-bot mode needs SILAS_TELEGRAM_CLIENT=telegram and SILAS_TELEGRAM_KEY=dev.',
    )
  }
  if (config.keyProvider !== 'file') {
    throw new CliError('Dev-bot mode keeps its key in its home (SILAS_KEY_PROVIDER=file).')
  }
  assertDevHome(config.home, config.localAppData)
}

/** The setup command, as the owner's terminal (no pnpm) and a developer's run it. */
const SETUP =
  '"node scripts/dev-bot.ts setup" (or "pnpm dev:bot setup"; docs/testing/telegram-door.md)'
const SETUP_FIRST = `run ${SETUP} first`

/**
 * The dev bot's name, from one getMe with its own token, so a real bot's token pasted by mistake
 * shows at once. A token Telegram refuses is an error; no answer is null (core says why later).
 */
export async function devBotName(
  config: Config,
  timeoutMs: number = GET_ME_TIMEOUT_MS,
): Promise<string | null> {
  assertDevBot(config)
  const paths = resolvePaths(config.home)
  const db = openDatabase(paths.db)
  try {
    const key = await fileProvider(paths.devMasterKey).loadOrCreateKey()
    const secrets = await SecretStore.open(db, key, new Scrubber())
    const client = telegramClient(secrets, TELEGRAM_KEY_SECRETS.dev, new Scrubber())
    try {
      const me = await client.getMe(AbortSignal.timeout(timeoutMs))
      return me.username === null ? 'a bot with no username' : `@${me.username}`
    } catch (err) {
      if (err instanceof TelegramError && (err.code === 401 || err.code === 404)) {
        throw new CliError(
          `Telegram refused the dev bot's token (${String(err.code)}). Run ${SETUP} again with the dev bot's token.`,
        )
      }
      if (err instanceof TelegramNotConfigured)
        throw new CliError(`No dev bot token: ${SETUP_FIRST}.`)
      return null
    }
  } finally {
    db.close()
  }
}

/**
 * Refuses to start the dev bot until its home is set up: a database, the dev bot's own token
 * (the real bot's is never used, nor looked at) and Telegram switched on. Says whether the chat
 * is paired yet. Reads the database without migrating it, so core can still start after an
 * update that brings a migration.
 */
export async function devBotPreflight(config: Config): Promise<{ chatSet: boolean }> {
  assertDevBot(config)
  const paths = resolvePaths(config.home)
  if (!existsSync(paths.db) || !existsSync(paths.devMasterKey)) {
    throw new CliError(`The dev bot's home ${config.home} isn't set up yet: ${SETUP_FIRST}.`)
  }
  const db = openDatabase(paths.db)
  try {
    const key = await fileProvider(paths.devMasterKey).loadOrCreateKey()
    const secrets = await SecretStore.open(db, key, new Scrubber())
    if (!(await secrets.has(TELEGRAM_KEY_SECRETS.dev))) {
      throw new CliError(
        `No dev bot token ("${TELEGRAM_KEY_SECRETS.dev}") is stored in ${config.home}: ` +
          `${SETUP_FIRST}. The real bot's token is never used here.`,
      )
    }
    const state = await new TelegramStore(db).get()
    if (state.mode !== 'on') {
      throw new CliError(`Telegram is off in ${config.home}: ${SETUP_FIRST}.`)
    }
    return { chatSet: state.chatId !== null }
  } finally {
    db.close()
  }
}

/**
 * Sets the dev bot's home up, once: a first start makes the home, its database and its key (on
 * the fake client, so nothing is polled), then the dev bot's token is stored and Telegram
 * switched on. Running it again replaces the token. The `/start` pairing comes from the phone,
 * on the first `pnpm dev:bot` run.
 */
export async function setupDevBot(
  config: Config,
  token: string,
  opts: { plugins?: readonly PluginDef[] } = {},
): Promise<void> {
  assertDevBot(config)
  const value = token.trim()
  if (value === '') throw new CliError('No token: paste the dev bot token on stdin.')
  const core = await startCore(
    { ...config, telegramClient: 'fake' },
    {
      stdout: false,
      telegramClient: new FakeTelegramClient(),
      ...(opts.plugins === undefined ? {} : { plugins: opts.plugins }),
    },
  )
  try {
    await core.secrets.set(TELEGRAM_KEY_SECRETS.dev, value)
    await new TelegramStore(core.db).update({ mode: 'on' })
  } finally {
    await core.stop('dev bot set up')
  }
}
