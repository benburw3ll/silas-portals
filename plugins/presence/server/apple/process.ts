// The Find My helper as a process (O45, ADR-0084 decision 4, #1373): the FindMyHelper core uses,
// over the Python helper that ships with the app (plugins/presence/helper/main.py). One JSON line
// goes each way per request, one request at a time.
//
// - It starts on the first request: `spawn` with an argument array, no shell, no window, and a
//   small environment of its own, never core's.
// - Every request has its own timeout. One that runs past it, or is aborted, kills the helper.
// - The helper's stderr is drained and dropped: nothing it writes there reaches a log, an error or
//   an answer. A failure is its kind and nothing else (helper.ts).
// - It stops after 10 idle minutes, and on `stop()`; the next request starts it again.
import { spawn, type SpawnOptions } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import {
  CodeAnswer,
  DevicesAnswer,
  HelperError,
  ItemReportsAnswer,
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

export type HelperOp = 'version' | 'signIn' | 'submitCode' | 'devices' | 'itemReports'

/** Python's switches: isolated (no user site, no PYTHON* variables), no bytecode, UTF-8 pipes. */
export const PYTHON_FLAGS: readonly string[] = ['-I', '-B', '-X', 'utf8']

/** How long each request may take. Apple's sign-in and Find Devices are slow on a bad day. */
export const HELPER_TIMEOUTS: Readonly<Record<HelperOp, number>> = {
  version: 60_000,
  signIn: 120_000,
  submitCode: 120_000,
  devices: 90_000,
  itemReports: 60_000,
}
/** itemReports asks for one item at a time: each one adds this much to its timeout. */
export const PER_ITEM_MS = 20_000
export const IDLE_MS = 10 * 60_000
/** The longest answer line read before the helper counts as broken. */
const MAX_LINE = 4 * 1024 * 1024

/** The only variables the helper gets: Windows' own folders, the temp folder, keyring off. */
const PASSED_ENV = ['SystemRoot', 'SystemDrive', 'windir', 'TEMP', 'TMP', 'SILAS_FINDMY_OFFLINE']

export function helperEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {
    PYTHON_KEYRING_BACKEND: 'keyring.backends.null.Keyring',
  }
  for (const name of PASSED_ENV) {
    const value = env[name]
    if (value !== undefined && value !== '') out[name] = value
  }
  return out
}

/**
 * The helper's Python and script. In dev, SILAS_FINDMY_PYTHON names a python.exe (a staged
 * `findmy\python\python.exe` has the packages) and the script is the repo's. Otherwise both are in
 * `findmy\` beside the Node that runs core: the installed app runs core on the stage's own
 * node.exe. Null when they aren't there, and always off Windows.
 */
export function findHelper(
  env: NodeJS.ProcessEnv = process.env,
  execPath: string = process.execPath,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): HelperPaths | null {
  if (platform !== 'win32') return null
  const dev = env.SILAS_FINDMY_PYTHON
  const paths =
    dev !== undefined && dev !== ''
      ? { python: dev, script: fileURLToPath(new URL('../../helper/main.py', import.meta.url)) }
      : {
          python: join(dirname(execPath), 'findmy', 'python', 'python.exe'),
          script: join(dirname(execPath), 'findmy', 'helper', 'main.py'),
        }
  return exists(paths.python) && exists(paths.script) ? paths : null
}

export interface ProcessHelperOptions {
  /** Where the helper is; by default `findHelper()`. */
  locate?: () => HelperPaths | null
  spawn?: SpawnHelper
  /** The environment the helper's own is picked from; by default core's. */
  env?: NodeJS.ProcessEnv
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
  readonly #timeouts: Record<HelperOp, number>
  readonly #idleMs: number
  readonly #log: (line: string) => void
  #child: HelperChild | null = null
  #buffer = ''
  #waiting: Waiting | null = null
  #nextId = 1
  #queue: Promise<unknown> = Promise.resolve()
  #idle: ReturnType<typeof setTimeout> | null = null

  constructor(options: ProcessHelperOptions) {
    this.#locate = options.locate ?? (() => findHelper())
    this.#spawn = options.spawn ?? nodeSpawn
    this.#env = options.env ?? process.env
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

  devices(input: { session: string }, signal?: AbortSignal): Promise<DevicesAnswer> {
    return this.#request('devices', { session: input.session }, DevicesAnswer, signal)
  }

  itemReports(
    input: Parameters<FindMyHelper['itemReports']>[0],
    signal?: AbortSignal,
  ): Promise<ItemReportsAnswer> {
    const items = input.items.map(({ id, key }) => ({ id, key }))
    const timeout = this.#timeouts.itemReports + PER_ITEM_MS * items.length
    return this.#request(
      'itemReports',
      { session: input.session, items },
      ItemReportsAnswer,
      signal,
      timeout,
    )
  }

  stop(): Promise<void> {
    this.#clearIdle()
    this.#waiting?.fail('exit', false)
    this.#kill()
    return Promise.resolve()
  }

  /** Queues the request behind the one before it: the helper answers one at a time. */
  #request<S extends z.ZodType>(
    op: HelperOp,
    payload: Record<string, unknown>,
    schema: S,
    signal: AbortSignal | undefined,
    timeoutMs = this.#timeouts[op],
  ): Promise<z.output<S>> {
    const run = async (): Promise<z.output<S>> => {
      this.#clearIdle()
      try {
        return await this.#exchange(op, payload, schema, signal, timeoutMs)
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

  #exchange<S extends z.ZodType>(
    op: HelperOp,
    payload: Record<string, unknown>,
    schema: S,
    signal: AbortSignal | undefined,
    timeoutMs: number,
  ): Promise<z.output<S>> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted === true) {
        reject(new HelperError('timeout'))
        return
      }
      const paths = this.#locate()
      if (paths === null) {
        reject(new HelperError('missing'))
        return
      }
      let child: HelperChild
      try {
        child = this.#start(paths)
      } catch {
        reject(new HelperError('missing'))
        return
      }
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
      child.stdin?.write(`${JSON.stringify({ id, op, ...payload })}\n`)
    })
  }

  #start(paths: HelperPaths): HelperChild {
    if (this.#child !== null) return this.#child
    const child = this.#spawn(paths.python, [...PYTHON_FLAGS, paths.script], {
      cwd: dirname(paths.script),
      env: helperEnv(this.#env),
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.#child = child
    this.#buffer = ''
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      if (this.#child === child) this.#read(chunk)
    })
    // Drained and dropped: never read, logged or passed on.
    child.stderr?.resume()
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      stream?.on('error', () => undefined)
    }
    const ended = (): void => {
      if (this.#child !== child) return
      this.#child = null
      this.#clearIdle()
      this.#waiting?.fail('exit', false)
    }
    child.on('exit', ended)
    child.on('error', ended)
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
