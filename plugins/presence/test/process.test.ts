// The Find My helper as a process (#1373), against a fake child: no test starts Python or
// reaches Apple. Synthetic data only: Device A, at latitude 0 and longitude 0.
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HelperError } from '../server/apple/helper.ts'
import {
  findHelper,
  HELPER_TIMEOUTS,
  IDLE_MS,
  processHelper,
  PYTHON_FLAGS,
  systemTemp,
  type HelperPaths,
  type HelperTemp,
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
  canSignIn: { phone: true },
}
const DEVICES = {
  session: 'session-2',
  devices: [
    {
      id: 'device-a',
      name: 'Device A',
      kind: 'Phone',
      battery: 80,
      charging: false,
      locatedAt: '2026-01-01T00:00:00.000Z',
      lat: 0,
      lon: 0,
      canSound: true,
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

/** Temp folders by name only: made and removed in a list, never on disk. */
function fakeTemp(): { temp: HelperTemp; made: string[]; removed: string[] } {
  const made: string[] = []
  const removed: string[] = []
  return {
    made,
    removed,
    temp: {
      make: () => {
        const folder = join('C:\\', 'temp', `silas-findmy-${String(made.length + 1)}`)
        made.push(folder)
        return Promise.resolve(folder)
      },
      remove: (folder) => {
        removed.push(folder)
        return Promise.resolve()
      },
    },
  }
}

function setup(respond: Respond = answers, options: ProcessHelperOptions = {}) {
  const fake = fakeSpawn(respond)
  const { temp, made, removed } = fakeTemp()
  const log: string[] = []
  const helper = processHelper({
    locate: () => paths,
    spawn: fake.spawn,
    env: { SystemRoot: 'C:\\Windows', TEMP: 'C:\\Temp', PATH: 'C:\\Tools', SILAS_HOME: 'C:\\home' },
    temp,
    timeouts: { version: 1_000, devices: 1_000 },
    log: (line) => log.push(line),
    ...options,
  })
  return { helper, log, started: fake.started, made, removed }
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
    const { helper, started, made } = setup()
    expect(await helper.version()).toEqual(VERSION)
    expect(await helper.devices({ session: 'session-1' })).toEqual(DEVICES)

    expect(started).toHaveLength(1)
    const [{ file, args, options, child }] = started as [(typeof started)[number]]
    expect(file).toBe(paths.python)
    expect(args).toEqual([...PYTHON_FLAGS, paths.script])
    expect(options).toMatchObject({ shell: false, windowsHide: true })
    // Core's PATH, data home and temp folder stay with core: the helper's temp folder is its own.
    expect(made).toHaveLength(1)
    expect(options.env).toEqual({
      PYTHON_KEYRING_BACKEND: 'keyring.backends.null.Keyring',
      SystemRoot: 'C:\\Windows',
      TEMP: made[0],
      TMP: made[0],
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
    // Apple's sign-in asks version and then signIn inside one action of 150 s.
    expect(HELPER_TIMEOUTS.version + HELPER_TIMEOUTS.signIn).toBeLessThan(150_000)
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

  it("removes each helper's own temp folder once it has ended: killed on a timeout, or stopped", async () => {
    const { helper, made, removed } = setup((req) =>
      req.op === 'version' ? ok(req.id, VERSION) : undefined,
    )
    const late = kindOf(helper.devices({ session: 'session-1' }))
    await flush()
    expect(removed).toEqual([])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await late).toBe('timeout')
    await flush()
    expect(removed).toEqual([made[0]])

    await helper.version()
    expect(made).toHaveLength(2)
    await helper.stop()
    expect(removed).toEqual([made[0], made[1]])

    // The real one: a fresh folder under the system's temp folder, gone after stop().
    const real = setup(answers, { temp: systemTemp })
    await real.helper.version()
    const folder = real.started[0]?.options.env?.TEMP ?? ''
    expect(basename(folder)).toMatch(/^silas-findmy-/)
    expect(existsSync(folder)).toBe(true)
    await real.helper.stop()
    expect(existsSync(folder)).toBe(false)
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

  it('answers exit when the helper ends first, gone as the helper says it, and bad-answer for a wrong shape or a kind of its own', async () => {
    const { helper } = setup((req, child) => {
      if (req.op === 'version') return ok(req.id, { helper: '1.0.0' })
      if (req.op === 'signIn') return failed(req.id, 'timeout')
      if (req.op === 'submitCode') return failed(req.id, 'gone')
      child.crash()
      return undefined
    })
    expect(await kindOf(helper.version())).toBe('bad-answer')
    const signIn = helper.signIn({ account: 'phone', appleId: 'a@example.invalid', password: 'pw' })
    expect(await kindOf(signIn)).toBe('bad-answer')
    const code = helper.submitCode({ account: 'phone', pending: 'pending-1', code: '000000' })
    expect(await kindOf(code)).toBe('gone')
    expect(await kindOf(helper.devices({ session: 'session-1' }))).toBe('exit')
  })

  it('answers missing and starts nothing when the helper is not there', async () => {
    const { helper, started, made } = setup(answers, { locate: () => null })
    expect(await kindOf(helper.version())).toBe('missing')
    expect(started).toHaveLength(0)
    expect(made).toHaveLength(0)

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
    // The staged pair wins whenever it is there: no variable picks another Python.
    const other = join('C:\\', 'elsewhere', 'python.exe')
    const set = { SILAS_FINDMY_PYTHON: other }
    expect(findHelper(set, node, 'win32', () => true)).toEqual({ python, script })
    // Only without it does a dev run's python.exe count, with the repo's script.
    const dev = findHelper(set, node, 'win32', (path) => path !== python)
    expect(dev?.python).toBe(other)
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

  it('drops a request queued before stop(): no helper starts again with its session', async () => {
    // Silent on touch: the first one hangs until the stop.
    const { helper, started } = setup(answers, { timeouts: { touch: 60_000 } })
    const running = kindOf(helper.touch({ session: 'session-1' }))
    const queued = kindOf(helper.touch({ session: 'session-2' }))
    await flush()
    expect(started).toHaveLength(1)

    await helper.stop()
    expect(await running).toBe('exit')
    expect(await queued).toBe('exit')
    await flush()
    expect(started).toHaveLength(1)
    expect(started[0]?.child.requests.map((r) => r.session)).toEqual(['session-1'])

    // A request made after the stop starts it again.
    expect(await helper.version()).toEqual(VERSION)
    expect(started).toHaveLength(2)
  })
})
