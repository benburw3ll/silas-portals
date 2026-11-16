// The Echo bridge (ADR-0034): one matter.js server node, an aggregator on endpoint 1, one bridged
// on/off plug-in unit per switch and one bridged contact sensor per saying (#494). server/index.ts
// loads this module only inside the service's start, so an off portal never loads matter.js.
//
// What a Matter message can do here: turn a switch's plug on or off, which reaches the hub as one
// `onSwitched` call (rate-bound by the portal); nothing else of the node changes the hub. A
// saying's sensor is the hub's to flip: Matter gives a controller no write to its state. The
// pairing window opens only from `openWindow()` (the owner's "Pair"), for 15 minutes, never by
// itself on start or after the last controller leaves (`commissioning.enabled: false`).
import './matter-env.ts'

import {
  CommissioningServer,
  Endpoint,
  Environment,
  Minutes,
  Network,
  ServerNode,
  VendorId,
} from '@matter/main'
import { BridgedDeviceBasicInformationServer } from '@matter/main/behaviors/bridged-device-basic-information'
import { ContactSensorDevice } from '@matter/main/devices/contact-sensor'
import { OnOffPlugInUnitDevice } from '@matter/main/devices/on-off-plug-in-unit'
import { AdministratorCommissioning } from '@matter/main/clusters/administrator-commissioning'
import { AggregatorEndpoint } from '@matter/main/endpoints/aggregator'
import { QrCode } from '@matter/main/types'
import { DeviceCommissioner, MdnsService } from '@matter/main/protocol'
import type { PluginLogger, PluginSecrets } from '@silas/sdk'
import type { Pin } from './adapters.ts'
import { logMatterTo } from './matter-env.ts'
import { OnLinkNetwork, type OnLinkOptions } from './network.ts'
import { homeFor, installSecretsStorage, openDrivers } from './storage.ts'

/** Matter's port. Tests pass 0 for an ephemeral one. */
export const MATTER_PORT = 5540
/** How long the owner's pairing window stays open. */
export const WINDOW_MS = 15 * 60_000
/** The most controllers (fabrics) the bridge accepts. */
export const MAX_CONTROLLERS = 5
/** The node's id, which names its matter.js storage namespace. */
const NODE_ID = 'echo-bridge'
/** A fixed product text: never the owner's name or a room (the advert carries it). */
const PRODUCT = 'Silas Portals Bridge'
/** Matter's NodeLabel holds 32 characters at most. */
const NODE_LABEL_CHARS = 32
const NOT_OPEN = AdministratorCommissioning.CommissioningWindowStatus.WindowNotOpen

/** matter.js logs the codes at "notice" when it opens a window by default; never here. */
class QuietCommissioningServer extends CommissioningServer {
  override initiateCommissioning(): void {
    // The widget shows the codes; nothing writes them to a log.
  }
}

export interface SwitchRow {
  id: string
  label: string
  on: boolean
}

export interface SayingRow {
  id: string
  label: string
}

export interface BridgeOptions {
  secrets: PluginSecrets
  log: PluginLogger
  switches: readonly SwitchRow[]
  /** Each saying's sensor starts closed, whatever matter.js saved (decision 2 of #494). */
  sayings?: readonly SayingRow[]
  /** A paired controller turned a switch on or off: never called for `setSwitch`. */
  onSwitched: (switchId: string, on: boolean) => void
  /** The controllers or the window changed. */
  onChange: () => void
  /** Something the owner should hear about: a new controller, or a window the hub didn't open. */
  onWatch: (what: 'paired' | 'window') => void
  port?: number
  /** The adapter the owner pinned (decision 9); null or left out for every adapter. */
  pin?: Pin | null
  /** The adapters its OnLinkNetwork reads (the portal's reader), and tests' fake sockets. */
  adapters?: OnLinkOptions['adapters']
  socket?: OnLinkOptions['socket']
  /** Runs `run` after `ms`, answering what cancels it: the hub's window timer. */
  after?: (ms: number, run: () => void) => () => void
  now?: () => Date
  /** False keeps matter.js's mDNS service on stop: a test whose controller shares it. */
  releaseMdns?: boolean
}

export interface BridgeView {
  commissioned: boolean
  controllers: { label: string; vendorId: number }[]
  /** While the owner's window is open: the codes and when it closes. */
  window: { code: string; qr: string; closesAt: string; modules: string[] } | null
}

const nodeLabel = (label: string) => label.slice(0, NODE_LABEL_CHARS)

/** A switch: a bridged on/off plug-in unit. */
const Plug = OnOffPlugInUnitDevice.with(BridgedDeviceBasicInformationServer)

/**
 * A saying (#494): a bridged contact sensor, closed at rest. Matter's contact sensor reads
 * BooleanState `stateValue` true as contact, that is closed, and false as open (Device Library
 * 7.1). If the owner's check finds that a routine never runs on it, ADR-0034's fallback (decision
 * 11, a plug the hub turns on and off) swaps only this device, `sayingState` and `sayingOpen`.
 */
const Sensor = ContactSensorDevice.with(BridgedDeviceBasicInformationServer)
/** A saying's sensor state: open while the Echo should speak, closed at rest. */
const sayingState = (open: boolean) => ({ booleanState: { stateValue: !open } })

export class Bridge {
  readonly #opts: BridgeOptions
  readonly #node: ServerNode
  readonly #aggregator: Endpoint
  readonly #plugs = new Map<string, Endpoint<typeof Plug>>()
  readonly #sensors = new Map<string, Endpoint<typeof Sensor>>()
  #window: { closesAt: Date; cancel: () => void } | null = null
  #stopped = false

  private constructor(opts: BridgeOptions, node: ServerNode, aggregator: Endpoint) {
    this.#opts = opts
    this.#node = node
    this.#aggregator = aggregator
  }

  /** Starts the node on the port. A port in use throws a `PortInUseError`. */
  static async start(opts: BridgeOptions): Promise<Bridge> {
    logMatterTo(opts.log)
    const env = Environment.default
    // IPv6 only for mDNS too: no IPv4 multicast socket, no A records in the advert.
    env.vars.set('mdns.ipv4', false)
    // Pinned (decision 9): matter.js's mDNS on that adapter only, and the network binds every
    // socket to it. Unpinned, the variable is cleared: matter.js reads unset as every adapter,
    // and its type has no "unset".
    const pin = opts.pin ?? null
    const setVar = env.vars.set.bind(env.vars) as (name: string, value: string | undefined) => void
    setVar('mdns.networkInterface', pin?.name)
    // matter.js's mDNS service outlives a node: one kept from a start with another pin goes.
    const kept = env.maybeGet(MdnsService)
    if (kept !== undefined && kept.limitedToNetInterface !== pin?.name) {
      await env.close(MdnsService)
    }
    env.set(
      Network,
      new OnLinkNetwork({
        pin,
        ...(opts.adapters === undefined ? {} : { adapters: opts.adapters }),
        ...(opts.socket === undefined ? {} : { socket: opts.socket }),
      }),
    )
    installSecretsStorage()
    homeFor(NODE_ID, { secrets: opts.secrets, log: opts.log })
    const port = opts.port ?? MATTER_PORT
    let node: ServerNode
    try {
      node = await ServerNode.create(ServerNode.RootEndpoint.with(QuietCommissioningServer), {
        id: NODE_ID,
        // IPv6 only, UDP only: nothing listens on IPv4 or TCP. Pinned, on the adapter's
        // link-local address only.
        network: {
          port,
          ipv4: false,
          ...(pin === null ? {} : { listeningAddressIpv6: pin.address }),
        },
        // No window by itself: the owner's "Pair" opens one (condition 4).
        commissioning: { enabled: false },
        productDescription: { name: PRODUCT, deviceType: AggregatorEndpoint.deviceType },
        basicInformation: {
          vendorName: PRODUCT,
          vendorId: VendorId(0xfff1),
          productName: PRODUCT,
          productLabel: PRODUCT,
          productId: 0x8000,
          nodeLabel: PRODUCT,
        },
        operationalCredentials: { supportedFabrics: MAX_CONTROLLERS },
      })
    } catch (err) {
      // Nothing of a failed start stays, matter.js's mDNS service with its adapter included.
      if (opts.releaseMdns !== false) {
        try {
          await env.close(MdnsService)
        } catch {
          // The start's own error is the one to report.
        }
      }
      logMatterTo(null)
      throw err
    }
    const aggregator = new Endpoint(AggregatorEndpoint, { id: 'aggregator' })
    const bridge = new Bridge(opts, node, aggregator)
    try {
      await node.add(aggregator)
      for (const row of opts.switches) await bridge.addSwitch(row)
      // Each set closed as it's added, before the node goes online (decision 2 of #494).
      for (const row of opts.sayings ?? []) await bridge.addSaying(row)
      bridge.#watch()
      await node.start()
      // The table is the truth: matter.js's saved state wins over the values passed in, so a
      // change made while the bridge was down is applied now (as the hub's, so no event).
      for (const row of opts.switches) await bridge.setSwitch(row.id, row.on)
    } catch (err) {
      await bridge.stop().catch(() => undefined)
      if (
        (err as { code?: unknown } | null)?.code === 'EADDRINUSE' ||
        (err instanceof Error &&
          (err.name === 'AddressInUseError' || /EADDRINUSE|already in use/.test(err.message)))
      ) {
        throw new PortInUseError(port)
      }
      throw err
    }
    return bridge
  }

  /** The port Matter listens on (the ephemeral one in tests). */
  get port(): number {
    return this.#node.state.network.operationalPort
  }

  #watch(): void {
    const { commissioning, administratorCommissioning } = this.#node.events
    commissioning.fabricsChanged.on((_index, action) => {
      if (action === 'added') this.#opts.onWatch('paired')
      this.#opts.onChange()
    })
    commissioning.commissioned.on(() => {
      this.#closeWindow()
    })
    // A window a controller opens (multi-admin) changes this attribute; the hub's own never does.
    administratorCommissioning.windowStatus$Changed.on((status) => {
      if (status !== NOT_OPEN) this.#opts.onWatch('window')
      this.#opts.onChange()
    })
  }

  /** The bridge as the widget shows it. Codes only while the owner's window is open. */
  view(): BridgeView {
    const state = this.#node.state.commissioning
    const controllers = Object.values(state.fabrics).map((f) => ({
      label: f.label.slice(0, 32),
      vendorId: Number(f.rootVendorId),
    }))
    const open = this.#window !== null && this.windowOpen()
    const codes = open ? state.pairingCodes : null
    return {
      commissioned: state.commissioned,
      controllers,
      window:
        codes === null || this.#window === null
          ? null
          : {
              code: codes.manualPairingCode,
              qr: codes.qrPairingCode,
              closesAt: this.#window.closesAt.toISOString(),
              modules: qrModules(codes.qrPairingCode),
            },
    }
  }

  /** Whether any pairing window is open, whoever opened it. */
  windowOpen(): boolean {
    return this.#node.env.get(DeviceCommissioner).windowStatus !== NOT_OPEN
  }

  /** Opens the owner's pairing window for WINDOW_MS, with a hub timer that ends it. */
  async openWindow(): Promise<void> {
    this.#window?.cancel()
    await this.#node.env
      .get(DeviceCommissioner)
      .allowBasicCommissioning({ timeout: Minutes(WINDOW_MS / 60_000) })
    const after = this.#opts.after ?? defaultAfter
    const now = this.#opts.now?.() ?? new Date()
    this.#window = {
      closesAt: new Date(now.getTime() + WINDOW_MS),
      cancel: after(WINDOW_MS, () => {
        this.closeWindow().catch((err: unknown) => {
          const error = err instanceof Error ? err.name : typeof err
          this.#opts.log.warn({ error }, 'echo pairing window not closed')
        })
      }),
    }
    this.#opts.onChange()
  }

  /** Ends any window still open, whoever opened it. */
  async closeWindow(): Promise<void> {
    this.#closeWindow()
    if (this.#stopped) return
    await this.#node.env.get(DeviceCommissioner).endCommissioning()
    this.#opts.onChange()
  }

  #closeWindow(): void {
    this.#window?.cancel()
    this.#window = null
  }

  /** Adds a switch's bridged plug, without a restart. */
  async addSwitch(row: SwitchRow): Promise<void> {
    const plug = new Endpoint(Plug, {
      id: row.id,
      onOff: { onOff: row.on },
      bridgedDeviceBasicInformation: {
        nodeLabel: nodeLabel(row.label),
        productName: 'Switch',
        uniqueId: row.id,
        reachable: true,
      },
    })
    await this.#aggregator.add(plug)
    // Only a paired controller's change reaches the hub; the hub's own (an offline context) and a
    // label written inside Matter never do.
    plug.events.onOff.onOff$Changed.on((on, _old, context) => {
      if ((context as { fabric?: unknown } | undefined)?.fabric !== undefined) {
        this.#opts.onSwitched(row.id, on)
      }
    })
    this.#plugs.set(row.id, plug)
  }

  /** Removes a switch's bridged plug, without a restart. */
  async removeSwitch(id: string): Promise<void> {
    const plug = this.#plugs.get(id)
    if (plug === undefined) return
    this.#plugs.delete(id)
    await plug.delete()
  }

  /** Sets a switch's plug from the hub, so the controller's app shows it; no `onSwitched`. */
  async setSwitch(id: string, on: boolean): Promise<void> {
    await this.#plugs.get(id)?.set({ onOff: { onOff: on } })
  }

  /** Whether the plug is on, as a controller reads it. */
  plugOn(id: string): boolean | undefined {
    return this.#plugs.get(id)?.state.onOff.onOff
  }

  /**
   * Adds a saying's bridged contact sensor, without a restart, and sets it closed. matter.js
   * saves no BooleanState, so a crash inside the 5 seconds leaves nothing open to restore; the
   * set keeps that true for a fallback device whose state matter.js does save (a plug's on/off).
   */
  async addSaying(row: SayingRow): Promise<void> {
    const sensor = new Endpoint(Sensor, {
      id: row.id,
      ...sayingState(false),
      bridgedDeviceBasicInformation: {
        nodeLabel: nodeLabel(row.label),
        productName: 'Saying',
        uniqueId: row.id,
        reachable: true,
      },
    })
    await this.#aggregator.add(sensor)
    this.#sensors.set(row.id, sensor)
    await sensor.set(sayingState(false))
  }

  /**
   * Removes a saying's sensor, without a restart: closed first, and still tracked (so the stop
   * closes it) when the delete fails.
   */
  async removeSaying(id: string): Promise<void> {
    const sensor = this.#sensors.get(id)
    if (sensor === undefined) return
    await sensor.set(sayingState(false)).catch(() => undefined)
    await sensor.delete()
    this.#sensors.delete(id)
  }

  /** Opens or closes a saying's sensor; one the bridge doesn't have throws. */
  async setSaying(id: string, open: boolean): Promise<void> {
    const sensor = this.#sensors.get(id)
    if (sensor === undefined) throw new Error('no such saying on the bridge')
    await sensor.set(sayingState(open))
  }

  /** Whether the saying's sensor is open, as a controller reads it (tests). */
  sayingOpen(id: string): boolean | undefined {
    const closed = this.#sensors.get(id)?.state.booleanState.stateValue
    return closed === undefined ? undefined : !closed
  }

  /**
   * Closes the node and its storage (the last state write lands), then matter.js's mDNS service,
   * which belongs to the process: nothing listens on the port or 5353 afterwards.
   */
  async stop(): Promise<void> {
    if (this.#stopped) return
    this.#stopped = true
    this.#closeWindow()
    // Every saying closed first, so the last state written has none open (decision 4 of #494).
    for (const sensor of this.#sensors.values()) {
      await sensor.set(sayingState(false)).catch(() => undefined)
    }
    try {
      await this.#node.close()
    } finally {
      // The last state write lands even when the node's close threw.
      await openDrivers.get(NODE_ID)?.flush()
      openDrivers.delete(NODE_ID)
      if (this.#opts.releaseMdns !== false) await Environment.default.close(MdnsService)
      logMatterTo(null)
    }
  }
}

/** The bridge couldn't bind its port: the portal reports failing with this message. */
export class PortInUseError extends Error {
  override name = 'PortInUseError'
  constructor(port: number) {
    super(`Port ${String(port)} is in use.`)
  }
}

const defaultAfter = (ms: number, run: () => void): (() => void) => {
  const timer = setTimeout(run, ms)
  return () => {
    clearTimeout(timer)
  }
}

/**
 * The QR code's modules, from matter.js's own encoder (version 1, 21 by 21): its text form draws
 * two rows per line in half blocks, a filled half being a light module. Each row here is 21
 * characters, "1" for a dark module, so the widget can draw it as SVG.
 */
export function qrModules(payload: string): string[] {
  const lines = QrCode.get(payload)
    .split('\n')
    .filter((l) => l.length > 0)
    .slice(1, -1)
    .map((l) => l.split('').slice(1, -1))
  const light: Record<string, readonly [boolean, boolean]> = {
    '\u2588': [true, true],
    '\u2580': [true, false],
    '\u2584': [false, true],
    '\u2800': [false, false],
  }
  const rows: string[] = []
  for (const cells of lines) {
    const pairs = cells.map((c) => light[c] ?? [false, false])
    rows.push(pairs.map(([top]) => (top ? '0' : '1')).join(''))
    rows.push(pairs.map(([, bottom]) => (bottom ? '0' : '1')).join(''))
  }
  return rows.slice(0, 21)
}
