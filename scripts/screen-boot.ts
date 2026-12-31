// `pnpm screen boot`: the built screen app against a real dev core on this machine, start to end,
// with nothing typed and nothing left behind. CI's "screen app (macOS)" job runs it, which is the
// proof that the Mac's own web view shows the hub's page (#79). Run `pnpm screen build` first.
//   1. A dev core on a throwaway data home, with the screens listener on a free loopback port,
//      serving the built UI (scripts/dev.ts).
//   2. A code from `cli devices pair`, and the app started with it: it pairs, gets its window
//      token, and the hub's page comes up.
//   3. The core stops, and Open hub (a second launch) shows the app's own page. The core starts
//      again, and the hub's page comes back by itself.
//   4. The app is told to quit (--quit), and the hub then holds no window token.
// The app says each step in its log, screen.log in its data folder; this waits for those lines
// and prints them. The log never holds a token or the code, and this prints neither.
//   --app <path>   another build of the app's binary, such as a debug one
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { mkdtemp, open, rm, stat } from 'node:fs/promises'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const DEVICE = 'screen boot test'
/** The app's `identifier` (tauri.conf.json): the name of its data folder. */
const IDENTIFIER = 'com.silasportals.screen'

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  await new Promise((done) => server.close(done))
  if (address === null || typeof address === 'string') throw new Error('no free port')
  return address.port
}

/** Waits until `check` is true, or fails with `what` after `seconds`. */
async function until(
  what: string,
  seconds: number,
  check: () => boolean | Promise<boolean>,
): Promise<void> {
  const end = Date.now() + seconds * 1000
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`not within ${String(seconds)} s: ${what}`)
    await sleep(250)
  }
}

const running = (p: ChildProcess): boolean => p.exitCode === null && p.signalCode === null

export async function boot(repo: string, args: readonly string[]): Promise<void> {
  const mac = process.platform === 'darwin'
  const dist = join(repo, 'apps', 'screen', 'dist')
  const at = args.indexOf('--app')
  const app =
    args[at === -1 ? -1 : at + 1] ??
    (mac
      ? join(dist, 'Silas Portals.app', 'Contents', 'MacOS', 'silas-screen')
      : join(dist, 'SilasPortalsScreen.exe'))
  const data = mac
    ? join(homedir(), 'Library', 'Application Support')
    : (process.env.APPDATA ?? homedir())
  const logFile = join(data, IDENTIFIER, 'screen.log')

  const home = await mkdtemp(join(tmpdir(), 'silas-screen-boot-'))
  const [corePort, screensPort] = [await freePort(), await freePort()]
  const hub = `http://127.0.0.1:${String(screensPort)}`
  // The dev core's own environment, and the cli's: the throwaway home, never the real one.
  const env = {
    ...process.env,
    SILAS_HOME: home,
    SILAS_KEY_PROVIDER: 'file',
    SILAS_DEV_PLUGINS: '1',
    SILAS_AI_CLIENT: 'fake',
    SILAS_TELEGRAM_CLIENT: 'fake',
    SILAS_DEV_UI: 'served',
    SILAS_DEV_FRESH: '',
    SILAS_PORT: String(corePort),
  }

  const cli = (...cliArgs: string[]): string => {
    const cliPath = join(repo, 'apps', 'core', 'src', 'cli.ts')
    const done = spawnSync(process.execPath, [cliPath, ...cliArgs], { env, encoding: 'utf8' })
    if (done.status !== 0) {
      throw new Error(`cli ${cliArgs.slice(0, 2).join(' ')} failed: ${done.stderr.trim()}`)
    }
    return done.stdout
  }
  /** How many window tokens the hub holds for the app, from `cli devices list`. */
  const windowTokens = (): number =>
    Number(/(\d+) window token\(s\)/.exec(cli('devices', 'list'))?.[1] ?? Number.NaN)

  const answers = (): Promise<boolean> =>
    fetch(`${hub}/v1/health`, { signal: AbortSignal.timeout(2000) }).then(
      (res) => res.ok,
      () => false,
    )
  let core: ChildProcess | null = null
  const startCore = async (): Promise<void> => {
    const started = spawn(process.execPath, [join(repo, 'scripts', 'dev.ts')], {
      env,
      stdio: ['ignore', 'ignore', 'inherit'],
    })
    core = started
    // The UI is built first, which takes a while on a busy machine.
    await until('the dev core answers on its screens port', 240, () => {
      if (!running(started)) throw new Error('the dev core ended')
      return answers()
    })
  }
  const stopCore = async (): Promise<void> => {
    core?.kill()
    core = null
    await until('the dev core stops', 30, async () => !(await answers()))
  }

  // Only what the app logs from here on.
  let read = await stat(logFile).then(
    (s) => s.size,
    () => 0,
  )
  const lines: string[] = []
  const readLog = async (): Promise<void> => {
    const file = await open(logFile).catch(() => null)
    if (file === null) return
    try {
      const { size } = await file.stat()
      if (size <= read) return
      const chunk = Buffer.alloc(size - read)
      await file.read(chunk, 0, chunk.length, read)
      const whole = chunk.lastIndexOf('\n') + 1
      read += whole
      for (const line of chunk.toString('utf8', 0, whole).split('\n').filter(Boolean)) {
        lines.push(line)
        console.log(`  app: ${line}`)
      }
    } finally {
      await file.close()
    }
  }
  let screen: ChildProcess | null = null
  let failedToStart: string | null = null
  /** Waits for a line of the app's log after the ones already waited for. */
  let seen = 0
  const says = async (text: string, seconds = 60): Promise<void> => {
    await until(`the app's log says "${text}"`, seconds, async () => {
      if (failedToStart !== null) throw new Error(`the app didn't start: ${failedToStart}`)
      const ended = screen === null || !running(screen)
      await readLog()
      const i = lines.findIndex((line, n) => n >= seen && line.includes(text))
      if (i !== -1) seen = i + 1
      else if (ended) throw new Error(`the app ended before it said "${text}"`)
      return i !== -1
    })
  }

  try {
    console.log('A dev core on a throwaway home')
    cli(
      'screens',
      'set',
      '--host',
      `127.0.0.1:${String(screensPort)}`,
      '--port',
      String(screensPort),
    )
    await startCore()
    const code = /: ([0-9A-Z]{4}-[0-9A-Z]{4})$/m.exec(cli('devices', 'pair', DEVICE))?.[1]
    if (code === undefined) throw new Error('cli devices pair gave no code')

    console.log("The app pairs, and the hub's page comes up")
    screen = spawn(app, ['--hub', hub, '--pair-code', code, '--memory-store'], { stdio: 'ignore' })
    screen.once('error', (err) => {
      failedToStart = err.message
    })
    await says(`paired as ${DEVICE}`)
    await says('window token minted')
    await says('hub page loaded')
    if (windowTokens() !== 1) throw new Error('the hub should hold one window token now')

    console.log("The hub goes away: the app's own page, then the hub's again")
    await stopCore()
    spawnSync(app, [], { stdio: 'ignore', timeout: 30_000 })
    await says("the app's own page is shown")
    await startCore()
    await says('hub page loaded', 90)

    console.log('The app quits, and its window token goes')
    spawnSync(app, ['--quit'], { stdio: 'ignore', timeout: 30_000 })
    const quitting = screen
    await until('the app quits', 30, () => !running(quitting))
    await readLog()
    const left = windowTokens()
    if (left !== 0) throw new Error(`the hub still holds ${String(left)} window token(s)`)
    if (lines.some((line) => line.includes(code))) throw new Error('the code is in the log')
    console.log('Done: paired, loaded, back after an outage, and no window token left.')
  } finally {
    await readLog()
    screen?.kill()
    await stopCore().catch(() => undefined)
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
  }
}
