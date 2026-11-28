// Opening core's own guide page in the owner's browser (ADR-0053): the one thing core may open
// there. Chrome and Edge refuse their extensions page and `--load-extension` to another program,
// so loading the extension stays the owner's four clicks; this only puts the page that says them
// in front of the owner. It never opens a `chrome://` or `edge://` address and never a string a
// caller gives: the guide's path is fixed when the launcher is made.
//
// On Windows, and only through `execFile` with each value one argument (no shell):
//   - which of Chrome and Edge is installed: `App Paths\chrome.exe` / `msedge.exe` under HKLM,
//     then HKCU, read with reg.exe; the default browser: HKCU's https `UserChoice` ProgId;
//   - for the default browser, when it is Chrome or Edge: `explorer.exe <guide>`. Explorer starts
//     it, so the browser is never core's child (core runs in a job that ends its children);
//   - for the other one (the owner asked for it): when it isn't running, `explorer.exe <exe>`
//     first, then wait for its process (up to 10 s); then `<exe> <file URL of the guide>`,
//     which only hands the page to the running browser and exits. Never started as core's
//     child: with no process after the wait, nothing is opened. "Running" is a live process
//     whose path is that very exe (powershell.exe, Get-Process): one that only shares the name
//     (a test browser, another user's) can take no hand-over, so it doesn't count.
// It may also start the owner's browser by itself for a fill the owner asked for (ADR-0079,
// `startBrowser`): the default browser when it is Chrome or Edge, else the one installed, when it
// isn't running: `explorer.exe <exe>`, then the wait for its process, exactly as above. It opens no
// page: the browser opens its own window, and the extension says hello. Never a `chrome://` or
// `edge://` address and never a string a caller gives: only the exe App Paths names.
// Elsewhere it reports nothing installed and starts nothing. Dev and tests use a fake (fakeLauncher).
import { execFile } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import type { InstalledBrowsers, LinkBrowser } from '@silas/sdk'

export interface BrowserLauncher {
  /** Which of Chrome and Edge this PC has, and which is the default browser. */
  installed(): Promise<InstalledBrowsers>
  /** Opens the guide page in `browser`, or the default one: where it went, or null. */
  openGuide(browser?: LinkBrowser): Promise<LinkBrowser | null>
  /**
   * Starts the owner's browser when it isn't running (ADR-0079), through Explorer and never as
   * core's child: the one it started or found running, or null when none could be.
   */
  startBrowser(): Promise<LinkBrowser | null>
}

/** Runs one program with its arguments (never a shell) and answers what it printed. */
export type ProcessRunner = (file: string, args: readonly string[]) => Promise<string>

const NONE: InstalledBrowsers = Object.freeze({ chrome: false, edge: false, default: null })

/** For a core with no browser to open (not Windows): nothing installed, nothing opened. */
export const NO_LAUNCHER: BrowserLauncher = {
  installed: () => Promise.resolve(NONE),
  openGuide: () => Promise.resolve(null),
  startBrowser: () => Promise.resolve(null),
}

const IMAGE: Readonly<Record<LinkBrowser, string>> = Object.freeze({
  chrome: 'chrome.exe',
  edge: 'msedge.exe',
})

/** Each browser's process list, by path: a fixed command, nothing of a caller's in it. */
const PROCESS_PATHS: Readonly<Record<LinkBrowser, string>> = Object.freeze({
  chrome: 'Get-Process -Name chrome -ErrorAction SilentlyContinue | ForEach-Object Path',
  edge: 'Get-Process -Name msedge -ErrorAction SilentlyContinue | ForEach-Object Path',
})

const APP_PATHS = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths'
const USER_CHOICE =
  'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice'

/** The default browser by its ProgId's start. */
const PROG_IDS: readonly [string, LinkBrowser][] = [
  ['ChromeHTML', 'chrome'],
  ['MSEdgeHTM', 'edge'],
]

/** How long a browser started through Explorer has to show its process. */
export const START_WAIT_MS = 10_000
const POLL_MS = 500
/** How long `installed()` is kept: a Set-up reads the view every 2 s. */
const INSTALLED_KEEP_MS = 30_000

const exec = promisify(execFile)

/** execFile, no shell, hidden, with a time limit. */
export const execRunner: ProcessRunner = async (file, args) => {
  const { stdout } = await exec(file, [...args], {
    windowsHide: true,
    shell: false,
    timeout: 15_000,
  })
  return stdout
}

/** The value of a REG_SZ line in reg.exe's output, or null. */
function regValue(stdout: string): string | null {
  const line = stdout.split(/\r?\n/).find((l) => /\sREG_SZ\s/.test(l))
  if (line === undefined) return null
  const value = line.slice(line.indexOf('REG_SZ') + 'REG_SZ'.length).trim()
  return value === '' ? null : value
}

/** An exe path as App Paths gives it, or null unless it is a plain absolute path to `image`. */
function exeOf(value: string | null, image: string): string | null {
  if (value === null) return null
  const path = value.replace(/^"(.*)"$/, '$1')
  const tail = `\\${image}`.toLowerCase()
  if (!/^[a-z]:\\[^"<>|?*%\r\n]+$/i.test(path) || !path.toLowerCase().endsWith(tail)) return null
  return path
}

export function windowsLauncher(opts: {
  /** The guide page's path, the only page this launcher opens. */
  guide: string
  run?: ProcessRunner
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  platform?: NodeJS.Platform
}): BrowserLauncher {
  const run = opts.run ?? execRunner
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = opts.now ?? (() => Date.now())
  const platform = opts.platform ?? process.platform
  const guideUrl = pathToFileURL(opts.guide).href
  let kept: { at: number; value: InstalledBrowsers } | null = null

  const query = (key: string, value: string[]): Promise<string | null> =>
    run('reg.exe', ['query', key, ...value]).then(regValue, () => null)

  const exePath = async (browser: LinkBrowser): Promise<string | null> => {
    for (const root of ['HKLM', 'HKCU']) {
      const exe = exeOf(
        await query(`${root}\\${APP_PATHS}\\${IMAGE[browser]}`, ['/ve']),
        IMAGE[browser],
      )
      if (exe !== null) return exe
    }
    return null
  }

  /**
   * Whether the owner's own `browser` runs: a live process whose path is `exe`. Handed the page
   * with none, `exe` would become the browser itself, and core's child.
   */
  const running = async (browser: LinkBrowser, exe: string): Promise<boolean> => {
    const out = await run('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      PROCESS_PATHS[browser],
    ]).catch(() => '')
    const want = exe.toLowerCase()
    return out.split(/\r?\n/).some((line) => line.trim().toLowerCase() === want)
  }

  /** Explorer's exit code says nothing (it answers 1 when it worked), so it is not read. */
  const explorer = (target: string): Promise<void> =>
    run('explorer.exe', [target]).then(
      () => undefined,
      () => undefined,
    )

  /**
   * Whether `browser` runs, started through Explorer first when it doesn't: then its process has
   * START_WAIT_MS to show.
   */
  const upThroughExplorer = async (browser: LinkBrowser, exe: string): Promise<boolean> => {
    if (await running(browser, exe)) return true
    await explorer(exe)
    for (let waited = 0; waited < START_WAIT_MS; waited += POLL_MS) {
      await sleep(POLL_MS)
      if (await running(browser, exe)) return true
    }
    return false
  }

  const installed = async (): Promise<InstalledBrowsers> => {
    if (platform !== 'win32') return NONE
    if (kept !== null && now() - kept.at < INSTALLED_KEEP_MS) return kept.value
    const progId = await query(USER_CHOICE, ['/v', 'ProgId'])
    const value: InstalledBrowsers = {
      chrome: (await exePath('chrome')) !== null,
      edge: (await exePath('edge')) !== null,
      default: PROG_IDS.find(([p]) => progId?.startsWith(p) === true)?.[1] ?? null,
    }
    kept = { at: now(), value }
    return value
  }

  const openGuide = async (browser?: LinkBrowser): Promise<LinkBrowser | null> => {
    if (platform !== 'win32') return null
    kept = null
    const have = await installed()
    const target = browser ?? have.default ?? (have.chrome ? 'chrome' : have.edge ? 'edge' : null)
    if (target === null || !have[target]) return null
    if (target === have.default) {
      await explorer(opts.guide)
      return target
    }
    const exe = await exePath(target)
    if (exe === null) return null
    // Run now, the exe would be the browser itself, and core's child: nothing is opened.
    if (!(await upThroughExplorer(target, exe))) return null
    try {
      await run(exe, [guideUrl])
    } catch {
      return null
    }
    return target
  }

  const startBrowser = async (): Promise<LinkBrowser | null> => {
    if (platform !== 'win32') return null
    const have = await installed()
    const target = have.default ?? (have.chrome ? 'chrome' : have.edge ? 'edge' : null)
    if (target === null || !have[target]) return null
    const exe = await exePath(target)
    if (exe === null) return null
    return (await upThroughExplorer(target, exe)) ? target : null
  }

  return { installed, openGuide, startBrowser }
}

/**
 * The dev and test stand-in: both browsers, Chrome the default; `onOpen` hears each open. It
 * starts nothing: the fake browser's own wake stands in for a start (browser-fake.ts).
 */
export function fakeLauncher(
  onOpen: (browser: LinkBrowser) => void = () => undefined,
  installed: InstalledBrowsers = { chrome: true, edge: true, default: 'chrome' },
): BrowserLauncher {
  const pick = (browser?: LinkBrowser): LinkBrowser | null => {
    const target =
      browser ?? installed.default ?? (installed.chrome ? 'chrome' : installed.edge ? 'edge' : null)
    return target === null || !installed[target] ? null : target
  }
  return {
    installed: () => Promise.resolve(installed),
    openGuide: (browser) => {
      const target = pick(browser)
      if (target !== null) onOpen(target)
      return Promise.resolve(target)
    },
    startBrowser: () => Promise.resolve(pick()),
  }
}
