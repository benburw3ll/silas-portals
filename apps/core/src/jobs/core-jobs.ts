// Core's own scheduled jobs.
import { runBackup } from '../backup/run.ts'
import type { DailySummary } from '../daily/summary.ts'
import type { Db } from '../db/client.ts'
import type { Logger } from '../log.ts'
import type { Paths } from '../paths.ts'
import type { CallAudit } from '../plugins/audit.ts'
import type { ScheduledJob } from './scheduler.ts'

export function coreJobs(deps: {
  db: Db
  paths: Pick<Paths, 'blobs' | 'backups'>
  /** The home's master key: every backup file is sealed under a key derived from it. */
  key: Buffer
  log: Logger
  daily: DailySummary
  /** The call audit (#157), trimmed daily; no trim job without it. */
  audit?: CallAudit
  /** The automations engine (#109), ticked every minute; no job without it. */
  automations?: { tick(): Promise<void> }
}): ScheduledJob[] {
  return [
    {
      // Encrypted snapshots to the owner's backup folder, or the data home's backups\ until one
      // is set (ADR-0021): hourly when something changed, plus a daily and a weekly. A run missed
      // while the PC slept or was off runs once at the next start.
      name: 'core.backup',
      description:
        'Backs up the database and the portal files, encrypted: hourly when something changed, ' +
        'keeping 24 hourly, 7 daily and 4 weekly snapshots.',
      schedule: '7 * * * *',
      catchUp: true,
      timeoutMs: 50 * 60_000,
      quiet: true,
      run: async (signal) => {
        await runBackup(
          { db: deps.db, paths: deps.paths, key: deps.key, log: deps.log, signal },
          'scheduled',
        )
      },
    },
    {
      // In the owner's time zone, like every job. A run missed while the PC slept or was off
      // runs once at the next start, and builds every day it missed (#108).
      name: 'core.dailySummary',
      description: "Stores yesterday's daily summary: each portal's line for the day.",
      schedule: '15 0 * * *',
      catchUp: true,
      timeoutMs: 5 * 60_000,
      run: async (signal, scheduledFor) => {
        await deps.daily.nightly(scheduledFor, signal)
      },
    },
    ...auditJobs(deps.audit, deps.log),
    ...automationJobs(deps.automations),
  ]
}

/** Drops call audit rows older than 30 days (#157, ADR-0026). */
function auditJobs(audit: CallAudit | undefined, log: Logger): ScheduledJob[] {
  if (audit === undefined) return []
  return [
    {
      name: 'core.auditTrim',
      description: 'Drops call audit rows older than 30 days.',
      schedule: '25 0 * * *',
      catchUp: true,
      timeoutMs: 60_000,
      quiet: true,
      run: async () => {
        const gone = await audit.trim(new Date())
        if (gone > 0) log.info({ gone }, 'call audit trimmed')
      },
    },
  ]
}

/**
 * Fires the automations whose schedule, set time or sunrise or sunset came (#109). Every minute,
 * no catch-up: a time missed by more than two minutes is skipped. Runs aren't awaited, so a
 * tick never waits for an automation's calls.
 */
function automationJobs(engine: { tick(): Promise<void> } | undefined): ScheduledJob[] {
  if (engine === undefined) return []
  return [
    {
      name: 'core.automations',
      description:
        'Runs the automations whose time came: schedules, set times, sunrise and sunset.',
      schedule: '* * * * *',
      catchUp: false,
      timeoutMs: 50_000,
      quiet: true,
      run: async () => {
        await engine.tick()
      },
    },
  ]
}
