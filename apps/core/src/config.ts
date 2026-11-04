// Core configuration comes from the environment, and a few settings from <home>\config.json;
// nothing user-specific is hard-coded (ADR-0007). The shell passes its environment on when it
// spawns core, and dev and tests set it explicitly. A shell started from Explorer or at login
// has no WIDGETBUTLER_* variables, so a data home can keep those few settings itself.
import { readFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import { LEGACY_HUB_URL } from './legacy/bridge.ts'
import { parseJsonOrUndefined, stripBom } from './legacy/text.ts'

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const
export type LogLevel = (typeof LOG_LEVELS)[number]

/** Origins of the app's own windows (Tauri on Windows serves them from tauri.localhost). */
export const APP_ORIGINS: readonly string[] = ['http://tauri.localhost', 'tauri://localhost']

export interface Config {
  /** Absolute data home: database, logs, blobs, backups, core.json. */
  home: string
  /**
   * Whether `home` is the real one, %LOCALAPPDATA%\WidgetButler, however it was given. Only the
   * real home exports to Documents and OneDrive by default; dev and test homes export into
   * their own exports folder (ADR-0012).
   */
  realHome: boolean
  /** Port to bind on 127.0.0.1; 0 picks a free one (the real port goes in core.json). */
  port: number
  logLevel: LogLevel
  /** 'stdin': exit when stdin closes (the shell holds the other end). */
  lifeline: 'stdin' | 'none'
  /** Browser origins allowed to call the API: the app's windows plus any dev servers. */
  allowedOrigins: readonly string[]
  /** The v0.1 checkout, for importers and the forward bridge; null turns them off. */
  legacyRoot: string | null
  /** The v0.1 hub the forward bridge calls. */
  legacyHubUrl: string
  /** Where the master key lives: Credential Manager, or a file in the home (dev and tests only). */
  keyProvider: 'keyring' | 'file'
  /** An admin token the shell passes at spawn; kept in memory only, never stored. */
  bootstrapToken: string | null
  /** Also load dev-only plugins (examples and fixtures). */
  devPlugins: boolean
  /** 'fake' answers AI calls locally, for dev runs that must not spend money. */
  aiClient: 'anthropic' | 'fake'
  /** Which stored Claude key to use: the real one, or the dev key with its own spend limit. */
  aiKey: 'live' | 'dev'
  /** 'fake' answers Telegram calls locally, for dev runs and tests that must never reach it. */
  telegramClient: 'telegram' | 'fake'
  /** Which stored bot token to use: the real bot, or a separate dev bot (ADR-0011). */
  telegramKey: 'live' | 'dev'
}

export class ConfigError extends Error {
  override name = 'ConfigError'
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1'])

const DevOrigin = z.string().refine(
  (s) => {
    try {
      const u = new URL(s)
      return u.origin === s && u.protocol === 'http:' && LOOPBACK_HOSTS.has(u.hostname)
    } catch {
      return false
    }
  },
  { message: 'must be an http origin on localhost or 127.0.0.1, like http://localhost:5173' },
)

const Env = z.object({
  WIDGETBUTLER_HOME: z.string().trim().min(1).optional(),
  LOCALAPPDATA: z.string().trim().min(1).optional(),
  WIDGETBUTLER_PORT: z.coerce.number().int().min(0).max(65535).default(0),
  WIDGETBUTLER_LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  WIDGETBUTLER_LIFELINE: z.enum(['stdin', 'none']).default('none'),
  WIDGETBUTLER_DEV_ORIGINS: z
    .string()
    .default('')
    .transform((s) =>
      s
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    )
    .pipe(z.array(DevOrigin)),
  WIDGETBUTLER_LEGACY_ROOT: z.string().trim().min(1).optional(),
  WIDGETBUTLER_LEGACY_HUB: DevOrigin.default(LEGACY_HUB_URL),
  WIDGETBUTLER_KEY_PROVIDER: z.enum(['keyring', 'file']).default('keyring'),
  WIDGETBUTLER_BOOTSTRAP_TOKEN: z.string().min(32, 'must be at least 32 characters').optional(),
  WIDGETBUTLER_DEV_PLUGINS: z
    .enum(['0', '1', 'false', 'true'])
    .default('0')
    .transform((v) => v === '1' || v === 'true'),
  WIDGETBUTLER_AI_CLIENT: z.enum(['anthropic', 'fake']).default('anthropic'),
  WIDGETBUTLER_AI_KEY: z.enum(['live', 'dev']).default('live'),
  WIDGETBUTLER_TELEGRAM_CLIENT: z.enum(['telegram', 'fake']).default('telegram'),
  WIDGETBUTLER_TELEGRAM_KEY: z.enum(['live', 'dev']).default('live'),
})

/** The settings file in the data home. */
export const CONFIG_FILE = 'config.json'

/** What config.json may set, and the variable each stands for. The environment wins. */
const FILE_SETTINGS = {
  legacyRoot: 'WIDGETBUTLER_LEGACY_ROOT',
  legacyHub: 'WIDGETBUTLER_LEGACY_HUB',
  logLevel: 'WIDGETBUTLER_LOG_LEVEL',
} as const

const HomeSettings = z.strictObject({
  legacyRoot: z.string().optional(),
  legacyHub: z.string().optional(),
  logLevel: z.string().optional(),
})

/** <home>\config.json as environment variables; none when there's no file. */
function readHomeSettings(home: string): Record<string, string> {
  const file = join(home, CONFIG_FILE)
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw new ConfigError(`Can't read ${file}: ${(err as Error).message}`)
  }
  const parsed = HomeSettings.safeParse(parseJsonOrUndefined(stripBom(raw)))
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.') || '(file)'}: ${i.message}`)
    throw new ConfigError(`${file} is invalid:\n  ${problems.join('\n  ')}`)
  }
  const vars: Record<string, string> = {}
  for (const [key, name] of Object.entries(FILE_SETTINGS)) {
    const value = parsed.data[key as keyof typeof FILE_SETTINGS]
    if (value !== undefined) vars[name] = value
  }
  return vars
}

function parseEnv(env: Readonly<Record<string, string | undefined>>, source: string) {
  const parsed = Env.safeParse(env)
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
    throw new ConfigError(`Invalid ${source}:\n  ${problems.join('\n  ')}`)
  }
  return parsed.data
}

export function loadConfig(env: Readonly<Record<string, string | undefined>>): Config {
  const fromEnv = parseEnv(env, 'environment')
  const home =
    fromEnv.WIDGETBUTLER_HOME ??
    (fromEnv.LOCALAPPDATA === undefined ? undefined : join(fromEnv.LOCALAPPDATA, 'WidgetButler'))
  if (home === undefined) {
    throw new ConfigError('Set WIDGETBUTLER_HOME (or LOCALAPPDATA) to choose the data home.')
  }
  const settings = readHomeSettings(home)
  const e =
    Object.keys(settings).length === 0
      ? fromEnv
      : parseEnv({ ...settings, ...env }, `settings in ${join(home, CONFIG_FILE)}`)
  for (const [name, path] of [
    ['WIDGETBUTLER_HOME', home],
    ['WIDGETBUTLER_LEGACY_ROOT', e.WIDGETBUTLER_LEGACY_ROOT],
  ] as const) {
    if (path !== undefined && !isAbsolute(path)) {
      throw new ConfigError(`${name} must be an absolute path.`)
    }
  }
  const standard =
    fromEnv.LOCALAPPDATA === undefined ? null : join(fromEnv.LOCALAPPDATA, 'WidgetButler')
  const same = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase()
  return {
    home,
    realHome: standard !== null && same(home, standard),
    port: e.WIDGETBUTLER_PORT,
    logLevel: e.WIDGETBUTLER_LOG_LEVEL,
    lifeline: e.WIDGETBUTLER_LIFELINE,
    allowedOrigins: [...APP_ORIGINS, ...e.WIDGETBUTLER_DEV_ORIGINS],
    legacyRoot: e.WIDGETBUTLER_LEGACY_ROOT ?? null,
    legacyHubUrl: e.WIDGETBUTLER_LEGACY_HUB,
    keyProvider: e.WIDGETBUTLER_KEY_PROVIDER,
    bootstrapToken: e.WIDGETBUTLER_BOOTSTRAP_TOKEN ?? null,
    devPlugins: e.WIDGETBUTLER_DEV_PLUGINS,
    aiClient: e.WIDGETBUTLER_AI_CLIENT,
    aiKey: e.WIDGETBUTLER_AI_KEY,
    telegramClient: e.WIDGETBUTLER_TELEGRAM_CLIENT,
    telegramKey: e.WIDGETBUTLER_TELEGRAM_KEY,
  }
}

/** Environment variables core reads but must not pass on to anything it spawns. */
export const SENSITIVE_ENV = ['WIDGETBUTLER_BOOTSTRAP_TOKEN'] as const
