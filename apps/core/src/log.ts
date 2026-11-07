// Structured JSON logs. Log ids, counts and durations, never message, journal or health text,
// and never secret values (AGENTS.md hard rule 1).
import { once } from 'node:events'
import { lstat, open, readdir, rename, stat, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { pino, type Logger } from 'pino'
import { ConfigError, type LogLevel } from './config.ts'
import type { Scrubber } from './secrets/scrubber.ts'
import { addDays, dayKey, isDayKey } from './time.ts'

export type { Logger }

/** Field paths whose values are always replaced, wherever they appear in a log object. */
const REDACT_PATHS = [
  'authorization',
  'token',
  'apiKey',
  'password',
  'secret',
  '*.authorization',
  '*.token',
  '*.apiKey',
  '*.password',
  '*.secret',
  'headers.authorization',
  'req.headers.authorization',
]

export interface LoggerOptions {
  level: LogLevel
  /** Log file (JSON lines); omitted in tests. */
  file?: string
  /** Also write to stdout (dev runs and the shell's capture). */
  stdout: boolean
  /** Known secret values are masked in every line before it is written. */
  scrubber?: Scrubber
}

interface Sink {
  write: (line: string) => unknown
  flush?: (cb?: (err?: Error | null) => void) => void
  flushSync?: () => void
}

/** Wraps a destination so each serialized line is scrubbed before it reaches it. */
function scrubbing(target: Sink, scrubber: Scrubber | undefined): Sink {
  if (scrubber === undefined) return target
  return {
    write: (line) => target.write(scrubber.scrubText(line)),
    ...(target.flush && { flush: target.flush.bind(target) }),
    ...(target.flushSync && { flushSync: target.flushSync.bind(target) }),
  }
}

type FileSink = ReturnType<typeof pino.destination>
/** Each logger's file destinations, so flushLogger can wait for them. */
const fileSinks = new WeakMap<Logger, FileSink[]>()

/** errFields' results, which the `err` serializer passes on as they are. */
const errFieldResults = new WeakSet<object>()

/**
 * pino's error serializer, except for errFields' results: it would turn their message into an
 * error-like object with a type and an empty stack, which they never had.
 */
function serializeErr(value: unknown): unknown {
  if (typeof value === 'object' && value !== null && errFieldResults.has(value)) return value
  return pino.stdSerializers.err(value as Error)
}

export function createLogger(opts: LoggerOptions): Logger {
  const files: FileSink[] = []
  if (opts.file !== undefined) {
    files.push(pino.destination({ dest: opts.file, mkdir: true, sync: false }))
  }
  const sinks: Sink[] = [...files, ...(opts.stdout ? [process.stdout] : [])]
  // A multistream stream takes info and up unless told its level: SILAS_LOG_LEVEL=debug needs it.
  const streams = sinks.map((s) => ({ level: opts.level, stream: scrubbing(s, opts.scrubber) }))
  const log = pino(
    {
      level: opts.level,
      base: { pid: process.pid },
      redact: { paths: REDACT_PATHS, censor: '[redacted]' },
      serializers: { err: serializeErr },
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    pino.multistream(streams),
  )
  fileSinks.set(log, files)
  return log
}

/** Waits until everything logged so far is in the log file (the file opens asynchronously). */
export async function flushLogger(log: Logger): Promise<void> {
  for (const file of fileSinks.get(log) ?? []) {
    if ((file as unknown as { fd: number }).fd < 0) await once(file, 'ready')
    // sonic-boom's flush() does nothing when minLength is 0 (pino's default), even with a write
    // still in flight. 'drain' fires once its buffer is empty and no write is running; an empty
    // write starts one if the file is idle, so the event always comes.
    const drained = once(file, 'drain')
    file.write('')
    await drained
  }
}

/** What a log line keeps of an error (#298). */
export interface ErrFields {
  name: string
  code?: string
  /** An HTTP status, when the error carries one. */
  status?: number
  /** Core's own ConfigError only: a message core wrote. */
  message?: string
}

const MAX_MESSAGE_LENGTH = 200
/**
 * A name or code is an identifier, like TypeError, ECONNRESET or not_found: a letter first, then
 * letters, digits and underscores, 48 at most. Never a sentence, a number or a dotted value.
 */
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]{0,47}$/

const identifier = (value: unknown): string | undefined =>
  typeof value === 'string' && IDENTIFIER.test(value) ? value : undefined

/**
 * The parts of an error a log line may keep (#298). An error from outside core (a portal, an
 * outside service, a library) keeps its name, code and HTTP status only: its message, body,
 * cause and stack can carry the owner's values. An ActionError counts as outside too, since
 * portals put a service's reply in its message; its code says what happened. Only core's
 * ConfigError keeps its short message. Only short strings and a number come back.
 */
export function errFields(err: unknown): ErrFields {
  const out: ErrFields = { name: 'Error' }
  try {
    const fields = typeof err === 'object' && err !== null ? (err as Record<string, unknown>) : {}
    out.name =
      identifier(fields.name) ??
      (err instanceof Error || typeof err === 'object' ? 'Error' : typeof err)
    const code = identifier(fields.code)
    if (code !== undefined) out.code = code
    const { status } = fields
    if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) {
      out.status = status
    }
    if (err instanceof ConfigError && typeof err.message === 'string') {
      out.message = err.message.slice(0, MAX_MESSAGE_LENGTH)
    }
  } catch {
    // A getter that throws: the name alone.
  }
  errFieldResults.add(out)
  return out
}

/** Past this size the log rotates before the day ends. */
export const MAX_LOG_BYTES = 10 * 1024 * 1024
/** A rotated log: core-YYYY-MM-DD.log, or core-YYYY-MM-DD.<n>.log when that day's name is taken. */
const DATED_LOG = /^core-(\d{4}-\d{2}-\d{2})(?:\.\d{1,2})?\.log$/
/** The size rotation's files before #298: core.1.log (newest) to core.5.log. */
const NUMBERED_LOG = /^core\.\d{1,2}\.log$/
/** The most rotated files one day can have: core-YYYY-MM-DD.log and .1 to .99. */
const MAX_PER_DAY = 100
const DAY_MS = 86_400_000
/** How long a reopened log file may take to open before the rotation gives up on it. */
const REOPEN_TIMEOUT_MS = 10_000

export interface LogRotationOptions {
  log: Logger
  /** The file the logger writes: <home>\logs\core.log. Rotated files go beside it. */
  file: string
  /** The owner's time zone, asked at each run, like the scheduler's (the day's turn). */
  timeZone: () => string
  /** Rotated logs older than this many days are deleted: 1 to 365. */
  retentionDays: number
  now?: () => Date
  maxBytes?: number
}

export interface RotationResult {
  /** The rotated file's name, or null when the log stayed. */
  rotated: string | null
  deleted: number
  failed: number
}

/**
 * Rotates the log a running core writes (#298): once a day, when the first line in core.log is
 * from an earlier day than today, or sooner when it passes maxBytes. It flushes, renames the file
 * to core-<that day>.log and reopens core.log. Lines written while it renames still land in the
 * renamed file, so none are lost; a rename that fails leaves core writing to core.log, and the
 * next run tries again. Then it deletes rotated logs older than the retention. It never throws.
 */
export class LogRotation {
  readonly #log: Logger
  readonly #file: string
  readonly #timeZone: () => string
  readonly #retentionDays: number
  readonly #now: () => Date
  readonly #maxBytes: number
  /** Renamed, but the reopen failed: the logger still writes to the renamed file. */
  #detached = false
  #running: Promise<RotationResult> | null = null

  constructor(opts: LogRotationOptions) {
    if (!validRetention(opts.retentionDays)) throw new RangeError('retentionDays: 1 to 365')
    this.#log = opts.log
    this.#file = opts.file
    this.#timeZone = opts.timeZone
    this.#retentionDays = opts.retentionDays
    this.#now = opts.now ?? (() => new Date())
    this.#maxBytes = opts.maxBytes ?? MAX_LOG_BYTES
  }

  /** One rotation and sweep; a run already going is shared, not started twice. */
  run(): Promise<RotationResult> {
    this.#running ??= this.#run().finally(() => {
      this.#running = null
    })
    return this.#running
  }

  async #run(): Promise<RotationResult> {
    let rotated: string | null = null
    try {
      rotated = await this.#rotate()
    } catch (err) {
      this.#log.warn({ err: errFields(err) }, "couldn't rotate the log")
    }
    const swept = await (async () => {
      const now = this.#now()
      const today = dayKey(now, this.#timeZone())
      return pruneLogs(dirname(this.#file), { today, now, retentionDays: this.#retentionDays })
    })().catch((err: unknown) => {
      this.#log.warn({ err: errFields(err) }, "couldn't delete old logs")
      return { deleted: 0, failed: 0 }
    })
    if (rotated !== null || swept.deleted > 0 || swept.failed > 0) {
      this.#log.info({ rotated: rotated !== null, ...swept }, 'logs rotated')
    }
    return { rotated, ...swept }
  }

  /** The rotated file's name, or null when the log isn't due. Throws when a step failed. */
  async #rotate(): Promise<string | null> {
    const sinks = fileSinks.get(this.#log) ?? []
    // A file that never drains must not hold every later run up.
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      flushLogger(this.#log),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('the log did not flush'))
        }, REOPEN_TIMEOUT_MS)
      }),
    ]).finally(() => {
      clearTimeout(timer)
    })
    if (this.#detached) {
      // Last run renamed core.log but couldn't open a new one: the lines went to the renamed file.
      await reopenAll(sinks)
      this.#detached = false
      return null
    }
    const info = await stat(this.#file).catch((err: unknown) => {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw err
    })
    if (info === null) {
      // Deleted under a running core, which then writes to nothing: open a new core.log.
      await reopenAll(sinks)
      return null
    }
    if (!info.isFile() || info.size === 0) return null
    const timeZone = this.#timeZone()
    const today = dayKey(this.#now(), timeZone)
    const day = dayKey((await firstLineTime(this.#file)) ?? info.mtime, timeZone)
    if (day >= today && info.size <= this.#maxBytes) return null
    const target = await freeName(dirname(this.#file), day)
    if (target === null) throw new Error(`every rotated name for ${day} is taken`)
    // Flushed above; anything logged since still goes to the same file, renamed with it.
    await rename(this.#file, target)
    this.#detached = true
    await reopenAll(sinks)
    this.#detached = false
    return basename(target)
  }
}

const validRetention = (days: number): boolean => Number.isInteger(days) && days >= 1 && days <= 365

/** The time of the file's first line (pino's ISO `time`), or null when it has none. */
async function firstLineTime(file: string): Promise<Date | null> {
  const handle = await open(file, 'r')
  try {
    const head = Buffer.alloc(512)
    const { bytesRead } = await handle.read(head, 0, head.length, 0)
    const line = head.subarray(0, bytesRead).toString('utf8').split('\n', 1)[0] ?? ''
    const time = /"time":"([0-9T:.+\-Z]{10,40})"/.exec(line)?.[1]
    const at = time === undefined ? Number.NaN : Date.parse(time)
    return Number.isNaN(at) ? null : new Date(at)
  } finally {
    await handle.close()
  }
}

/** core-<day>.log, or the first free core-<day>.<n>.log; null when all are taken. */
async function freeName(dir: string, day: string): Promise<string | null> {
  for (let n = 0; n < MAX_PER_DAY; n++) {
    const path = join(dir, n === 0 ? `core-${day}.log` : `core-${day}.${String(n)}.log`)
    const taken = await lstat(path).then(
      () => true,
      (err: unknown) => (err as NodeJS.ErrnoException).code !== 'ENOENT',
    )
    if (!taken) return path
  }
  return null
}

/** Reopens each file destination at its path, and waits until it is open. */
async function reopenAll(sinks: readonly FileSink[]): Promise<void> {
  for (const sink of sinks) await reopen(sink)
}

async function reopen(sink: FileSink): Promise<void> {
  const before = new Set(sink.listeners('ready'))
  // once() rejects on 'error', so a failed open is caught here instead of crashing core.
  const opened = once(sink, 'ready', { signal: AbortSignal.timeout(REOPEN_TIMEOUT_MS) })
  try {
    sink.reopen()
    await opened
  } catch (err) {
    opened.catch(() => undefined)
    // sonic-boom closes the old file once the new one is ready. That never came: drop its wait,
    // or a later reopen would close the same descriptor twice. Until then it writes the old one.
    for (const listener of sink.listeners('ready')) {
      if (!before.has(listener)) sink.removeListener('ready', listener as () => void)
    }
    throw err
  }
}

/**
 * Deletes rotated logs older than `retentionDays` (#298): only regular files directly in `dir`
 * named core-YYYY-MM-DD.log (the date in the name past the retention) or core.<n>.log, and in
 * both cases last written before the retention: a file just rotated, or still being written
 * after a failed reopen, stays. Never core.log, a folder, a link or anything else. One that can't
 * be deleted is
 * counted, and the rest still go.
 */
export async function pruneLogs(
  dir: string,
  opts: { today: string; now: Date; retentionDays: number },
): Promise<{ deleted: number; failed: number }> {
  if (!validRetention(opts.retentionDays) || !isDayKey(opts.today)) {
    throw new RangeError('pruneLogs: a real day and a retention of 1 to 365 days')
  }
  const oldestKept = addDays(opts.today, -opts.retentionDays)
  const cutoff = opts.now.getTime() - opts.retentionDays * DAY_MS
  const entries = await readdir(dir, { withFileTypes: true }).catch((err: unknown) => {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  })
  let deleted = 0
  let failed = 0
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const dated = DATED_LOG.exec(entry.name)?.[1]
    const numbered = dated === undefined && NUMBERED_LOG.test(entry.name)
    if (dated === undefined && !numbered) continue
    if (dated !== undefined && !(isDayKey(dated) && dated < oldestKept)) continue
    const path = join(dir, entry.name)
    try {
      // Looked at again just before the delete: still a plain file, never a link.
      const current = await lstat(path)
      if (!current.isFile()) continue
      if (current.mtimeMs >= cutoff) continue
      await unlink(path)
      deleted++
    } catch {
      failed++
    }
  }
  return { deleted, failed }
}
