// Spike for #492: the owner's pairing check before the portal exists. Starts the spike's bridge
// on the home network (every IPv6 adapter, UDP 5540 and mDNS) with matter.js's own
// CommissioningServer, which prints the QR and the manual code in this terminal only. Press Enter
// to flip the contact sensor open, then closed 5 seconds later; plug changes from the Echo are
// printed. Ctrl+C stops it, and nothing is kept: the state lives in memory.
//
//   node plugins/echo/spike/pair.ts      (from the repo root, after pnpm install)
import './matter-env.ts'

import { Logger, LogLevel } from '@matter/main'
import type { PluginSecrets } from '@silas/sdk'
import { createInterface } from 'node:readline'
import { startBridge } from './bridge.ts'

Logger.destinations.default.level = LogLevel.NOTICE

const store = new Map<string, string>()
const secrets: PluginSecrets = {
  get: async (n) => store.get(n) ?? null,
  has: async (n) => store.has(n),
  set: async (n, v) => {
    store.set(n, v)
  },
  delete: async (n) => store.delete(n),
  rotate: async (n, refresh) => {
    const next = await refresh(store.get(n) ?? null)
    store.set(n, next)
    return next
  },
}

const bridge = await startBridge({ secrets, passcode: -1, discriminator: -1, quiet: false })
bridge.plug.events.onOff.onOff$Changed.on((on: boolean) => {
  console.log(`${new Date().toLocaleTimeString()} the plug is ${on ? 'on' : 'off'}`)
})
console.log(
  'Scan the QR above in the Echo companion app. Enter flips the contact sensor; Ctrl+C stops.',
)

const lines = createInterface({ input: process.stdin })
lines.on('line', () => {
  void (async () => {
    await bridge.sensor.set({ booleanState: { stateValue: false } })
    console.log(`${new Date().toLocaleTimeString()} the sensor is open`)
    await new Promise((r) => setTimeout(r, 5_000))
    await bridge.sensor.set({ booleanState: { stateValue: true } })
    console.log(`${new Date().toLocaleTimeString()} the sensor is closed`)
  })()
})
