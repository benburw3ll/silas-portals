// `cli screens` and `cli devices` (#75, ADR-0019, docs/setup/private-network.md): the screens
// listener's settings in config.json, pairing codes and the paired devices, and doctor's lines.
// - `screens set` checks the name and the port, then writes both to config.json; without --host it
//   reads this machine's private name from `tailscale status --json`. Core reads them at start.
// - `devices pair` makes a one-time code in the database, which the running core trades.
// - `devices revoke` deletes a device and its children; a running core drops them and closes
//   their sockets within seconds (TokenRegistry.sync).
import type { PluginDef } from '@silas/sdk'
import { PairingCodes, type NewCode } from '../auth/pairing.ts'
import { DEVICE_SCOPES, LAYOUT, pluginScope, SCREEN_PAGE_READS } from '../auth/scopes.ts'
import { PLUGINS } from '../plugins/plugins.gen.ts'
import { mayNameCoreAction } from '../plugins/registry.ts'
import { TokenRegistry, type DeviceInfo } from '../auth/tokens.ts'
import {
  ConfigError,
  isPrivateHost,
  readScreensSettings,
  ScreensPort,
  writeHomeSettings,
  type Config,
} from '../config.ts'
import { screensOrigin } from '../http/middleware/screens.ts'
import { pairLink } from '../http/routes/devices.ts'
import { Scrubber } from '../secrets/scrubber.ts'
import { CliError, withDatabase } from './database.ts'
import type { Check, RunCommand } from './doctor.ts'

/** The screens port `screens set` picks when none is given. */
export const DEFAULT_SCREENS_PORT = 47100

const TAILSCALE_TIMEOUT_MS = 4_000

/** This machine's private name as Tailscale knows it (Self.DNSName), or null. */
export async function tailscaleName(run: RunCommand): Promise<string | null> {
  try {
    const res = await run('tailscale', ['status', '--json'], { timeoutMs: TAILSCALE_TIMEOUT_MS })
    if (res.code !== 0) return null
    const self = (JSON.parse(res.stdout) as { Self?: { DNSName?: unknown } }).Self
    const name = typeof self?.DNSName === 'string' ? self.DNSName.replace(/\.$/, '') : ''
    return name === '' ? null : name.toLowerCase()
  } catch {
    return null
  }
}

/**
 * Whether `tailscale serve status` shows Funnel on, which would put the hub on the internet; null
 * when the Tailscale command line isn't installed or doesn't answer.
 */
export async function funnelOn(run: RunCommand): Promise<boolean | null> {
  try {
    const res = await run('tailscale', ['serve', 'status', '--json'], {
      timeoutMs: TAILSCALE_TIMEOUT_MS,
    })
    if (res.code !== 0) return null
    let status: { AllowFunnel?: Record<string, unknown> } = {}
    try {
      status = JSON.parse(res.stdout === '' ? '{}' : res.stdout) as typeof status
    } catch {
      return /funnel on/i.test(res.stdout)
    }
    return Object.values(status.AllowFunnel ?? {}).some((on) => on === true)
  } catch {
    return null
  }
}

export interface ScreensStatus {
  host: string | null
  port: number | null
  /** Both set: core opens the screens listener at its next start. */
  on: boolean
}

export function screensStatus(config: Config): ScreensStatus {
  const { host, port } = readScreensSettings(config.home)
  return { host, port, on: host !== null && port !== null }
}

/** `cli screens set [--host <name>] [--port <n>]`. */
export async function screensSet(
  config: Config,
  args: readonly string[],
  run: RunCommand,
): Promise<ScreensStatus> {
  let host: string | undefined
  let port: number | undefined
  for (let i = 0; i < args.length; i += 2) {
    const [flag, value] = [args[i], args[i + 1]]
    if (value === undefined) throw new CliError(`${String(flag)} needs a value.`)
    if (flag === '--host') host = value.trim().toLowerCase()
    else if (flag === '--port') port = Number(value)
    else throw new CliError(`Unknown option ${String(flag)}: use --host <name> and --port <n>.`)
  }
  host ??= (await tailscaleName(run)) ?? undefined
  if (host === undefined) {
    throw new CliError(
      "No --host, and Tailscale didn't say this machine's name: pass --host <name>.ts.net.",
    )
  }
  if (!isPrivateHost(host)) {
    throw new CliError(
      `"${host}" isn't a private name: a host name with an optional port, like hub.example.ts.net, no https:// or path.`,
    )
  }
  // Port 80 never matches: the listener reads plain http behind Tailscale, which drops :80, while
  // the browser's Origin keeps it. (:443 is dropped as the name is saved: canonicalHost.)
  if (/:0*80$/.test(host)) {
    throw new CliError(
      `"${host}": port 80 can't reach the screens listener. Leave the port out: Tailscale serves the hub on 443.`,
    )
  }
  const chosen = port ?? readScreensSettings(config.home).port ?? DEFAULT_SCREENS_PORT
  if (!ScreensPort.safeParse(chosen).success) throw new CliError('--port is 1 to 65535.')
  try {
    writeHomeSettings(config.home, { privateHost: host, screensPort: chosen })
  } catch (err) {
    if (err instanceof ConfigError) throw new CliError(err.message)
    throw err
  }
  return screensStatus(config)
}

/** `cli screens off`: both settings removed; the listener is gone after core's next start. */
export function screensOff(config: Config): ScreensStatus {
  writeHomeSettings(config.home, { privateHost: undefined, screensPort: undefined })
  return screensStatus(config)
}

export function formatScreens(s: ScreensStatus): string[] {
  if (!s.on) {
    const half = s.host !== null || s.port !== null
    return [
      half
        ? `Screens: off, half set (name ${s.host ?? 'none'}, port ${s.port === null ? 'none' : String(s.port)}). Run "cli screens set" to set both.`
        : 'Screens: off. "cli screens set" lets paired devices reach the hub (docs/setup/private-network.md).',
    ]
  }
  return [
    `Screens: on at ${screensOrigin(String(s.host))}, passed to 127.0.0.1:${String(s.port)}.`,
    `The private network's line: tailscale serve --bg --https=443 http://127.0.0.1:${String(s.port)}`,
    'Restart the shell after a change; never turn on Funnel.',
  ]
}

/** `cli devices pair <name>`: a one-time code, its link and when it ends. */
/**
 * The scopes for `--portals <id,id>`: each portal's own, plus the layout; every portal and the
 * layout when none are named. An id this build has no portal for is refused.
 */
export function portalScopes(
  portals: readonly string[] | undefined,
  plugins: readonly PluginDef[] = PLUGINS,
): readonly string[] {
  if (portals === undefined) return DEVICE_SCOPES
  const ids = [...new Set(portals.map((p) => p.trim()).filter((p) => p !== ''))]
  if (ids.length === 0) throw new CliError('Name at least one portal after --portals.')
  const known = new Set(plugins.map((p) => p.manifest.id))
  const unknown = ids.filter((id) => !known.has(id))
  if (unknown.length > 0) {
    throw new CliError(
      `No portal ${unknown.map((id) => `"${id}"`).join(', ')}. "cli plugins list" lists them.`,
    )
  }
  return [...ids.map((id) => pluginScope(id)), LAYOUT]
}

export async function devicesPair(
  config: Config,
  name: string,
  portals?: readonly string[],
): Promise<NewCode & { link: string | null }> {
  const scopes = portalScopes(portals)
  return withDatabase(config, async (db) => {
    try {
      const made = await new PairingCodes(db).create(name, scopes)
      return { ...made, link: pairLink(config.screens, made.code) }
    } catch (err) {
      if (err instanceof Error && err.name === 'PairingError') throw new CliError(err.message)
      throw err
    }
  })
}

/**
 * What a device with `scopes` reaches besides its portals and the layout (#75): for each portal it
 * holds exactly, the other portals' reads that portal's page makes (SCREEN_PAGE_READS) and core's
 * actions it names (PORTAL_CORE_ACTIONS: lock and light rules), as its manifest's `uses` lists
 * them. None for the wildcard, which reaches every portal and none of core's.
 */
export function pageExtras(
  scopes: readonly string[],
  plugins: readonly PluginDef[] = PLUGINS,
): string[] {
  const extras = new Set<string>()
  for (const { manifest } of plugins) {
    if (!scopes.includes(pluginScope(manifest.id))) continue
    const reads = SCREEN_PAGE_READS.get(manifest.id)
    for (const name of manifest.uses ?? []) {
      if (reads?.has(name) === true || mayNameCoreAction(name, manifest.id)) extras.add(name)
    }
  }
  return [...extras].sort()
}

export function formatPairCode(made: NewCode & { link: string | null }): string[] {
  const extras = pageExtras(made.scopes)
  return [
    `Code for "${made.name}": ${made.code}`,
    `It reaches: ${made.scopes.join(', ')}`,
    ...(extras.length === 0 ? [] : [`And, for those portals' pages: ${extras.join(', ')}`]),
    made.link === null
      ? 'No link: the screens listener is off ("cli screens set").'
      : `Or open on the device: ${made.link}`,
    `It works once, until ${new Date(made.expiresAt).toLocaleTimeString()} (5 minutes).`,
  ]
}

export async function devicesList(config: Config): Promise<DeviceInfo[]> {
  return withDatabase(config, async (db) =>
    (await TokenRegistry.open(db, new Scrubber())).devices(),
  )
}

export function formatDevices(devices: readonly DeviceInfo[]): string[] {
  if (devices.length === 0) return ['No paired devices.']
  return devices.map(
    (d) =>
      `${d.id}  ${d.name}  ${d.state}  paired ${d.pairedAt.slice(0, 10)}, last used ${d.lastUsedAt?.slice(0, 10) ?? 'never'}, ${String(d.children)} window token(s)`,
  )
}

/** `cli devices revoke <id>`: the device and its children; false for no such device. */
export async function devicesRevoke(config: Config, id: string): Promise<boolean> {
  return withDatabase(config, async (db) => {
    const tokens = await TokenRegistry.open(db, new Scrubber())
    if (tokens.byId(id)?.kind !== 'device') return false
    return await tokens.revoke(id)
  })
}

/**
 * Doctor's lines (#75): the screens listener's name and port, or off; with it on, a warning when
 * Tailscale's Funnel is on (only when the Tailscale command line answers).
 */
export async function screensChecks(config: Config, run: RunCommand): Promise<Check[]> {
  let status: ScreensStatus
  try {
    status = screensStatus(config)
  } catch (err) {
    return [{ name: 'Screens', level: 'fail', detail: err instanceof Error ? err.message : 'bad' }]
  }
  if (!status.on) {
    const half = status.host !== null || status.port !== null
    return [
      half
        ? { name: 'Screens', level: 'warn', detail: 'half set: "cli screens set" sets both' }
        : { name: 'Screens', level: 'ok', detail: 'off (no paired screens can reach the hub)' },
    ]
  }
  const checks: Check[] = [
    {
      name: 'Screens',
      level: 'ok',
      detail: `${screensOrigin(String(status.host))} → 127.0.0.1:${String(status.port)}`,
    },
  ]
  const funnel = await funnelOn(run)
  if (funnel === true) {
    checks.push({
      name: 'Tailscale Funnel',
      level: 'warn',
      detail: 'on: the hub faces the internet. Turn it off (docs/setup/private-network.md)',
    })
  } else if (funnel === false) {
    checks.push({ name: 'Tailscale Funnel', level: 'ok', detail: 'off' })
  }
  return checks
}
