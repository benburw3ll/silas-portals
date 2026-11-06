// Core's own scheduled jobs.
import type { DailySummary } from '../daily/summary.ts'
import type { Db } from '../db/client.ts'
import { runScheduledBackup } from '../db/backup.ts'
import type { Logger } from '../log.ts'
import type { ScheduledJob } from './scheduler.ts'

export function coreJobs(deps: {
  db: Db
  backups: string
  log: Logger
  daily: DailySummary
}): ScheduledJob[] {
  return [
    {
      name: 'core.backup',
      description: 'Backs up the database every night, keeping 7 daily and 4 weekly copies.',
      schedule: '30 3 * * *',
      catchUp: true,
      timeoutMs: 10 * 60_000,
      run: async () => {
        const made = await runScheduledBackup(deps.db.sqlite, deps.backups)
        deps.log.info({ files: made.length }, 'scheduled backup done')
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
  ]
}
