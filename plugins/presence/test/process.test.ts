// The Find My helper as a process (#1373), against a fake child: no test starts Python or
// reaches Apple. Synthetic data only: Device A, at latitude 0 and longitude 0.
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HelperError } from '../server/apple/helper.ts'
import {
  findHelper,
  IDLE_MS,
  processHelper,
  PYTHON_FLAGS,
  type HelperPaths,
  type ProcessHelperOptions,
} from '../server/apple/process.ts'
import { failed, fakeSpawn, ok, type Respond } from './fake-child.ts'

const paths: HelperPaths = {
  python: join('C:\\', 'stage', 'findmy', 'python', 'python.exe'),
  script: join('C:\\', 'stage', 'findmy', 'helper', 'main.py'),
}
const VERSION = {
  helper: '1.0.0',
  python: '3.13.0',
  pyicloud: '0.0.0',
  findmy: '0.0.0',
  canSignIn: { phone: true, items: false },
}
const DEVICES = {
  session: 'session-2',
  devices: [
    {
      id: 'device-a',
      name: 'Device A',
      location: { lat: 0, lon: 0, accuracyM: 10, at: '2026-01-01T00:00:00.000Z' },
    },
  ],
}

/** Answers version and devices; stays silent on anything else. */
const answers: Respond = (req) =>
  req.op === 'version'
    ? ok(req.id, VERSION)
    : req.op === 'devices'
      ? ok(req.id, DEVICES)
      : undefined

function setup(respond: Respond = answers, options: ProcessHelperOptions = {}) {
  const fake = fakeSpawn(respond)
  const log: string[] = []
  const helper = processHelper({
    locate: () => paths,
    spawn: fake.spawn,
    env: { SystemRoot: 'C:\\Windows', TEMP: 'C:\\Temp', PATH: 'C:\\Tools', SILAS_HOME: 'C:\\home' },
    timeouts: { version: 1_000, devices: 1_000 },
    log: (line) => log.push(line),
    ...options,
  })
  return { helper, log, started: fake.started }
}

/** The kind a request failed with, or "answered". */
const kindOf = (request: Promise<unknown>): Promise<string> =>
  request.then(
    () => 'answered',
    (err: unknown) => (err instanceof HelperError ? err.kind : 'not a HelperError'),
  )

/** Lets the streams pass their lines along. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('processHelper', () => {
  it('starts the helper once, with an argument array, no shell and its own small environment', async () => {
    const { helper, started } = setup()
    expect(await helper.version()).toEqual(VERSION)
    expect(await helper.devices({ session: 'session-1' })).toEqual(DEVICES)

    expect(started).toHaveLength(1)
    const [{ file, args, options, child }] = started as [(typeof started)[number]]
    expect(file).toBe(paths.python)
    expect(args).toEqual([...PYTHON_FLAGS, paths.script])
    expect(options).toMatchObject({ shell: false, windowsHide: true })
    // Core's PATH and data home stay with core.
    expect(options.env).toEqual({
      PYTHON_KEYRING_BACKEND: 'keyring.backends.null.Keyring',
      SystemRoot: 'C:\\Windows',
      TEMP: 'C:\\Temp',
    })
    expect(child.requests).toEqual([
      { id: 1, op: 'version' },
      { id: 2, op: 'devices', session: 'session-1' },
    ])
  })

  it('sends one request at a time', async () => {
    const { helper, started } = setup(() => undefined, { timeouts: { version: 60_000 } })
    const first = helper.version()
    const second = helper.version()
    await flush()
    const child = started[0]?.child
    expect(child?.requests).toHaveLength(1)
    child?.answer(ok(1, VERSION))
    await first
    await flush()
    expect(child?.requests).toHaveLength(2)
    child?.answer(ok(2, VERSION))
    await expect(second).resolves.toEqual(VERSION)
  })

  it('kills the helper when a request runs past its timeout or is aborted, and answers timeout', async () => {
    const { helper, started, log } = setup((req) =>
      req.op === 'version' ? ok(req.id, VERSION) : undefined,
    )
    const late = kindOf(helper.devices({ session: 'session-1' }))
    await flush()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await late).toBe('timeout')
    expect(started[0]?.child.killed).toBe(true)

    // The next request starts a new helper.
    expect(await helper.version()).toEqual(VERSION)
    expect(started).toHaveLength(2)

    const abort = new AbortController()
    const aborted = kindOf(helper.devices({ session: 'session-1' }, abort.signal))
    await flush()
    abort.abort()
    expect(await aborted).toBe('timeout')
    expect(started[1]?.child.killed).toBe(true)
    expect(log).toEqual([
      "The Find My helper's devices failed: timeout.",
      "The Find My helper's devices failed: timeout.",
    ])
  })

  it('drops what the helper writes to stderr: only the kind reaches the log and the error', async () => {
    const said = 'Device A at 0.000000, 0.000000 for someone@example.invalid'
    const spies = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'error'),
      vi.spyOn(process.stderr, 'write'),
    ]
    const { helper, log } = setup((req, child) => {
      child.stderr.write(said)
      return failed(req.id, 'apple-refused')
    })
    const err = await helper.devices({ session: 'session-1' }).catch((e: unknown) => e)
    await flush()

    expect(err).toBeInstanceOf(HelperError)
    expect((err as HelperError).kind).toBe('apple-refused')
    expect(log).toEqual(["The Find My helper's devices failed: apple-refused."])
    const everything = JSON.stringify([
      log,
      (err as Error).message,
      (err as Error).stack,
      spies.map((s) => s.mock.calls),
    ])
    expect(everything).not.toContain('example.invalid')
    expect(everything).not.toContain('0.000000')
  })

  it('answers exit when the helper ends first, and bad-answer for a wrong shape or a kind of its own', async () => {
    const { helper } = setup((req, child) => {
      if (req.op === 'version') return ok(req.id, { helper: '1.0.0' })
      if (req.op === 'signIn') return failed(req.id, 'timeout')
      child.crash()
      return undefined
    })
    expect(await kindOf(helper.version())).toBe('bad-answer')
    const signIn = helper.signIn({ account: 'phone', appleId: 'a@example.invalid', password: 'pw' })
    expect(await kindOf(signIn)).toBe('bad-answer')
    expect(await kindOf(helper.devices({ session: 'session-1' }))).toBe('exit')
  })

  it('answers missing and starts nothing when the helper is not there', async () => {
    const { helper, started } = setup(answers, { locate: () => null })
    expect(await kindOf(helper.version())).toBe('missing')
    expect(started).toHaveLength(0)

    const app = join('C:\\', 'app')
    const node = join(app, 'node.exe')
    const python = join(app, 'findmy', 'python', 'python.exe')
    const script = join(app, 'findmy', 'helper', 'main.py')
    const have =
      (...files: string[]) =>
      (path: string) =>
        files.includes(path)
    expect(findHelper({}, node, 'win32', have(python, script))).toEqual({ python, script })
    expect(findHelper({}, node, 'win32', have(python))).toBeNull()
    expect(findHelper({}, node, 'linux', have(python, script))).toBeNull()
    const dev = findHelper({ SILAS_FINDMY_PYTHON: python }, node, 'win32', () => true)
    expect(dev?.script.endsWith(join('presence', 'helper', 'main.py'))).toBe(true)
  })

  it('stops the helper after 10 idle minutes, and on stop()', async () => {
    const { helper, started } = setup()
    await helper.version()
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1)
    expect(started[0]?.child.killed).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(started[0]?.child.killed).toBe(true)

    await helper.version()
    await helper.stop()
    await helper.stop()
    expect(started[1]?.child.killed).toBe(true)
  })
})
