// Core configuration comes from the environment, and a few settings from <home>\config.json;
// nothing user-specific is hard-coded (ADR-0007). The shell passes its environment on when it
// spawns core, and dev and tests set it explicitly. A shell started from Explorer or at login
// has no SILAS_* variables, so a data home can keep those few settings itself.
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import { MAX_STAND_INS } from './plugins/stand-ins.ts'

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const
export type LogLevel = (typeof LOG_LEVELS)[number]

/** Origins of the app's own windows (Tauri on Windows serves them from tauri.localhost). */
export const APP_ORIGINS: readonly string[] = ['http://tauri.localhost', 'tauri://localhost']

/** The default data home's folder under %LOCALAPPDATA% (ADR-0018). */
export const DEFAULT_HOME_DIR = 'SilasPortals'

export interface Config {
  /** Absolute data home: database, logs, blobs, backups, core.json. */
  home: string
  /** %LOCALAPPDATA%, where the default home lives; null when unset. */
  localAppData: string | null
  /** Port to bind on 127.0.0.1; 0 picks a free one (the real port goes in core.json). */
  port: number
  logLevel: LogLevel
  /** Rotated logs (core-YYYY-MM-DD.log) older than this many days are deleted (#298). */
  logRetentionDays: number
  /** 'stdin': exit when stdin closes (the shell holds the other end). */
  lifeline: 'stdin' | 'none'
  /** Browser origins allowed to call the API: the app's windows plus any dev servers. */
  allowedOrigins: readonly string[]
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
  /** Dev-only variables explicitly allowed on the real home, to warn about at startup. */
  devOverrides: readonly string[]
  /** Which stored bot token to use: the real bot, or a separate dev bot (ADR-0011). */
  telegramKey: 'live' | 'dev'
  /** How long a portal switch settles before core restarts to apply it (#201). */
  switchSettleMs: number
  /** Synthetic stand-ins of the example portal for the scene's tests (#395); 0 on the real home. */
  syntheticPortals: number
  /**
   * 'fake' serves ctx.browser's pages from `browserPages` instead of the owner's linked browser
   * (ADR-0051), for dev runs and tests that must never reach a real page. 'fake-setup' does too,
   * but starts not linked, so a portal's Set-up can be walked on a dev home (ADR-0053). Both keep
   * the link's registry keys and token in memory and open no real browser.
   */
  browserClient: 'extension' | 'fake' | 'fake-setup'
  /** The fake browser's folder of pages (a pages.json and its files); null for none. */
  browserPages: string | null
  /** How long the fake-setup browser waits before each step the owner would take; 0 is at once. */
  browserStepMs: number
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
  SILAS_HOME: z.string().trim().min(1).optional(),
  LOCALAPPDATA: z.string().trim().min(1).optional(),
  SILAS_PORT: z.coerce.number().int().min(0).max(65535).default(0),
  SILAS_LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  SILAS_LOG_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(14),
  SILAS_LIFELINE: z.enum(['stdin', 'none']).default('none'),
  SILAS_DEV_ORIGINS: z
    .string()
    .default('')
    .transform((s) =>
      s
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    )
    .pipe(z.array(DevOrigin)),
  SILAS_KEY_PROVIDER: z.enum(['keyring', 'file']).default('keyring'),
  SILAS_DEV: z.enum(['0', '1']).default('0'),
  SILAS_BOOTSTRAP_TOKEN: z.string().min(32, 'must be at least 32 characters').optional(),
  SILAS_DEV_PLUGINS: z
    .enum(['0', '1', 'false', 'true'])
    .default('0')
    .transform((v) => v === '1' || v === 'true'),
  SILAS_AI_CLIENT: z.enum(['anthropic', 'fake']).default('anthropic'),
  SILAS_AI_KEY: z.enum(['live', 'dev']).default('live'),
  SILAS_TELEGRAM_CLIENT: z.enum(['telegram', 'fake']).default('telegram'),
  SILAS_TELEGRAM_KEY: z.enum(['live', 'dev']).default('live'),
  SILAS_SWITCH_SETTLE_MS: z.coerce.number().int().min(0).max(86_400_000).default(3_000),
  SILAS_SYNTHETIC_PORTALS: z.coerce.number().int().min(0).max(MAX_STAND_INS).default(0),
  SILAS_BROWSER: z.enum(['extension', 'fake', 'fake-setup']).default('extension'),
  SILAS_BROWSER_PAGES: z.string().trim().min(1).optional(),
  SILAS_BROWSER_STEP_MS: z.coerce.number().int().min(0).max(60_000).default(0),
})

/** The settings file in the data home. */
export const CONFIG_FILE = 'config.json'

/** What config.json may set, and the variable each stands for. The environment wins. */
const FILE_SETTINGS = {
  logLevel: 'SILAS_LOG_LEVEL',
  logRetentionDays: 'SILAS_LOG_RETENTION_DAYS',
} as const

const HomeSettings = z.strictObject({
  logLevel: z.string().optional(),
  // A JSON number, or a string like the variable; the variable's own check then applies to both.
  logRetentionDays: z.union([z.number(), z.string()]).optional(),
  // v0.1's checkout and hub, which core used until M8: still accepted, so an older file loads,
  // and ignored whatever they hold.
  legacyRoot: z.unknown().optional(),
  legacyHub: z.unknown().optional(),
})

/** PowerShell and Notepad may write the file with a UTF-8 byte order mark. */
const stripBom = (text: string): string => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)

/** JSON.parse that returns undefined instead of throwing, for input zod checks next. */
function parseJsonOrUndefined(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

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
    if (value !== undefined) vars[name] = String(value)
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

/**
 * An absolute path as Windows opens it: unless it starts with \\?\, each name loses its trailing
 * dots and spaces, so `SilasPortals.` opens `SilasPortals` (a database inside it included).
 */
function asOpened(path: string): string {
  const full = resolve(path)
  if (full.startsWith('\\\\?\\')) return full
  const parts = full.split(/([\\/]+)/)
  return resolve(parts.map((p, i) => (i % 2 === 1 ? p : p.replace(/[. ]+$/, ''))).join(''))
}

interface Located {
  /** The path with links, junctions and 8.3 short names followed, lowercase. */
  path: string
  /** The deepest existing folder's volume and file id, then the rest; null when unknown. */
  id: string | null
}

/**
 * Where a path points: its deepest part that exists, as the file system resolves it and as its
 * file id (which also sees through forms like \\localhost\C$\), plus the rest as written.
 * Lowercase, so Windows' case doesn't matter.
 */
function locate(path: string): Located {
  let head = asOpened(path)
  const tail: string[] = []
  for (;;) {
    try {
      const real = realpathSync.native(head)
      const { dev, ino } = statSync(real, { bigint: true })
      const rest = tail.join('\\').toLowerCase()
      return {
        path: join(real, ...tail).toLowerCase(),
        // Some file systems report no file ids (0): then only the path counts.
        id: ino === 0n ? null : `${dev}:${ino}\\${rest}`,
      }
    } catch {
      const up = dirname(head)
      if (up === head) return { path: asOpened(path).toLowerCase(), id: null }
      tail.unshift(basename(head))
      head = up
    }
  }
}

/**
 * Whether `home` is the default home, however the path names it (#433). The default home is
 * SilasPortals under LOCALAPPDATA and under the user's own AppData\Local, so an unset or
 * altered variable can't hide it. Both are compared as Windows opens them (case, trailing
 * separators, dots and spaces aside) and as the file system resolves them, so a junction, a link,
 * a short name or a \\?\ or \\localhost\C$\ form of it counts, also before the folder is made.
 */
export function isRealHome(
  home: string,
  localAppData: string | null,
  userHome: string = homedir(),
): boolean {
  const bases = [
    join(userHome, 'AppData', 'Local'),
    ...(localAppData === null ? [] : [localAppData]),
  ]
  const written = asOpened(home).toLowerCase()
  const at = locate(home)
  return bases.some((base) => {
    const def = resolve(base, DEFAULT_HOME_DIR)
    const real = locate(def)
    return (
      written === asOpened(def).toLowerCase() ||
      at.path === real.path ||
      (at.id !== null && at.id === real.id)
    )
  })
}

/** `userHome` is the user's profile folder; tests pass a temp one. */
export function loadConfig(
  env: Readonly<Record<string, string | undefined>>,
  userHome: string = homedir(),
): Config {
  const fromEnv = parseEnv(env, 'environment')
  const home =
    fromEnv.SILAS_HOME ??
    (fromEnv.LOCALAPPDATA === undefined ? undefined : join(fromEnv.LOCALAPPDATA, DEFAULT_HOME_DIR))
  if (home === undefined) {
    throw new ConfigError('Set SILAS_HOME (or LOCALAPPDATA) to choose the data home.')
  }
  const settings = readHomeSettings(home)
  const e =
    Object.keys(settings).length === 0
      ? fromEnv
      : parseEnv({ ...settings, ...env }, `settings in ${join(home, CONFIG_FILE)}`)
  if (!isAbsolute(home)) throw new ConfigError('SILAS_HOME must be an absolute path.')
  const devOnly = [
    ...(e.SILAS_KEY_PROVIDER === 'file' ? ['SILAS_KEY_PROVIDER'] : []),
    ...(e.SILAS_DEV_ORIGINS.length > 0 ? ['SILAS_DEV_ORIGINS'] : []),
    ...(e.SILAS_AI_CLIENT === 'fake' ? ['SILAS_AI_CLIENT'] : []),
    ...(e.SILAS_TELEGRAM_CLIENT === 'fake' ? ['SILAS_TELEGRAM_CLIENT'] : []),
    ...(e.SILAS_BROWSER !== 'extension' ? ['SILAS_BROWSER'] : []),
  ]
  const realHome = isRealHome(home, fromEnv.LOCALAPPDATA ?? null, userHome)
  // Stricter than the rest: no SILAS_DEV=1 lets stand-ins onto the real home (#395).
  if (realHome && e.SILAS_SYNTHETIC_PORTALS > 0) {
    throw new ConfigError(
      'SILAS_SYNTHETIC_PORTALS: dev-only, refused on the real data home; unset it, or point SILAS_HOME at a dev home',
    )
  }
  if (realHome && devOnly.length > 0 && e.SILAS_DEV !== '1') {
    throw new ConfigError(
      `${devOnly.join(', ')}: dev-only, refused on the real data home; unset it, or point SILAS_HOME at a dev home`,
    )
  }
  return {
    home,
    localAppData: fromEnv.LOCALAPPDATA ?? null,
    port: e.SILAS_PORT,
    logLevel: e.SILAS_LOG_LEVEL,
    logRetentionDays: e.SILAS_LOG_RETENTION_DAYS,
    lifeline: e.SILAS_LIFELINE,
    allowedOrigins: [...APP_ORIGINS, ...e.SILAS_DEV_ORIGINS],
    keyProvider: e.SILAS_KEY_PROVIDER,
    bootstrapToken: e.SILAS_BOOTSTRAP_TOKEN ?? null,
    devPlugins: e.SILAS_DEV_PLUGINS,
    aiClient: e.SILAS_AI_CLIENT,
    aiKey: e.SILAS_AI_KEY,
    telegramClient: e.SILAS_TELEGRAM_CLIENT,
    devOverrides: realHome ? devOnly : [],
    telegramKey: e.SILAS_TELEGRAM_KEY,
    switchSettleMs: e.SILAS_SWITCH_SETTLE_MS,
    syntheticPortals: e.SILAS_SYNTHETIC_PORTALS,
    browserClient: e.SILAS_BROWSER,
    browserPages: e.SILAS_BROWSER_PAGES ?? null,
    browserStepMs: e.SILAS_BROWSER_STEP_MS,
  }
}

/** Environment variables core reads but must not pass on to anything it spawns. */
export const SENSITIVE_ENV = ['SILAS_BOOTSTRAP_TOKEN'] as const
