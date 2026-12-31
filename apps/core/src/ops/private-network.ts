// The hub's side of the private network (#1515, ADR-0100): what is still missing before another
// device can reach it, and the one step core takes itself. Settings → Devices shows it one step at
// a time.
// - The state is read from Tailscale's own command line (`status --json`, `serve status --json`),
//   never kept. Core installs nothing and signs in to nothing: those steps are links.
// - The step core takes: open the screens listener on the running core, save its two settings, and
//   point `tailscale serve` at it. It never replaces what is served on 443 already, and never
//   touches Funnel.
// - Every command line is fixed but for the port, which is core's own: nothing from a request.
import { join } from 'node:path'
import { isLoopbackHost } from '../http/middleware/screens.ts'
import type { ScreensSetting } from '../http/routes/devices.ts'
import type { Logger } from '../log.ts'
import type { CommandResult, RunCommand } from './doctor.ts'

/** The screens port picked when none is set. */
export const DEFAULT_SCREENS_PORT = 47100
/** How many ports from the default one are tried when it is taken. */
const PORTS_TRIED = 10

const READ_TIMEOUT_MS = 4_000
/** `serve --bg` answers at once; the first one on a machine may wait for its certificate. */
const SERVE_TIMEOUT_MS = 20_000

/** Where a step that needs a person is done. */
export const TAILSCALE_DOWNLOAD = 'https://tailscale.com/download'
export const TAILSCALE_DNS_PAGE = 'https://login.tailscale.com/admin/dns'
const SIGN_IN_ORIGIN = 'https://login.tailscale.com'

/**
 * Runs Tailscale's command line: from its install folder, by its full path, then by its name.
 * The folder comes first since a core that started before the install has the PATH of before, and
 * since Windows looks for a bare name in the working folder before the PATH.
 */
export async function runTailscale(
  run: RunCommand,
  args: readonly string[],
  timeoutMs: number = READ_TIMEOUT_MS,
  programFiles: string | undefined = process.env.ProgramFiles,
): Promise<CommandResult> {
  if (programFiles !== undefined) {
    try {
      return await run(join(programFiles, 'Tailscale', 'tailscale.exe'), args, { timeoutMs })
    } catch (err) {
      if ((err as { code?: unknown }).code !== 'ENOENT') throw err
    }
  }
  return await run('tailscale', args, { timeoutMs })
}

/** The first step still missing; `ready` when a device can pair. */
export type SetupStep = 'install' | 'signIn' | 'certificates' | 'serve' | 'ready'

export interface SetupView {
  step: SetupStep
  /** The hub's name on the private network, once Tailscale knows it. */
  host: string | null
  /** Where the owner does this step; null when it is core's, or Tailscale gave no address. */
  link: string | null
}

/** A step core won't or can't take, in words for the card. */
export class SetupError extends Error {
  override name = 'SetupError'
  readonly code:
    'not_ready' | 'test_home' | 'port_443_taken' | 'funnel_on' | 'no_port' | 'serve_failed'
  constructor(code: SetupError['code'], message: string) {
    super(message)
    this.code = code
  }
}

interface TailscaleStatus {
  BackendState?: unknown
  AuthURL?: unknown
  Self?: { DNSName?: unknown } | null
  CertDomains?: unknown
}

interface ServeStatus {
  TCP?: Record<string, unknown> | null
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: unknown }> | null } | null> | null
  AllowFunnel?: Record<string, unknown> | null
  Foreground?: Record<string, ServeStatus | null> | null
}

/** A JSON object a command printed; `{}` for nothing, null for anything else. */
function parsed(stdout: string): Record<string, unknown> | null {
  if (stdout.trim() === '') return {}
  try {
    const value: unknown = JSON.parse(stdout)
    if (value === null) return {}
    return typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/** Tailscale's sign-in page, only when it is on Tailscale's own site. */
function signInLink(url: unknown): string | null {
  if (typeof url !== 'string' || !URL.canParse(url)) return null
  return new URL(url).origin === SIGN_IN_ORIGIN ? url : null
}

/** The settings in force: the kept ones and those of a `tailscale serve` running in a terminal. */
const layers = (serve: ServeStatus): ServeStatus[] => [
  serve,
  ...Object.values(serve.Foreground ?? {}).filter((s) => s !== null),
]

/**
 * What `tailscale serve` does with this machine's 443, against the screens port the hub has (null
 * before it has one): `ours` under this name, `free` (nothing, or only the hub under a name the
 * machine had before), or `other`: anything else at all, which is never replaced.
 */
export function servedOn443(
  serve: ServeStatus,
  host: string,
  port: number | null,
): 'ours' | 'free' | 'other' {
  const target = port === null ? null : `http://127.0.0.1:${String(port)}`
  let ours = false
  for (const layer of layers(serve)) {
    const sites = Object.entries(layer.Web ?? {}).filter(([name]) => name.endsWith(':443'))
    if (sites.length === 0 && layer.TCP?.['443'] !== undefined) return 'other'
    for (const [name, site] of sites) {
      const handlers = Object.entries(site?.Handlers ?? {})
      const [only] = handlers
      if (handlers.length !== 1 || only?.[0] !== '/' || only[1].Proxy !== target) return 'other'
      if (name.toLowerCase() === `${host}:443`) ours = true
    }
  }
  return ours ? 'ours' : 'free'
}

const funnelOpen = (serve: ServeStatus): boolean =>
  layers(serve).some((l) => Object.values(l.AllowFunnel ?? {}).some((on) => on === true))

/** The screens listener, as the set-up opens it on a running core (wire/http.ts). */
export interface ScreensDoor {
  /** The open listener's name and port; null while there is none. */
  current: () => ScreensSetting
  /** Opens it, in the place of one under another name or port. False when the port is taken. */
  open: (setting: { host: string; port: number }) => Promise<boolean>
}

export class PrivateNetwork {
  readonly #run: RunCommand
  readonly #door: ScreensDoor
  readonly #saved: () => number | null
  readonly #save: (setting: { host: string; port: number }) => void
  readonly #mayServe: boolean
  readonly #log: Logger
  #setting: Promise<SetupView> | null = null

  constructor(deps: {
    run: RunCommand
    door: ScreensDoor
    /** The screens port in the home's config.json: the hub's even while its listener is shut. */
    saved: () => number | null
    /** Writes both settings to the home's config.json, for the next start. */
    save: (setting: { host: string; port: number }) => void
    /** False on a test home: this machine's Tailscale is the installed hub's. */
    mayServe: boolean
    log: Logger
  }) {
    this.#run = deps.run
    this.#door = deps.door
    this.#saved = deps.saved
    this.#save = deps.save
    this.#mayServe = deps.mayServe
    this.#log = deps.log
  }

  /** The first step still missing. */
  async view(): Promise<SetupView> {
    const open = this.#door.current()
    // A loopback name is a dev core's: its devices are on this machine, with no network to set up.
    if (open !== null && isLoopbackHost(open.host)) {
      return { step: 'ready', host: open.host, link: null }
    }
    const before = await this.#beforeServe()
    if (before.step !== 'serve' || before.host === null || open === null) return before
    const serve = await this.#serve()
    // Funnel on any port: never ready, whatever else is right (ADR-0100).
    if (serve === null || funnelOpen(serve)) return before
    // Set by hand to a port of its own (`cli screens set --host <name>:8443`): left as it is.
    const byHand = open.host.startsWith(`${before.host}:`)
    const ours = open.host === before.host && servedOn443(serve, open.host, open.port) === 'ours'
    return byHand || ours ? { step: 'ready', host: open.host, link: null } : before
  }

  /** Takes core's own step, when it is the one missing; two presses at once share it. */
  setUp(): Promise<SetupView> {
    this.#setting ??= this.#setUp().finally(() => {
      this.#setting = null
    })
    return this.#setting
  }

  async #setUp(): Promise<SetupView> {
    const now = await this.view()
    if (now.step === 'ready') return now
    if (now.step !== 'serve' || now.host === null) {
      throw new SetupError('not_ready', 'Tailscale is not ready on this PC yet.')
    }
    if (!this.#mayServe) {
      throw new SetupError(
        'test_home',
        "This is a test home. Only the installed app changes this PC's Tailscale.",
      )
    }
    const host = now.host
    const port = this.#door.current()?.port ?? this.#saved()
    const serve = await this.#serve()
    if (serve === null) {
      throw new SetupError('serve_failed', "Tailscale didn't say what it serves. Try again.")
    }
    if (funnelOpen(serve)) {
      throw new SetupError(
        'funnel_on',
        'Tailscale Funnel is on, which would put Silas on the public internet. Turn it off in Tailscale first.',
      )
    }
    if (servedOn443(serve, host, port) === 'other') {
      throw new SetupError(
        'port_443_taken',
        'Tailscale already serves something else from this PC on 443, so nothing was changed. To let the hub have it, run: tailscale serve --https=443 off',
      )
    }
    const setting = await this.#openDoor(host, port ?? DEFAULT_SCREENS_PORT)
    this.#save(setting)
    const target = `http://127.0.0.1:${String(setting.port)}`
    const said = await runTailscale(
      this.#run,
      ['serve', '--bg', '--https=443', target],
      SERVE_TIMEOUT_MS,
    ).catch(() => null)
    const after = await this.view()
    this.#log.info({ step: after.step, ok: said?.code === 0 }, 'private network set up')
    if (after.step !== 'ready') {
      throw new SetupError(
        'serve_failed',
        // Windows may keep this for an administrator, which core never is: the owner can run it.
        `Tailscale didn't take the hub's address. Open a terminal as administrator, run: tailscale serve --bg --https=443 ${target} and then try again.`,
      )
    }
    return after
  }

  /** The listener on `wanted`, or the next free port after it. */
  async #openDoor(host: string, wanted: number): Promise<{ host: string; port: number }> {
    for (let port = wanted; port < wanted + PORTS_TRIED && port <= 65535; port++) {
      if (await this.#door.open({ host, port })) return { host, port }
    }
    throw new SetupError(
      'no_port',
      'No free port for other devices on this PC. Restart it, then try again.',
    )
  }

  /** The steps before core's own. `serve` when they are all done. */
  async #beforeServe(): Promise<SetupView> {
    let status: TailscaleStatus | null
    try {
      const res = await runTailscale(this.#run, ['status', '--json'])
      status = parsed(res.stdout)
    } catch (err) {
      // Not there at all is the install; anything else (a timeout) is a Tailscale that isn't up.
      return (err as { code?: unknown }).code === 'ENOENT'
        ? { step: 'install', host: null, link: TAILSCALE_DOWNLOAD }
        : { step: 'signIn', host: null, link: null }
    }
    if (status?.BackendState !== 'Running') {
      return { step: 'signIn', host: null, link: signInLink(status?.AuthURL) }
    }
    const name = status.Self?.DNSName
    const host = typeof name === 'string' ? name.replace(/\.$/, '').toLowerCase() : ''
    const certificates = Array.isArray(status.CertDomains) ? status.CertDomains : []
    if (host === '' || !certificates.some((d) => String(d).toLowerCase() === host)) {
      return {
        step: 'certificates',
        host: host === '' ? null : host,
        link: TAILSCALE_DNS_PAGE,
      }
    }
    return { step: 'serve', host, link: null }
  }

  async #serve(): Promise<ServeStatus | null> {
    try {
      const res = await runTailscale(this.#run, ['serve', 'status', '--json'])
      return res.code === 0 ? parsed(res.stdout) : null
    } catch {
      return null
    }
  }
}
