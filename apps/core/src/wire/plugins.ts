// The portals' wiring (#1154): which of them run in this home, the host that runs them, the daily
// summary it is asked for, the jobs (theirs and core's own) and the delivery of their events.
// The registry is needed first, for the migrations, and the host only once the alerts and the
// inbox exist, so wirePlugins() returns its later steps for core.ts to call in their place. A
// new job, or a new thing the host hands a portal's code (ctx), is wired here.
import { ownerOf, type PluginDef, type PluginMemory } from '@silas/sdk'
import type { AiService } from '../ai/service.ts'
import { alertsJob, type AlertService } from '../alerts/service.ts'
import type { WeeklyBrief } from '../coach/brief.ts'
import type { MayTrust } from '../coach/trust.ts'
import type { Notices } from '../notices/service.ts'
import type { CoreBase } from '../core.ts'
import { DailySummary } from '../daily/summary.ts'
import { Delivery } from '../events/delivery.ts'
import { coreJobs } from '../jobs/core-jobs.ts'
import { Scheduler } from '../jobs/scheduler.ts'
import { memoryOn, wantsOf } from '../masters/masters.ts'
import type { NudgeEngine } from '../nudges/engine.ts'
import { CallAudit } from '../plugins/audit.ts'
import { BlobService } from '../plugins/blobs.ts'
import { ExportService } from '../plugins/exports.ts'
import { readPortalFolders } from '../plugins/folders.ts'
import { PluginHost, type ActionSource } from '../plugins/host.ts'
import { LoopbackService, openInBrowser } from '../plugins/loopback.ts'
import { WIDGET_IDS } from '../plugins/plugins.gen.ts'
import { listensTargets, PluginRegistry, usesTargets } from '../plugins/registry.ts'
import { PortalSwitches, watchSwitches } from '../plugins/switches.ts'
import type { ProposalService } from '../proposals/service.ts'
import { aliveJob } from '../telegram/back.ts'
import { TimelineBackfill } from '../timeline/backfill.ts'
import { Timeline } from '../timeline/timeline.ts'
import type { Engines } from './automations.ts'
import type { Stores } from './storage.ts'

/** What the host is built from, besides what wirePlugins() already has. */
export interface HostDeps {
  stores: Pick<Stores, 'profile' | 'secrets' | 'masters' | 'timeZone' | 'consent'>
  ai: AiService
  alerts: AlertService
  proposals: Pick<ProposalService, 'propose'>
  /** ctx.memory (#151): a portal's own facts, read-only. */
  memory: (portal: string) => PluginMemory
  /** ctx.nudges (#525): the one engine, made after the host, read when a portal starts a nudge. */
  nudges: () => Pick<NudgeEngine, 'startRun' | 'switchedOn' | 'endRun'> | undefined
  /** Whether an automation's OK holds now (ADR-0082), from the engine made after the host. */
  automationOk: (id: string, run: string | undefined) => Promise<boolean>
  /** The actions that are no portal's, in this order: Silas's own, then the owner's lock rules. */
  extraActions: readonly ActionSource[]
}

/** What the jobs run on: every part a core job ticks, trims or asks. */
export interface JobsDeps {
  host: PluginHost
  daily: DailySummary
  /** The timeline (#105): its events past 400 days go with core's prune. */
  timeline: Pick<Timeline, 'trim'>
  stores: Pick<Stores, 'timeZone' | 'masterKey' | 'logs'>
  engines: Pick<Engines, 'automations' | 'nudges' | 'quiet'>
  proposals: ProposalService
  trust: MayTrust
  alerts: AlertService
  /** What Silas notices (ADR-0095), looked for nightly by core.notices. */
  notices: Pick<Notices, 'run'>
  /** The weekly report (#147), ticked every minute by core.coach. */
  coach: WeeklyBrief
}

export interface PluginsWiring {
  /** Every compiled-in portal, on or off. */
  compiled: readonly PluginDef[]
  /** Which portals are on in this home (#201). */
  switches: PortalSwitches
  /** The portals the home's own switch turned on: only their services start (ADR-0034). */
  switchedOn: ReadonlySet<string>
  /** The portals that run in this core, with the off ones known beside them. */
  registry: PluginRegistry
  /** The running portals' ids. */
  pluginIds: string[]
  /** Where portals' and automations' calls are audited (#157). */
  audit: CallAudit
  /** The portals with a widget UI. */
  widgets: ReadonlySet<string>
  /**
   * The host, the daily summary it is asked for, the shared timeline (#105) it hands portals and
   * the timeline's backfill, which core.ts starts once core is up.
   */
  host: (deps: HostDeps) => HostWiring
  /** The scheduler, with core's own jobs and then the portals' added to it. */
  jobs: (deps: JobsDeps) => Promise<Scheduler>
  /** Logs what loaded, then starts the delivery of events to the portals' listeners. */
  deliver: (host: PluginHost) => Delivery
  /** Logs each `listens` and `uses` target that doesn't run in this core. */
  warnAbsent: () => void
  /** Once core listens: a portal switched on or off asks for a restart. Returns the stop. */
  watch: () => () => void
}

export interface HostWiring {
  host: PluginHost
  daily: DailySummary
  timeline: Timeline
  backfill: TimelineBackfill
}

/**
 * Reads the home's switches and builds the registry of the portals that are on. Only they run
 * (#201). An off one's migrations wait too: its tables stay as they are until it's switched on,
 * and that start migrates them.
 */
export async function wirePlugins(
  base: CoreBase,
  compiled: readonly PluginDef[],
): Promise<PluginsWiring> {
  const { config, opts, db, log } = base
  const switches = new PortalSwitches(db, compiled, config.devPlugins)
  // Read once: the registry and the services (ADR-0034) follow the same switches.
  const states = await switches.list()
  const onIds = new Set(states.filter((s) => s.on).map((s) => s.id))
  const on = compiled.filter((p) => onIds.has(p.manifest.id))
  // A service starts only for a portal the home's own switch turned on, never one
  // SILAS_DEV_PLUGINS alone did.
  const switchedOn = new Set(states.filter((s) => s.chosen === true).map((s) => s.id))
  const registry = new PluginRegistry(
    on,
    compiled.filter((p) => !on.includes(p)),
  )
  const pluginIds = registry.plugins.map((p) => p.manifest.id)
  const audit = new CallAudit(db)
  const parts = { compiled, registry, pluginIds, audit }
  return {
    ...parts,
    switches,
    switchedOn,
    widgets: opts.widgets ?? WIDGET_IDS,
    host: (deps) => wireHost(base, parts, deps),
    jobs: (deps) => wireJobs(base, parts, deps),
    deliver: (host) => deliver(base, parts, host),
    warnAbsent: () => {
      warnAbsent(base, parts)
    },
    watch: () =>
      // A switch changed while core runs (the hub, the CLI): restart, so every door and the
      // shell's widget windows follow it.
      watchSwitches({
        switches,
        running: new Set(pluginIds),
        everyMs: opts.switchWatch?.everyMs ?? 1_000,
        settleMs: opts.switchWatch?.settleMs ?? config.switchSettleMs,
        log,
        onChange: () => {
          log.info({}, 'portals switched on or off: core restarts to apply them')
          opts.onRestart?.('portals switched')
        },
      }),
  }
}

type Parts = Pick<PluginsWiring, 'compiled' | 'registry' | 'pluginIds' | 'audit'>

function wireHost(base: CoreBase, { registry, audit }: Parts, deps: HostDeps): HostWiring {
  const { config, opts, paths, db, log, bus } = base
  const { profile, secrets, masters, timeZone, consent } = deps.stores
  // The shared timeline (#105): each portal's own rows through ctx.timeline, core's reads across.
  const timeline = new Timeline({ db, log, plugins: () => registry.plugins })
  const host = new PluginHost(registry, {
    bus,
    log,
    ai: deps.ai,
    profile: () => profile.get(),
    home: config.home,
    db: db.plugins,
    exports: new ExportService({
      folders: () => profile.exportFolders(),
      portalFolder: async (id) => (await readPortalFolders(db))[id] ?? null,
      log,
      // A portal with a class the owner keeps from the export folders writes nothing (#112).
      consent,
    }),
    secrets,
    blobs: new BlobService({ dir: paths.blobs, log }),
    loopback: new LoopbackService({ log, open: opts.openUrl ?? openInBrowser }),
    alerts: deps.alerts,
    proposals: deps.proposals,
    memory: deps.memory,
    nudges: deps.nudges,
    timeline,
    extraActions: deps.extraActions,
    audit,
    automationOk: deps.automationOk,
    // Read afresh for each call, like the assistant does per message (ADR-0025).
    // Core's action a portal names (ADR-0037) reads it from that portal's master.
    ownerMay: async (action, portal) => {
      await masters.refresh()
      return masters.values(portal ?? ownerOf(action)).may[action]
    },
    // A portal's own wants (#683), read afresh like `may`, so the hub's change shows next call.
    ownerWants: async (portal) => {
      await masters.refresh()
      const master = registry.plugins.find((p) => p.manifest.id === portal)?.manifest.master
      return wantsOf(master, masters.values(portal))
    },
    // A portal's memory switch (#150), read afresh: it suggests facts only while it is on.
    memoryOn: async (portal) => {
      await masters.refresh()
      const master = registry.plugins.find((p) => p.manifest.id === portal)?.manifest.master
      return memoryOn(master, masters.values(portal))
    },
  })
  // A line goes to the model only while the owner's consent lets its class go (#112).
  const daily = new DailySummary({ db, host, log, timeZone, bus, consent })
  const backfill = new TimelineBackfill({ db, host, timeline, log })
  return { host, daily, timeline, backfill }
}

async function wireJobs(
  base: CoreBase,
  { pluginIds, audit }: Parts,
  deps: JobsDeps,
): Promise<Scheduler> {
  const { paths, db, log, scrubber } = base
  const { host, daily, timeline, proposals, trust, alerts, notices, coach } = deps
  const { automations, nudges, quiet } = deps.engines
  const scheduler = new Scheduler({ db, log, scrubber, timeZone: deps.stores.timeZone })
  const own = [
    ...coreJobs({
      db,
      paths,
      key: deps.stores.masterKey,
      log,
      daily,
      audit,
      timeline,
      automations,
      logs: deps.stores.logs,
      proposals,
      nudges,
      trust,
      quiet,
      notices,
      coach,
    }),
    aliveJob({ db, plugins: pluginIds }),
    alertsJob(alerts),
  ]
  for (const job of [...own, ...host.jobs()]) await scheduler.add(job)
  return scheduler
}

function deliver(
  base: CoreBase,
  { compiled, registry, pluginIds }: Parts,
  host: PluginHost,
): Delivery {
  const { log, bus } = base
  log.info(
    {
      plugins: pluginIds,
      off: compiled.map((p) => p.manifest.id).filter((id) => !pluginIds.includes(id)),
      actions: registry.actions.length,
      jobs: registry.jobs.length,
    },
    'plugins loaded',
  )
  // Listeners get other portals' events after emit returns (ADR-0026, #156).
  const delivery = new Delivery({
    bus,
    log,
    retained: (topic) => registry.event(topic)?.retain ?? false,
  })
  for (const listener of host.listeners()) delivery.subscribe(listener)
  return delivery
}

function warnAbsent({ log }: CoreBase, { compiled, registry }: Parts): void {
  // A `listens` target that doesn't run here is logged once; core still starts.
  const known = listensTargets(compiled)
  for (const { plugin, topic, problem } of listensTargets(registry.plugins)) {
    if (problem === 'alias') continue // resolved; `pnpm check` warns about it
    const unknown = known.some((t) => t.topic === topic && t.problem === 'unknown')
    log.warn(
      { plugin, topic },
      unknown ? 'listens to an unknown event' : 'listens to an off portal',
    )
  }
  // A `uses` target that doesn't run here is logged once; a call to it answers `portal_off`.
  const knownUses = usesTargets(compiled)
  for (const { plugin, action, problem } of usesTargets(registry.plugins)) {
    if (problem === 'alias') continue // resolved; `pnpm check` warns about it
    const unknown = knownUses.some((t) => t.action === action && t.problem === 'unknown')
    log.warn({ plugin, action }, unknown ? 'uses an unknown action' : 'uses an off portal')
  }
}
