// The Find My helper as a process (O45, ADR-0084 decision 4, #1373): the FindMyHelper core uses,
// over the Python helper that ships with the app (plugins/presence/helper/main.py). One JSON line
// goes each way per request, one request at a time.
//
// - It starts on the first request: `spawn` with an argument array, no shell, no window, and a
//   small environment of its own, never core's.
// - Each helper gets a temp folder of its own, made before it starts and removed once it has
//   ended, however it ended: pyicloud's cookies live there, never in the user's temp folder.
// - Every request has its own timeout. One that runs past it, or is aborted, kills the helper.
// - The helper's stderr is drained and dropped: nothing it writes there reaches a log, an error or
//   an answer. A failure is its kind and nothing else (helper.ts).
// - It stops after 10 idle minutes, and on `stop()`; the next request starts it again.
import { spawn, type SpawnOptions } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import {
  CodeAnswer,
  DevicesAnswer,
  HelperError,
  SessionAnswer,
  SignInAnswer,
  VersionAnswer,
  type FindMyHelper,
  type HelperErrorKind,
} from './helper.ts'

/** The child process as this file uses it: Node's ChildProcess, or a test's fake. */
export interface HelperChild {
  readonly stdin: Writable | null
  readonly stdout: Readable | null
  readonly stderr: Readable | null
  kill(): boolean
  on(event: 'exit', listener: () => void): unknown
  on(event: 'error', listener: (err: Error) => void): unknown
}

/** Starts the helper. Core uses Node's spawn; tests pass a fake. */
export type SpawnHelper = (
  file: string,
  args: readonly string[],
  options: SpawnOptions,
) => HelperChild

/** Where the helper's Python and its script are. */
export interface HelperPaths {
  python: string
  script: string
}

export type HelperOp = 'version' | 'signIn' | 'submitCode' | 'devices' | 'playSound' | 'touch'

/** Python's switches: isolated (no user site, no PYTHON* variables), no bytecode, UTF-8 pipes. */
export const PYTHON_FLAGS: readonly string[] = ['-I', '-B', '-X', 'utf8']

/**
 * How long each request may take. `presence.appleSignIn` asks `version` and then `signIn` inside
 * one action of 150 s, so the two fit in it with room to spare.
 */
export const HELPER_TIMEOUTS: Readonly<Record<HelperOp, number>> = {
  version: 30_000,
  signIn: 90_000,
  submitCode: 90_000,
  // The list asks Apple to locate the devices once.
  devices: 90_000,
  playSound: 60_000,
  touch: 60_000,
}
export const IDLE_MS = 10 * 60_000
/** How long `stop()` waits for the helper to end and its temp folder to go. */
const STOP_WAIT_MS = 5_000
/** The longest answer line read before the helper counts as broken. */
const MAX_LINE = 4 * 1024 * 1024

/** The only variables the helper gets from core's: Windows' own folders and the offline switch. */
const PASSED_ENV = ['SystemRoot', 'SystemDrive', 'windir', 'SILAS_FINDMY_OFFLINE']

/** The helper's environment: those few of core's, its own temp folder, and keyring off. */
export function helperEnv(
  temp: string,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const out: Record<string, string> = {
    PYTHON_KEYRING_BACKEND: 'keyring.backends.null.Keyring',
    TEMP: temp,
    TMP: temp,
  }
  for (const name of PASSED_ENV) {
    const value = env[name]
    if (value !== undefined && value !== '') out[name] = value
  }
  return out
}

/** Makes a helper's own temp folder, and removes it once that helper has ended. */
export interface HelperTemp {
  make(): Promise<string>
  remove(folder: string): Promise<void>
}

/** The prefix main.py's sweep knows: a folder core couldn't remove goes when a helper next starts. */
export const TEMP_PREFIX = 'silas-findmy-'

/** A fresh folder under the system's temp folder. */
export const systemTemp: HelperTemp = {
  make: () => mkdtemp(join(tmpdir(), TEMP_PREFIX)),
  // Windows holds a file for a moment after the process that had it open has ended.
  remove: (folder) => rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }),
}

/**
 * The helper's Python and script: the pair staged in `findmy\` beside the Node that runs core
 * (the installed app runs core on the stage's own node.exe) whenever both are there. Only when
 * they aren't, SILAS_FINDMY_PYTHON may name a python.exe for a dev run (a staged
 * `findmy\python\python.exe` has the packages), with the repo's script: so no variable can
 * choose the Python the installed app hands an Apple password to. Null when neither is there,
 * and always off Windows.
 */
export function findHelper(
  env: NodeJS.ProcessEnv = process.env,
  execPath: string = process.execPath,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): HelperPaths | null {
  if (platform !== 'win32') return null
  const staged = {
    python: join(dirname(execPath), 'findmy', 'python', 'python.exe'),
    script: join(dirname(execPath), 'findmy', 'helper', 'main.py'),
  }
  if (exists(staged.python) && exists(staged.script)) return staged
  const dev = env.SILAS_FINDMY_PYTHON
  if (dev === undefined || dev === '') return null
  const paths = {
    python: dev,
    script: fileURLToPath(new URL('../../helper/main.py', import.meta.url)),
  }
  return exists(paths.python) && exists(paths.script) ? paths : null
}

export interface ProcessHelperOptions {
  /** Where the helper is; by default `findHelper()`. */
  locate?: () => HelperPaths | null
  spawn?: SpawnHelper
  /** The environment the helper's own is picked from; by default core's. */
  env?: NodeJS.ProcessEnv
  /** Each helper's own temp folder; by default a fresh one under the system's temp folder. */
  temp?: HelperTemp
  timeouts?: Partial<Record<HelperOp, number>>
  idleMs?: number
  /** Where a failure is told: one line with the request and its kind, nothing else. */
  log?: (line: string) => void
}

/** The kinds the helper itself may answer; the others are core's to say. */
const FROM_HELPER = new Set<HelperErrorKind>([
  'apple-refused',
  'apple-failed',
  'unsupported',
  'bad-answer',
  'gone',
])

const Envelope = z.union([
  z.object({ id: z.int(), ok: z.literal(true), answer: z.unknown() }),
  z.object({ id: z.int().nullable(), ok: z.literal(false), error: z.string() }),
])

interface Waiting {
  id: number
  line: (envelope: z.output<typeof Envelope>) => void
  fail: (kind: HelperErrorKind, kill: boolean) => void
}

const nodeSpawn: SpawnHelper = (file, args, options) => spawn(file, [...args], options)

class ProcessHelper implements FindMyHelper {
  readonly #locate: () => HelperPaths | null
  readonly #spawn: SpawnHelper
  readonly #env: NodeJS.ProcessEnv
  readonly #temp: HelperTemp
  readonly #timeouts: Record<HelperOp, number>
  readonly #idleMs: number
  readonly #log: (line: string) => void
  #child: HelperChild | null = null
  /** Settles once the last helper started has ended and its temp folder is gone. */
  #gone: Promise<void> = Promise.resolve()
  #buffer = ''
  #waiting: Waiting | null = null
  #nextId = 1
  #queue: Promise<unknown> = Promise.resolve()
  #idle: ReturnType<typeof setTimeout> | null = null
  /**
   * Moves on with each `stop()`: a request queued before it fails `exit` instead of starting the
   * helper again, so a pause stops collection at once (ADR-0036 decision 4).
   */
  #stops = 0

  constructor(options: ProcessHelperOptions) {
    this.#locate = options.locate ?? (() => findHelper())
    this.#spawn = options.spawn ?? nodeSpawn
    this.#env = options.env ?? process.env
    this.#temp = options.temp ?? systemTemp
    this.#timeouts = { ...HELPER_TIMEOUTS, ...options.timeouts }
    this.#idleMs = options.idleMs ?? IDLE_MS
    this.#log = options.log ?? (() => undefined)
  }

  version(signal?: AbortSignal): Promise<VersionAnswer> {
    return this.#request('version', {}, VersionAnswer, signal)
  }

  signIn(
    input: Parameters<FindMyHelper['signIn']>[0],
    signal?: AbortSignal,
  ): Promise<SignInAnswer> {
    const { account, appleId, password } = input
    return this.#request('signIn', { account, appleId, password }, SignInAnswer, signal)
  }

  submitCode(
    input: Parameters<FindMyHelper['submitCode']>[0],
    signal?: AbortSignal,
  ): Promise<CodeAnswer> {
    const { account, pending, code } = input
    return this.#request('submitCode', { account, pending, code }, CodeAnswer, signal)
  }

  devices(
    input: Parameters<FindMyHelper['devices']>[0],
    signal?: AbortSignal,
  ): Promise<DevicesAnswer> {
    const { session } = input
    return this.#request('devices', { session }, DevicesAnswer, signal)
  }

  playSound(
    input: Parameters<FindMyHelper['playSound']>[0],
    signal?: AbortSignal,
  ): Promise<SessionAnswer> {
    const { session, deviceId } = input
    return this.#request('playSound', { session, deviceId }, SessionAnswer, signal)
  }

  touch(input: Parameters<FindMyHelper['touch']>[0], signal?: AbortSignal): Promise<SessionAnswer> {
    const { session } = input
    return this.#request('touch', { session }, SessionAnswer, signal)
  }

  /** Kills the helper, then waits a little for it to end and its temp folder to go. */
  async stop(): Promise<void> {
    this.#stops++
    this.#clearIdle()
    this.#waiting?.fail('exit', false)
    this.#kill()
    let timer: ReturnType<typeof setTimeout> | undefined
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, STOP_WAIT_MS)
    })
    await Promise.race([this.#gone, waited])
    clearTimeout(timer)
  }

  /** Queues the request behind the one before it: the helper answers one at a time. */
  #request<S extends z.ZodType>(
    op: HelperOp,
    payload: Record<string, unknown>,
    schema: S,
    signal: AbortSignal | undefined,
    timeoutMs = this.#timeouts[op],
  ): Promise<z.output<S>> {
    const stops = this.#stops
    const run = async (): Promise<z.output<S>> => {
      this.#clearIdle()
      try {
        // Asked before a stop that came while it waited its turn: it never starts the helper.
        if (stops !== this.#stops) throw new HelperError('exit')
        return await this.#exchange(op, payload, schema, signal, timeoutMs, stops)
      } catch (err) {
        const kind = err instanceof HelperError ? err.kind : 'bad-answer'
        this.#log(`The Find My helper's ${op} failed: ${kind}.`)
        throw err instanceof HelperError ? err : new HelperError(kind)
      } finally {
        if (this.#child !== null) {
          this.#idle = setTimeout(() => {
            this.#kill()
          }, this.#idleMs)
        }
      }
    }
    const result = this.#queue.then(run, run)
    this.#queue = result.catch(() => undefined)
    return result
  }

  async #exchange<S extends z.ZodType>(
    op: HelperOp,
    payload: Record<string, unknown>,
    schema: S,
    signal: AbortSignal | undefined,
    timeoutMs: number,
    stops: number,
  ): Promise<z.output<S>> {
    if (signal?.aborted === true) throw new HelperError('timeout')
    const paths = this.#locate()
    if (paths === null) throw new HelperError('missing')
    let child: HelperChild
    try {
      child = await this.#start(paths)
    } catch {
      throw new HelperError('missing')
    }
    // Stopped while the helper was starting: it ends before it is sent anything.
    if (stops !== this.#stops) {
      this.#kill()
      throw new HelperError('exit')
    }
    return new Promise((resolve, reject) => {
      const id = this.#nextId++
      let done = false
      const settle = (): void => {
        done = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        this.#waiting = null
      }
      const fail = (kind: HelperErrorKind, kill: boolean): void => {
        if (done) return
        settle()
        if (kill) this.#kill()
        reject(new HelperError(kind))
      }
      const onAbort = (): void => {
        fail('timeout', true)
      }
      const timer = setTimeout(onAbort, timeoutMs)
      signal?.addEventListener('abort', onAbort, { once: true })
      this.#waiting = {
        id,
        fail,
        line: (envelope) => {
          if (envelope.ok) {
            const parsed = schema.safeParse(envelope.answer)
            if (!parsed.success) {
              fail('bad-answer', false)
              return
            }
            settle()
            resolve(parsed.data)
            return
          }
          const kind = envelope.error as HelperErrorKind
          fail(FROM_HELPER.has(kind) ? kind : 'bad-answer', false)
        },
      }
      // Aborted while the helper was starting.
      if (signal?.aborted === true) {
        onAbort()
        return
      }
      child.stdin?.write(`${JSON.stringify({ id, op, ...payload })}\n`)
    })
  }

  async #start(paths: HelperPaths): Promise<HelperChild> {
    if (this.#child !== null) return this.#child
    const temp = await this.#temp.make()
    let child: HelperChild
    try {
      child = this.#spawn(paths.python, [...PYTHON_FLAGS, paths.script], {
        cwd: dirname(paths.script),
        env: helperEnv(temp, this.#env),
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (err) {
      await this.#temp.remove(temp).catch(() => undefined)
      throw err
    }
    this.#child = child
    this.#buffer = ''
    // The temp folder goes once the process is really gone: when it exits, however that came
    // about, or when it never started. main.py's sweep takes one this couldn't remove.
    const ended = new Promise<void>((resolve) => {
      child.on('exit', () => {
        resolve()
      })
      child.on('error', () => {
        resolve()
      })
    })
    this.#gone = ended.then(() => this.#temp.remove(temp)).catch(() => undefined)
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      if (this.#child === child) this.#read(chunk)
    })
    // Drained and dropped: never read, logged or passed on.
    child.stderr?.resume()
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      stream?.on('error', () => undefined)
    }
    const lost = (): void => {
      if (this.#child !== child) return
      this.#child = null
      this.#clearIdle()
      this.#waiting?.fail('exit', false)
    }
    child.on('exit', lost)
    child.on('error', lost)
    return child
  }

  #read(chunk: string): void {
    this.#buffer += chunk
    let nl = this.#buffer.indexOf('\n')
    while (nl !== -1) {
      const line = this.#buffer.slice(0, nl).trim()
      this.#buffer = this.#buffer.slice(nl + 1)
      if (line !== '') this.#line(line)
      nl = this.#buffer.indexOf('\n')
    }
    if (this.#buffer.length > MAX_LINE) {
      this.#buffer = ''
      this.#waiting?.fail('bad-answer', true)
    }
  }

  #line(line: string): void {
    const waiting = this.#waiting
    if (waiting === null) return
    let raw: unknown
    try {
      raw = JSON.parse(line)
    } catch {
      waiting.fail('bad-answer', true)
      return
    }
    const envelope = Envelope.safeParse(raw)
    if (!envelope.success) {
      waiting.fail('bad-answer', true)
      return
    }
    // An answer to an earlier request can't come: a request that ends without one kills the helper.
    if (envelope.data.id !== null && envelope.data.id !== waiting.id) return
    waiting.line(envelope.data)
  }

  #kill(): void {
    const child = this.#child
    this.#child = null
    this.#buffer = ''
    if (child === null) return
    child.stdin?.end()
    child.kill()
  }

  #clearIdle(): void {
    if (this.#idle !== null) clearTimeout(this.#idle)
    this.#idle = null
  }
}

/** The helper core uses: the one that ships with the app, started on the first request. */
export function processHelper(options: ProcessHelperOptions = {}): FindMyHelper {
  return new ProcessHelper(options)
}
