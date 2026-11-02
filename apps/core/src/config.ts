// Core configuration comes only from the environment; nothing user-specific is hard-coded
// (ADR-0007). The shell sets these when it spawns core; dev and tests set them explicitly.
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { LEGACY_HUB_URL } from './legacy/bridge.ts'

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const
export type LogLevel = (typeof LOG_LEVELS)[number]

/** Origins of the app's own windows (Tauri on Windows serves them from tauri.localhost). */
export const APP_ORIGINS: readonly string[] = ['http://tauri.localhost', 'tauri://localhost']

export interface Config {
  /** Absolute data home: database, logs, blobs, backups, core.json. */
  home: string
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
})

export function loadConfig(env: Readonly<Record<string, string | undefined>>): Config {
  const parsed = Env.safeParse(env)
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
    throw new ConfigError(`Invalid environment:\n  ${problems.join('\n  ')}`)
  }
  const e = parsed.data
  const home =
    e.WIDGETBUTLER_HOME ??
    (e.LOCALAPPDATA === undefined ? undefined : join(e.LOCALAPPDATA, 'WidgetButler'))
  if (home === undefined) {
    throw new ConfigError('Set WIDGETBUTLER_HOME (or LOCALAPPDATA) to choose the data home.')
  }
  for (const [name, path] of [
    ['WIDGETBUTLER_HOME', home],
    ['WIDGETBUTLER_LEGACY_ROOT', e.WIDGETBUTLER_LEGACY_ROOT],
  ] as const) {
    if (path !== undefined && !isAbsolute(path)) {
      throw new ConfigError(`${name} must be an absolute path.`)
    }
  }
  return {
    home,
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
  }
}

/** Environment variables core reads but must not pass on to anything it spawns. */
export const SENSITIVE_ENV = ['WIDGETBUTLER_BOOTSTRAP_TOKEN'] as const
