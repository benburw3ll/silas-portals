// matter.js inside core, configured before it loads (ADR-0034 decision 7). Its Node platform
// would read core's argv, every MATTER_* variable and a config file, trap SIGINT and SIGTERM, set
// process.exitCode, and keep its state as plain files under %APPDATA%\matter: all of it is off
// here. Import this module before anything imports "@matter/main" (the platform starts on that
// import): bridge.ts does, and server/index.ts loads bridge.ts only inside the service's start.
//
// Its log text can hold peer addresses, fabric ids and, at debug, the passcode, so none of it
// reaches core's log or stderr: the one destination drops everything below a warning, and turns
// each warning or error into the portal's own line with the facility, the level and a count, at
// most one a minute per facility. The level is the line's own (a warn or an error line): a field
// named `level` beside the logger's would put the key in the JSON line twice.
import { config } from '@matter/nodejs/config'
import { Logger, LogLevel, type LogDestination } from '@matter/general'
import type { PluginLogger } from '@silas/sdk'

config.loadProcessArgv = false
config.loadProcessEnv = false
config.loadConfigFile = false
config.trapProcessSignals = false
config.trapUnhandledErrors = false
config.setProcessExitCodeOnError = false
// No file drivers and no filesystem: the only storage is the portal's (storage.ts).
config.initializeStorage = false
config.installFilesystem = false

/** The least time between two lines for one facility. */
export const LOG_EVERY_MS = 60_000

interface Pending {
  count: number
  level: LogLevel
  last: number
}

/** Where matter.js's warnings go once counted: the bridge's ctx.log while it runs. */
let target: { log: PluginLogger; now: () => number } | null = null
const facilities = new Map<string, Pending>()

/** Counts one warning or error, and writes a line when its facility had none for a minute. */
function count(facility: string, level: LogLevel): void {
  const seen = facilities.get(facility) ?? { count: 0, level, last: Number.NEGATIVE_INFINITY }
  seen.count++
  seen.level = Math.max(seen.level, level) as LogLevel
  facilities.set(facility, seen)
  if (target === null) return
  const now = target.now()
  if (now - seen.last < LOG_EVERY_MS) return
  const fields = { facility, count: seen.count }
  if (seen.level >= LogLevel.ERROR) target.log.error(fields, 'matter.js reported errors')
  else target.log.warn(fields, 'matter.js reported warnings')
  seen.count = 0
  seen.level = LogLevel.WARN
  seen.last = now
}

/** The only log destination matter.js has: counts, never text. */
const quiet: LogDestination = {
  name: 'default',
  level: LogLevel.WARN,
  facilityLevels: {},
  add(message) {
    if (message.level >= LogLevel.WARN) count(message.facility, message.level)
  },
  format: () => '',
  write: () => undefined,
}
Logger.destinations.default = quiet

/** Sends the counted warnings to this log from now on; null stops them. */
export function logMatterTo(log: PluginLogger | null, now: () => number = Date.now): void {
  target = log === null ? null : { log, now }
}
