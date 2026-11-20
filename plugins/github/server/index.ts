// GitHub on the server. A stub with the contract's shape: the server lane replaces it with the
// client, the poll job, the tables, the state, the glance view and the daily line.
import { definePlugin, implement, READY, type PortalStatus } from '@silas/sdk'
import {
  checksFailed,
  pullMerged,
  refresh,
  runnersChanged,
  setSettings,
  status,
  updated,
  type Snapshot,
} from '../contract.ts'
import { manifest } from '../manifest.ts'

const empty = (): Snapshot => ({
  account: null,
  repos: [],
  totals: { open: 0, failing: 0, merged: 0, runnersOnline: 0, runnersTotal: 0, runnersBusy: 0 },
  checkedAt: null,
  error: null,
  callsLeft: null,
  settings: { repos: [] },
})

const portalStatus = (): PortalStatus => READY

export default definePlugin({
  manifest,
  knows: { dailyLine: () => Promise.resolve(null) },
  status: portalStatus,
  actions: [
    implement(status, () => empty()),
    implement(refresh, () => empty()),
    implement(setSettings, () => empty()),
  ],
  events: [updated, checksFailed, pullMerged, runnersChanged],
  migrations: new URL('../migrations/', import.meta.url),
})
