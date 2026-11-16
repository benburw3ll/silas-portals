// Spike for #492 (kept on spike/492-matter-bridge, never merged). Proves on the hub machine that
// Node 26 runs matter.js, that a bridge with one plug-in unit and one contact sensor starts on
// UDP 5540, that matter.js's own controller commissions it over loopback, switches the plug and
// sees the sensor flip, that the commissioning state kept in a ctx.secrets map survives a
// restart without re-pairing, and that nothing listens on 5540 or 5353 after stop.
//
// It never prints the passcode, the discriminator, a pairing code or a fabric id: the report
// counts where they appear instead. Synthetic names only.
import './matter-env.ts'

import {
  ControllerBehavior,
  Environment,
  LogDestination,
  Logger,
  LogLevel,
  Seconds,
  ServerNode,
  version,
} from '@matter/main'
import { DeviceCommissioner, MdnsService } from '@matter/main/protocol'
import type { PluginSecrets } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { execFileSync } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { release } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BRIDGE_ID, STATE_SECRET, startBridge } from './bridge.ts'
import { homeFor, installSecretsStorage, openDrivers } from './secrets-storage.ts'

const report: string[] = []
const say = (line: string) => {
  report.push(line)
  console.log(`SPIKE | ${line}`)
}

// Every matter.js log line at every level, kept in memory and scanned; the console gets warnings.
const logs: string[] = []
/** "facility/LEVEL" of each line in `logs`. */
const origins: string[] = []
Logger.destinations.default.level = LogLevel.WARN
Logger.destinations.capture = LogDestination({
  name: 'capture',
  level: LogLevel.DEBUG,
  write: (text: string, message: { facility: string; level: LogLevel }) => {
    logs.push(text)
    origins.push(`${message.facility}/${LogLevel[message.level] ?? String(message.level)}`)
  },
})

/** Where a value shows up in the captured log, by facility and level; never the line itself. */
function whereIn(from: number, to: number, needle: string): string {
  const hits = new Map<string, number>()
  for (let i = from; i < to; i++) {
    if (needle.length > 0 && logs[i]!.includes(needle)) {
      hits.set(origins[i]!, (hits.get(origins[i]!) ?? 0) + 1)
    }
  }
  return hits.size === 0 ? '0' : [...hits].map(([o, n]) => `${String(n)} in ${o}`).join(', ')
}

/** A passcode matter.js accepts, made at run time (never committed). */
function makePasscode(): number {
  const forbidden = new Set([
    0, 11111111, 22222222, 33333333, 44444444, 55555555, 66666666, 77777777, 88888888, 99999999,
    12345678, 87654321,
  ])
  for (;;) {
    const n = randomInt(1, 99_999_999)
    if (!forbidden.has(n)) return n
  }
}

async function waitFor(what: string, test: () => boolean, ms = 30_000): Promise<number> {
  const start = Date.now()
  while (!test()) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 50))
  }
  return Date.now() - start
}

/** This process's UDP sockets on 5540 and 5353, as netstat shows them. */
function ourUdp(): string[] {
  const pid = String(process.pid)
  const out = ['UDP', 'UDPv6'].flatMap((p) =>
    execFileSync('netstat', ['-ano', '-p', p], { encoding: 'utf8' }).split(/\r?\n/),
  )
  return out
    .map((l) => l.trim().replace(/\s+/g, ' '))
    .filter((l) => l.endsWith(` ${pid}`) && /:(5540|5353) /.test(l))
}

/** Every TCP port this process listens on (matter.js's TCP transport is off by default). */
function ourTcpListeners(): string[] {
  const pid = String(process.pid)
  return ['TCP', 'TCPv6']
    .flatMap((p) => execFileSync('netstat', ['-ano', '-p', p], { encoding: 'utf8' }).split(/\r?\n/))
    .map((l) => l.trim().replace(/\s+/g, ' '))
    .filter((l) => l.endsWith(` ${pid}`) && l.includes('LISTENING'))
}

/** Keeps the kind of each address, never the address itself. */
function addressKinds(addresses: readonly { ip?: string; port?: number }[] | undefined): string {
  return (addresses ?? [])
    .map((a) => {
      const ip = a.ip ?? ''
      const kind =
        ip === '::1' || ip.startsWith('127.')
          ? 'loopback'
          : ip.startsWith('fe80')
            ? 'IPv6 link-local'
            : ip.includes(':')
              ? 'IPv6 other'
              : 'IPv4'
      return `${kind}:${String(a.port)}`
    })
    .join(', ')
}

/** The bridge's own commissioning window, by name. */
function windowOf(node: ServerNode): string {
  const status = node.env.get(DeviceCommissioner).windowStatus as number
  // Matter's CommissioningWindowStatusEnum (AdministratorCommissioning cluster).
  return ['WindowNotOpen', 'EnhancedWindowOpen', 'BasicWindowOpen'][status] ?? String(status)
}

function count(haystack: string[], needle: string): number {
  if (needle.length === 0) return 0
  return haystack.reduce((n, line) => n + line.split(needle).length - 1, 0)
}

/** ctx.secrets, with a switch that makes the next write fail. */
function failingSecrets(inner: PluginSecrets) {
  const control = { failNext: false, failed: 0, storedWhenFailed: null as string | null }
  const secrets: PluginSecrets = {
    get: (n) => inner.get(n),
    has: (n) => inner.has(n),
    delete: (n) => inner.delete(n),
    rotate: (n, f) => inner.rotate(n, f),
    set: async (n, v) => {
      if (control.failNext) {
        control.failNext = false
        control.failed++
        // What a reader (or a restart) would find right after the failed write.
        control.storedWhenFailed = await inner.get(n)
        throw new Error('injected write failure')
      }
      await inner.set(n, v)
    },
  }
  return { secrets, control }
}

describe('spike #492: a Matter bridge from the hub', () => {
  it('commissions, switches, flips, restarts without re-pairing and closes its sockets', async () => {
    say(`Node ${process.version} on ${process.platform} ${release()}; @matter/main ${version}`)
    say(
      `process handlers after loading matter.js: SIGINT=${String(process.listenerCount('SIGINT'))} ` +
        `SIGTERM=${String(process.listenerCount('SIGTERM'))} ` +
        `uncaughtExceptionMonitor=${String(process.listenerCount('uncaughtExceptionMonitor'))}`,
    )

    const bridgeHome = fakeContext()
    const { secrets: bridgeSecrets, control } = failingSecrets(bridgeHome.ctx.secrets)
    const controllerHome = fakeContext()
    const passcode = makePasscode()
    const discriminator = randomInt(0, 4096)

    let bridge: Awaited<ReturnType<typeof startBridge>> | undefined
    let controller: ServerNode | undefined
    const secretStrings: string[] = [String(passcode)]
    try {
      bridge = await startBridge({ secrets: bridgeSecrets, passcode, discriminator })
      const { manualPairingCode, qrPairingCode } = bridge.node.state.commissioning.pairingCodes
      secretStrings.push(manualPairingCode, qrPairingCode)
      say(
        `bridge started: root 0, aggregator ${String(bridge.aggregator.number)}, plug ${String(bridge.plug.number)}, ` +
          `contact sensor ${String(bridge.sensor.number)}; commissioned=${String(bridge.node.state.commissioning.commissioned)}; ` +
          `pairing window=${windowOf(bridge.node)}`,
      )
      say(
        `process handlers with the bridge running: SIGINT=${String(process.listenerCount('SIGINT'))} ` +
          `SIGTERM=${String(process.listenerCount('SIGTERM'))} SIGABRT=${String(process.listenerCount('SIGABRT'))} ` +
          `uncaughtExceptionMonitor=${String(process.listenerCount('uncaughtExceptionMonitor'))}`,
      )
      for (const line of ourUdp()) say(`  netstat (running): ${line}`)
      const tcp = ourTcpListeners()
      say(`  TCP ports this process listens on (running): ${tcp.length ? tcp.join(' | ') : 'none'}`)

      const plugChanges: boolean[] = []
      bridge.plug.events.onOff.onOff$Changed.on((on: boolean) => {
        plugChanges.push(on)
      })

      // matter.js's own controller, its fabric kept in another secrets map (the Echo's side).
      installSecretsStorage()
      homeFor('controller', controllerHome.ctx.secrets, 'matter-controller')
      controller = await ServerNode.create(ServerNode.RootEndpoint.with(ControllerBehavior), {
        id: 'controller',
        network: { ipv4: false },
        commissioning: { enabled: false },
        controller: { adminFabricLabel: 'Example controller', ble: false },
      })
      await controller.start()

      // What an unpaired device on the network sees: the commissionable advert.
      try {
        const found = await controller.peers.locate({
          longDiscriminator: discriminator,
          timeout: Seconds(10),
        })
        const c = found.state.commissioning
        say(
          `mDNS advert seen by the controller: deviceName=${JSON.stringify(c.deviceName)} vendorId=${String(c.vendorId)} ` +
            `productId=${String(c.productId)} deviceType=${String(c.deviceType)} commissioningMode=${String(c.commissioningMode)} ` +
            `pairingHint=${String(c.pairingHint)} discriminator=<redacted> addresses=[${addressKinds(c.addresses)}]`,
        )
        await found.delete()
      } catch (error) {
        say(
          `mDNS advert not seen within 10 s (${(error as Error).message}); commissioning by known address`,
        )
      }

      const client = await controller.peers.forDescriptor({
        addresses: [{ type: 'udp', ip: '::1', port: 5540 }],
        D: discriminator,
      })
      let commissionCalls = 0
      const started = Date.now()
      commissionCalls++
      await client.commission({ passcode })
      const fabrics = Object.values(bridge.node.state.commissioning.fabrics)
      for (const f of fabrics) secretStrings.push(String(f.fabricId))
      say(
        `commissioned over [::1]:5540 in ${String(Date.now() - started)} ms; bridge commissioned=${String(bridge.node.state.commissioning.commissioned)}, ` +
          `fabrics on the bridge=${String(fabrics.length)}, peers on the controller=${String(controller.peers.commissioned.length)}`,
      )

      const plugOnClient = client.endpoints.require(bridge.plug.number)
      const sensorOnClient = client.endpoints.require(bridge.sensor.number)
      await plugOnClient.commandsOf('onOff').on!()
      const plugMs = await waitFor(
        'the bridge to see the plug on',
        () => bridge!.plug.state.onOff.onOff,
      )
      say(
        `controller sent On: the bridge's plug is on after ${String(plugMs)} ms (onOff$Changed: ${JSON.stringify(plugChanges)})`,
      )

      await bridge.sensor.set({ booleanState: { stateValue: false } })
      const openMs = await waitFor(
        'the controller to see the sensor open',
        () => sensorOnClient.stateOf('booleanState').stateValue === false,
      )
      await bridge.sensor.set({ booleanState: { stateValue: true } })
      const closedMs = await waitFor(
        'the controller to see the sensor closed',
        () => sensorOnClient.stateOf('booleanState').stateValue === true,
      )
      say(
        `bridge flipped the contact sensor: controller saw open after ${String(openMs)} ms, closed after ${String(closedMs)} ms`,
      )

      // A write to ctx.secrets that fails keeps the last good state, and the next one heals it.
      const driver = openDrivers.get(BRIDGE_ID)!
      await driver.flush()
      say(
        `storage after pairing and the first exchanges: ${String(driver.stats.writes)} ctx.secrets writes, ` +
          `snapshot ${String(driver.stats.bytes)} chars`,
      )
      const writesBeforeToggles = driver.stats.writes
      for (const on of [false, true, false, true]) {
        await plugOnClient.commandsOf('onOff')[on ? 'on' : 'off']!()
        await waitFor('the plug to follow', () => bridge!.plug.state.onOff.onOff === on)
      }
      for (const v of [false, true]) await bridge.sensor.set({ booleanState: { stateValue: v } })
      await driver.flush()
      say(
        `4 plug commands and 2 sensor flips cost ${String(driver.stats.writes - writesBeforeToggles)} more ctx.secrets writes`,
      )
      const before = bridgeHome.secrets.get(STATE_SECRET)!
      control.failNext = true
      await bridge.plug.set({ onOff: { onOff: false } })
      let failedSeen = true
      try {
        await waitFor('the failed write', () => control.failed === 1, 5_000)
      } catch {
        failedSeen = false
        control.failNext = false
      }
      await driver.flush().catch(() => undefined)
      const atFailure = control.storedWhenFailed ?? ''
      const healed = bridgeHome.secrets.get(STATE_SECRET)!
      say(
        `injected one failed ctx.secrets write (seen=${String(failedSeen)}): right after it the stored value was the last good ` +
          `snapshot (unchanged=${String(atFailure === before)}, parses=${String(atFailure !== '' && JSON.parse(atFailure) !== null)}); ` +
          `the retry then stored the new one (changed=${String(healed !== before)}, failed writes=${String(driver.stats.failedWrites)})`,
      )
      await bridge.plug.set({ onOff: { onOff: true } })
      await driver.flush()
      say(
        `driver totals before the restart: writes=${String(driver.stats.writes)} failed=${String(driver.stats.failedWrites)} ` +
          `snapshot=${String(driver.stats.bytes)} chars`,
      )

      // Restart: a new bridge from the same ctx.secrets map, the controller untouched.
      await bridge.node.close()
      bridge = undefined
      const contexts = Object.keys(JSON.parse(bridgeHome.secrets.get(STATE_SECRET)!) as object)
      const shapes = [...new Set(contexts.map((c) => c.split('.').slice(0, 2).join('.')))]
      say(
        `bridge stopped; ctx.secrets keys: ${JSON.stringify([...bridgeHome.secrets.keys()])}; the snapshot holds ` +
          `${String(contexts.length)} matter.js storage contexts: ${shapes.join(', ')}`,
      )
      bridge = await startBridge({ secrets: bridgeSecrets, passcode, discriminator })
      say(
        `bridge restarted from ctx.secrets: commissioned=${String(bridge.node.state.commissioning.commissioned)}, ` +
          `fabrics=${String(Object.keys(bridge.node.state.commissioning.fabrics).length)}, plug onOff=${String(bridge.plug.state.onOff.onOff)}, ` +
          `pairing window=${windowOf(bridge.node)}`,
      )
      const again = Date.now()
      await plugOnClient.commandsOf('onOff').off!()
      const offMs = await waitFor(
        'the restarted bridge to see the plug off',
        () => !bridge!.plug.state.onOff.onOff,
        60_000,
      )
      say(
        `controller sent Off after the restart: the bridge saw it ${String(Date.now() - again)} ms later (wait ${String(offMs)} ms); ` +
          `commission() calls=${String(commissionCalls)}, peers on the controller=${String(controller.peers.commissioned.length)}`,
      )
      expect(bridge.node.state.commissioning.commissioned).toBe(true)
      expect(controller.peers.commissioned.length).toBe(1)
    } finally {
      await bridge?.node.close()
      await controller?.close()
    }
    const afterNodes = ourUdp()
    say(
      `after both nodes closed: ${String(afterNodes.length)} UDP socket(s) of this process on 5540 or 5353` +
        `${afterNodes.length ? `: ${afterNodes.join(' | ')}` : ''}`,
    )
    const logsBefore = logs.length

    // Control: an empty secrets map starts uncommissioned, and matter.js's own CommissioningServer
    // (not the quiet one) writes the passcode to its log.
    const emptyHome = fakeContext()
    const controlPasscode = makePasscode()
    const fresh = await startBridge({
      secrets: emptyHome.ctx.secrets,
      passcode: controlPasscode,
      discriminator: randomInt(0, 4096),
      quiet: false,
    })
    const freshCommissioned = fresh.node.state.commissioning.commissioned
    await fresh.node.close()
    say(
      `control: a bridge on an empty ctx.secrets map starts commissioned=${String(freshCommissioned)}; with matter.js's default ` +
        `CommissioningServer the passcode is in its log: ${whereIn(logsBefore, logs.length, String(controlPasscode))}`,
    )

    // mDNS is an environment service matter.js shares between nodes; close it in case one held it.
    await Environment.default.close(MdnsService)
    const after = ourUdp()
    say(
      `after stop: ${String(after.length)} UDP socket(s) of this process on 5540 or 5353${after.length ? `: ${after.join(' | ')}` : ''}`,
    )

    say(
      `matter.js log scan (${String(logsBefore)} lines at all levels, quiet bridge and the controller): ` +
        `passcode ${whereIn(0, logsBefore, secretStrings[0]!)}; manual code ${whereIn(0, logsBefore, secretStrings[1]!)}; ` +
        `QR payload ${whereIn(0, logsBefore, secretStrings[2]!)}; fabric id ${secretStrings
          .slice(3)
          .map((s) => whereIn(0, logsBefore, s))
          .join('; ')}`,
    )
    expect(count(logs.slice(0, logsBefore), secretStrings[1]!)).toBe(0)

    writeFileSync(join(import.meta.dirname, 'spike-output.txt'), `${report.join('\n')}\n`)
    expect(after).toEqual([])
  })
})
