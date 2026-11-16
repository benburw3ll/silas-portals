// Spike for #492: one Matter bridge (an aggregator on endpoint 1) with one bridged on/off plug-in
// unit (a switch) and one bridged contact sensor (a saying), its state kept in ctx.secrets.
// Names and ids are invented. Import "./matter-env.ts" before this module.
import { CommissioningServer, Endpoint, Environment, ServerNode, VendorId } from '@matter/main'
import { BridgedDeviceBasicInformationServer } from '@matter/main/behaviors/bridged-device-basic-information'
import { ContactSensorDevice } from '@matter/main/devices/contact-sensor'
import { OnOffPlugInUnitDevice } from '@matter/main/devices/on-off-plug-in-unit'
import { AggregatorEndpoint } from '@matter/main/endpoints/aggregator'
import type { PluginSecrets } from '@silas/sdk'
import { homeFor, installSecretsStorage } from './secrets-storage.ts'

/** matter.js logs the passcode, the manual code and the QR at "notice" by default; never here. */
export class QuietCommissioningServer extends CommissioningServer {
  override initiateCommissioning(): void {
    // The hub shows the pairing code and QR; nothing writes them to a log.
  }
}

export interface BridgeOptions {
  secrets: PluginSecrets
  passcode: number
  discriminator: number
  /**
   * The address the operational UDP socket binds: every IPv6 address by default. On Windows,
   * matter.js's mDNS cannot run on the loopback adapter (it has no fe80:: address), so the
   * operational advert names the LAN adapter's addresses and a bridge bound to ::1 alone is
   * never reached after pairing.
   */
  listen?: string
  /** False puts matter.js's own CommissioningServer back (the spike's log check). */
  quiet?: boolean
}

export const BRIDGE_ID = 'echo-bridge'
export const STATE_SECRET = 'matter-state'

export async function startBridge(opts: BridgeOptions) {
  // IPv6 only for mDNS too: no IPv4 multicast socket, no A records in the advert.
  Environment.default.vars.set('mdns.ipv4', false)
  installSecretsStorage()
  homeFor(BRIDGE_ID, opts.secrets, STATE_SECRET)
  const root =
    opts.quiet === false
      ? ServerNode.RootEndpoint
      : ServerNode.RootEndpoint.with(QuietCommissioningServer)
  const node = await ServerNode.create(root, {
    id: BRIDGE_ID,
    // IPv6 only: Matter's operational transport; nothing listens on IPv4.
    network: {
      port: 5540,
      ...(opts.listen === undefined ? {} : { listeningAddressIpv6: opts.listen }),
      ipv4: false,
    },
    commissioning: { passcode: opts.passcode, discriminator: opts.discriminator },
    productDescription: { name: 'Example Bridge', deviceType: AggregatorEndpoint.deviceType },
    basicInformation: {
      vendorName: 'Example Vendor',
      vendorId: VendorId(0xfff1),
      productName: 'Example Bridge',
      productLabel: 'Example Bridge',
      productId: 0x8000,
      nodeLabel: 'Example Bridge',
      serialNumber: 'example-serial-0001',
      uniqueId: 'example-unique-0001',
    },
  })

  const aggregator = new Endpoint(AggregatorEndpoint, { id: 'aggregator' })
  await node.add(aggregator)

  const plug = new Endpoint(OnOffPlugInUnitDevice.with(BridgedDeviceBasicInformationServer), {
    id: 'switch-zorbulon',
    bridgedDeviceBasicInformation: {
      nodeLabel: 'Zorbulon switch',
      productName: 'Example switch',
      uniqueId: 'switch-zorbulon',
      reachable: true,
    },
  })
  await aggregator.add(plug)

  const sensor = new Endpoint(ContactSensorDevice.with(BridgedDeviceBasicInformationServer), {
    id: 'saying-zorbulon',
    bridgedDeviceBasicInformation: {
      nodeLabel: 'Zorbulon saying',
      productName: 'Example saying',
      uniqueId: 'saying-zorbulon',
      reachable: true,
    },
    // BooleanState on a contact sensor: true is "closed" (contact), false is "open".
    booleanState: { stateValue: true },
  })
  await aggregator.add(sensor)

  await node.start()
  return { node, aggregator, plug, sensor }
}
