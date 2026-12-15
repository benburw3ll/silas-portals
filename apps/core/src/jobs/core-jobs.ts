// Core's own scheduled jobs.
import { runBackup } from '../backup/run.ts'
import type { DailySummary } from '../daily/summary.ts'
import type { Db } from '../db/client.ts'
import type { Logger } from '../log.ts'
import type { Paths } from '../paths.ts'
import type { CallAudit } from '../plugins/audit.ts'
import { LATE_AFTER_MS, type ScheduledJob } from './scheduler.ts'

export function coreJobs(deps: {
  db: Db
  paths: Pick<Paths, 'blobs' | 'backups'>
  /** The home's master key: every backup file is sealed under a key derived from it. */
  key: Buffer
  log: Logger
  daily: DailySummary
  /** The call audit (#157), trimmed daily; no trim job without it. */
  audit?: CallAudit
  /** The shared timeline (#105): its events past 400 days go with the call audit. */
  timeline?: { trim(): Promise<number> }
  /**
   * The automations engine (#109), ticked every minute; no job without it. Its run log (#158) is
   * pruned with the call audit.
   */
  automations?: { tick(): Promise<void>; trimRuns(): Promise<number> }
  /** The log's rotation and sweep (#298); no job without it. */
  logs?: { run(): Promise<unknown> }
  /** The proposals inbox (#148): expiry and the audit trim; no job without it. */
  proposals?: { expireDue(): Promise<unknown[]>; trim(): Promise<number> }
  /**
   * The nudge engine (#145), ticked every minute; no job without it. Its tracked runs (#146) are
   * pruned with the call audit.
   */
  nudges?: { tick(): Promise<void>; trimOutcomes(): Promise<number> }
  /** The owner's answers to held calls (#515), kept 30 days: trimmed with the call audit. */
  trust?: { trim(): Promise<number> }
  /** The quiet check (#513): one question for a portal gone quiet; no job without it. */
  quiet?: { run(at: Date, signal?: AbortSignal): Promise<unknown> }
  /** What Silas notices (ADR-0095): looks once a night; no job without it. */
  notices?: { run(at: Date, signal?: AbortSignal): Promise<unknown> }
  /** The weekly report (#147): sent at the owner's day and time once they turn it on. */
  coach?: { tick(at: Date, signal?: AbortSignal): Promise<unknown> }
  /** The clock a caught-up run reads (#1078); the real one unless a test says. */
  now?: () => Date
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
      // runs once at the next start, and builds every day it missed (#108). It runs again at
      // 05:15 and rebuilds yesterday's row, so a portal whose own day turns before 05:00 (Meal's
      // at 04:00) has its line in it (#961).
      name: 'core.dailySummary',
      description:
        "Stores yesterday's daily summary: each portal's line for the day, built again at 05:15 " +
        'once the portals whose day ends after midnight have ended it.',
      schedule: '15 0,5 * * *',
      catchUp: true,
      timeoutMs: 5 * 60_000,
      run: async (signal, scheduledFor) => {
        await deps.daily.nightly(scheduledFor, signal)
      },
    },
    ...auditJobs(deps.audit, deps.automations, deps.nudges, deps.log, deps.trust, deps.timeline),
    ...automationJobs(deps.automations),
    ...logJobs(deps.logs),
    ...proposalJobs(deps.proposals, deps.log),
    ...nudgeJobs(deps.nudges),
    ...quietJobs(deps.quiet, deps.now ?? (() => new Date())),
    ...noticeJobs(deps.notices, deps.now ?? (() => new Date())),
    ...coachJobs(deps.coach, deps.now ?? (() => new Date())),
  ]
}

/**
 * What Silas notices (ADR-0095): once a night, after the daily summary's second run has closed
 * every portal's day, core looks through the timeline, the goals and the reminders, and keeps what
 * passes the bar. A night missed runs once at the next start and looks from then. No AI, and
 * nothing is sent: the weekly report tells it, or the owner asks.
 */
function noticeJobs(
  notices: { run(at: Date, signal?: AbortSignal): Promise<unknown> } | undefined,
  now: () => Date,
): ScheduledJob[] {
  if (notices === undefined) return []
  return [
    {
      name: 'core.notices',
      description:
        'Looks through the portals’ days for what is worth telling: things that go together, ' +
        'habits that stopped, reminders that do not work. Keeps it for the weekly report.',
      schedule: '40 5 * * *',
      catchUp: true,
      timeoutMs: 5 * 60_000,
      run: async (signal) => {
        await notices.run(now(), signal)
      },
    },
  ]
}

/**
 * The weekly report (#147): its day and time are the owner's setting, read at each run, so the job
 * looks every minute and sends once a week when they have come. Quiet, no catch-up: a week's
 * report found more than two hours late is skipped, and what was sent is kept, so a restart
 * never repeats it. Nothing at all while the report is off.
 */
function coachJobs(
  coach: { tick(at: Date, signal?: AbortSignal): Promise<unknown> } | undefined,
  now: () => Date,
): ScheduledJob[] {
  if (coach === undefined) return []
  return [
    {
      name: 'core.coach',
      description:
        "Sends Silas's weekly report at the day and time the owner set, if the report is on.",
      schedule: '* * * * *',
      catchUp: false,
      // Its one AI call may take a while; a run still going skips the next minute.
      timeoutMs: 3 * 60_000,
      quiet: true,
      run: async (signal) => {
        await coach.tick(now(), signal)
      },
    },
  ]
}

/**
 * The quiet check (#513): a portal used most days that has gone quiet gets one question, at most
 * one a night. A night missed while the PC slept or was off runs once at the next start, and
 * judges from the time it runs, not from the night it missed (#1078): its days end yesterday and
 * its windows count back from now. It does nothing while its switch is off, and calls no AI.
 */
function quietJobs(
  quiet: { run(at: Date, signal?: AbortSignal): Promise<unknown> } | undefined,
  now: () => Date,
): ScheduledJob[] {
  if (quiet === undefined) return []
  return [
    {
      name: 'core.quietCheck',
      description:
        'Asks once when a portal used most days has gone quiet for 5 days, if the quiet check ' +
        'is on.',
      schedule: '40 2 * * *',
      catchUp: true,
      timeoutMs: 5 * 60_000,
      run: async (signal, scheduledFor) => {
        // On its own slot it judges that slot, as before; a catch-up judges now.
        const t = now()
        const caughtUp = t.getTime() - scheduledFor.getTime() > LATE_AFTER_MS
        await quiet.run(caughtUp ? t : scheduledFor, signal)
      },
    },
  ]
}

/**
 * Marks proposals whose 7 days are up as expired (#148; the doors edit their messages), and
 * drops proposal events older than 400 days. One failing doesn't stop the other.
 */
function proposalJobs(
  proposals: { expireDue(): Promise<unknown[]>; trim(): Promise<number> } | undefined,
  log: Logger,
): ScheduledJob[] {
  if (proposals === undefined) return []
  return [
    {
      name: 'core.proposals',
      description:
        'Marks proposals not decided within 7 days as expired, and drops proposal history ' +
        'older than 400 days.',
      schedule: '45 0 * * *',
      catchUp: true,
      timeoutMs: 60_000,
      quiet: true,
      run: async () => {
        const [expired, trimmed] = await Promise.allSettled([
          proposals.expireDue(),
          proposals.trim(),
        ])
        if (trimmed.status === 'fulfilled' && trimmed.value > 0) {
          log.info({ gone: trimmed.value }, 'proposal events trimmed')
        }
        const failed = [expired, trimmed].find((r) => r.status === 'rejected')
        if (failed !== undefined) throw failed.reason
      },
    },
  ]
}

/**
 * Turns the log over at the day's turn in the owner's time zone, like every job, and deletes
 * rotated logs past the retention (#298). It looks every hour, so a log past 10 MB rotates
 * within the hour; the day's file still turns once a day. A failed step is logged, never
 * thrown, and the next run tries again.
 */
function logJobs(logs: { run(): Promise<unknown> } | undefined): ScheduledJob[] {
  if (logs === undefined) return []
  return [
    {
      name: 'core.logRotate',
      description:
        'Starts a new log file each day, or once it passes 10 MB, and deletes rotated logs ' +
        'older than the retention setting.',
      schedule: '0 * * * *',
      catchUp: true,
      timeoutMs: 60_000,
      quiet: true,
      run: async () => {
        await logs.run()
      },
    },
  ]
}

/**
 * Core's prune: drops call audit rows older than 30 days (#157, ADR-0026), automation runs older
 * than 30 days or past each automation's newest 500 (#158), and tracked nudge runs (#146) and
 * timeline events (#105) older than 400 days. One failing doesn't stop the others.
 */
function auditJobs(
  audit: CallAudit | undefined,
  automations: { trimRuns(): Promise<number> } | undefined,
  nudges: { trimOutcomes(): Promise<number> } | undefined,
  log: Logger,
  trust?: { trim(): Promise<number> },
  timeline?: { trim(): Promise<number> },
): ScheduledJob[] {
  if (
    audit === undefined &&
    automations === undefined &&
    nudges === undefined &&
    timeline === undefined
  ) {
    return []
  }
  return [
    {
      name: 'core.auditTrim',
      description:
        'Drops call audit rows and automation runs older than 30 days, all but the newest 500 ' +
        'runs of each automation, and tracked nudge runs and timeline events older than 400 days.',
      schedule: '25 0 * * *',
      catchUp: true,
      timeoutMs: 60_000,
      quiet: true,
      run: async () => {
        const [audited, runs, outcomes, answers, events] = await Promise.allSettled([
          audit?.trim(new Date()) ?? Promise.resolve(0),
          automations?.trimRuns() ?? Promise.resolve(0),
          nudges?.trimOutcomes() ?? Promise.resolve(0),
          trust?.trim() ?? Promise.resolve(0),
          timeline?.trim() ?? Promise.resolve(0),
        ])
        if (audited.status === 'fulfilled' && audited.value > 0) {
          log.info({ gone: audited.value }, 'call audit trimmed')
        }
        if (runs.status === 'fulfilled' && runs.value > 0) {
          log.info({ gone: runs.value }, 'automation runs trimmed')
        }
        if (outcomes.status === 'fulfilled' && outcomes.value > 0) {
          log.info({ gone: outcomes.value }, 'nudge outcomes trimmed')
        }
        if (answers.status === 'fulfilled' && answers.value > 0) {
          log.info({ gone: answers.value }, 'held-call answers trimmed')
        }
        if (events.status === 'fulfilled' && events.value > 0) {
          log.info({ gone: events.value }, 'timeline events trimmed')
        }
        const failed = [audited, runs, outcomes, answers, events].find(
          (r) => r.status === 'rejected',
        )
        if (failed !== undefined) throw failed.reason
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

/**
 * Moves the nudges on (#145, ADR-0033): owed unlocks, ends, starts at a want's time, and due
 * steps. Every minute, quiet, no catch-up: a restart picks the open nudges up from their rows.
 */
function nudgeJobs(engine: { tick(): Promise<void> } | undefined): ScheduledJob[] {
  if (engine === undefined) return []
  return [
    {
      name: 'core.nudges',
      description:
        'Moves the nudges on: starts them at their time, climbs their ladders, ends them and ' +
        'releases their lights.',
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
