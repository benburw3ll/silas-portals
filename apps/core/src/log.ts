// Structured JSON logs. Log ids, counts and durations, never message, journal or health text,
// and never secret values (AGENTS.md hard rule 1).
import { rename, rm, stat } from 'node:fs/promises'
import { pino, type Logger } from 'pino'
import type { LogLevel } from './config.ts'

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
}

export function createLogger(opts: LoggerOptions): Logger {
  const streams: pino.StreamEntry[] = []
  if (opts.file !== undefined) {
    streams.push({ stream: pino.destination({ dest: opts.file, mkdir: true, sync: false }) })
  }
  if (opts.stdout) streams.push({ stream: process.stdout })
  return pino(
    {
      level: opts.level,
      base: { pid: process.pid },
      redact: { paths: REDACT_PATHS, censor: '[redacted]' },
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    pino.multistream(streams),
  )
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
