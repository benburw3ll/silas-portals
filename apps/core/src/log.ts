// Structured JSON logs. Log ids, counts and durations, never message, journal or health text,
// and never secret values (AGENTS.md hard rule 1).
import { once } from 'node:events'
import { rename, rm, stat } from 'node:fs/promises'
import { pino, type Logger } from 'pino'
import type { LogLevel } from './config.ts'
import type { Scrubber } from './secrets/scrubber.ts'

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

export interface RotateOptions {
  maxBytes: number
  /** Number of old files kept: core.1.log (newest) to core.<keep>.log. */
  keep: number
}

/** Rotates `file` at startup when it has grown past maxBytes. Simple, and bundle-friendly. */
export async function rotateLog(
  file: string,
  { maxBytes, keep }: RotateOptions = { maxBytes: 10 * 1024 * 1024, keep: 5 },
): Promise<boolean> {
  const size = await stat(file).then(
    (s) => s.size,
    () => 0,
  )
  if (size <= maxBytes) return false
  const numbered = (n: number) => file.replace(/\.log$/, `.${n}.log`)
  await rm(numbered(keep), { force: true })
  for (let n = keep - 1; n >= 1; n--) {
    await rename(numbered(n), numbered(n + 1)).catch((err: unknown) => {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    })
  }
  await rename(file, numbered(1))
  return true
}
