// Core's own scheduled jobs.
import type { Db } from '../db/client.ts'
import { runScheduledBackup } from '../db/backup.ts'
import type { LegacyBridge } from '../legacy/bridge.ts'
import type { Logger } from '../log.ts'
import type { ScheduledJob } from './scheduler.ts'

export function coreJobs(deps: {
  db: Db
  backups: string
  log: Logger
  bridge: LegacyBridge | null
}): ScheduledJob[] {
  const jobs: ScheduledJob[] = [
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
  ]
  const { bridge } = deps
  if (bridge !== null) {
    jobs.push({
      name: 'core.legacyActions',
      description: 'Re-reads the v0.1 hub’s actions, so new or removed ones show up as legacy.*.',
      schedule: '*/5 * * * *',
      catchUp: false,
      timeoutMs: 30_000,
      run: async (signal) => {
        await bridge.refresh(signal)
      },
    })
  }
  return jobs
}
