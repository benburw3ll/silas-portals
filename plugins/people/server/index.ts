// People on the server: its actions, events and Telegram command. Everything comes from ctx:
// ctx.now(), ctx.owner(), ctx.dayOf(), ctx.emit(), ctx.db and ctx.log. No AI anywhere in this
// portal. Logs hold ids and counts, never a name, a how-met or a note.
import { definePlugin, READY, type PortalStatus } from '@silas/sdk'
import { added, noted, updated } from '../contract.ts'
import { manifest } from '../manifest.ts'

/** Nothing to connect: the portal is ready on an empty home (#206). */
const portalStatus = (): PortalStatus => READY

export default definePlugin({
  manifest,
  knows: { dailyLine: () => null },
  status: portalStatus,
  actions: [],
  events: [updated, added, noted],
  migrations: new URL('../migrations/', import.meta.url),
})
