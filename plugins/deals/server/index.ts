// Deals on the server (server lane): its actions, jobs, alerts and commands, wired to the modules.
import { definePlugin, READY } from '@silas/sdk'
import { cheaperFound, huntDone, purchaseNoted, updated } from '../contract.ts'
import { manifest } from '../manifest.ts'

export default definePlugin({
  manifest,
  knows: { dailyLine: () => Promise.resolve(null) },
  status: () => READY,
  actions: [],
  events: [updated, huntDone, cheaperFound, purchaseNoted],
  migrations: new URL('../migrations/', import.meta.url),
})
