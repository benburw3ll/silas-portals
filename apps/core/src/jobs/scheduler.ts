// Runs core and plugin jobs on cron schedules. Instead of trusting one long timer it re-checks
// the wall clock at least once a minute, so it notices sleep and clock changes. Each job's
// progress is stored, so runs missed while the PC slept or was off become one catch-up run.
// A job that is still running when its next time comes skips that time; runs never overlap.
import { ActionError } from '@silas/sdk'
import { Cron } from 'croner'
import { eq } from 'drizzle-orm'
import { abortable, timedOut } from '../abort.ts'
import type { Db } from '../db/client.ts'
import { jobs, type JOB_STATUSES } from '../db/schema/core.ts'
import type { Logger } from '../log.ts'
import type { Scrubber } from '../secrets/scrubber.ts'
import { systemTimeZone } from '../time.ts'

export interface ScheduledJob {
  name: string
  description: string
  /** Cron pattern, read in the scheduler's timezone. */
  schedule: string
  /** Run once after missed times instead of waiting for the next one. */
  catchUp: boolean
  timeoutMs: number
  /** Successful runs are logged at debug, not info (jobs that run every few seconds). */
  quiet?: boolean
  run: (signal: AbortSignal, scheduledFor: Date) => Promise<void>
}

export type JobStatus = (typeof JOB_STATUSES)[number]

export interface JobState {
  name: string
  description: string
  schedule: string
  running: boolean
  nextRunAt: string | null
  lastStartedAt: string | null
  lastFinishedAt: string | null
  lastStatus: JobStatus | null
  lastDurationMs: number | null
  lastError: string | null
}

/** The longest the scheduler goes without looking at the clock. */
export const MAX_SLEEP_MS = 60_000
/** A run this late was missed (the PC slept or was off), not just delayed by a busy loop. */
export const LATE_AFTER_MS = 2 * MAX_SLEEP_MS
const MAX_ERROR_LENGTH = 500

interface Entry {
  job: ScheduledJob
  cron: Cron
  /** The time zone `cron` reads its pattern in. */
  timeZone: string
  coveredUntil: Date
  running: Promise<JobStatus> | null
  controller: AbortController | null
}

export interface SchedulerDeps {
  db: Db
  log: Logger
  scrubber: Scrubber
  now?: () => Date
  /**
   * The IANA time zone cron patterns are read in, asked for each time so a change to the
   * owner's applies at once. The system's when unset.
   */
  timeZone?: () => string
}

export class Scheduler {
  readonly #db: Db
  readonly #log: Logger
  readonly #scrubber: Scrubber
  readonly #now: () => Date
  readonly #timeZone: () => string
  readonly #entries = new Map<string, Entry>()
  #timer: NodeJS.Timeout | undefined
  #started = false

  constructor(deps: SchedulerDeps) {
    this.#db = deps.db
    this.#log = deps.log
    this.#scrubber = deps.scrubber
    this.#now = deps.now ?? (() => new Date())
    this.#timeZone = deps.timeZone ?? systemTimeZone
  }

  /** Registers a job. A job seen for the first time waits for its next scheduled time. */
  async add(job: ScheduledJob): Promise<void> {
    if (this.#entries.has(job.name)) throw new Error(`Job "${job.name}" is registered twice.`)
    // Throws on an invalid pattern, so a typo stops startup instead of silently never running.
    const timeZone = this.#timeZone()
    const cron = new Cron(job.schedule, { paused: true, timezone: timeZone })
    await this.#db.orm
      .insert(jobs)
      .values({ name: job.name, coveredUntil: this.#now().toISOString() })
      .onConflictDoNothing()
    const [row] = await this.#db.orm.select().from(jobs).where(eq(jobs.name, job.name))
    const coveredUntil = new Date(row?.coveredUntil ?? this.#now())
    this.#entries.set(job.name, {
      job,
      cron,
      timeZone,
      coveredUntil,
      running: null,
      controller: null,
    })
  }

  /** The entry's next scheduled time after what it has covered, in the current time zone. */
  #next(entry: Entry): Date | null {
    const timeZone = this.#timeZone()
    if (entry.timeZone !== timeZone) {
      // Covered times are instants, so nothing already run or skipped comes round again.
      entry.cron = new Cron(entry.job.schedule, { paused: true, timezone: timeZone })
      entry.timeZone = timeZone
    }
    return entry.cron.nextRun(entry.coveredUntil)
  }

  /** Checks the clock now, then again at each job's next time and at least once a minute. */
  start(): void {
    this.#started = true
    this.#loop()
  }

  #loop(): void {
    if (!this.#started) return
    this.tick()
    const now = this.#now().getTime()
    let wait = MAX_SLEEP_MS
    for (const entry of this.#entries.values()) {
      const next = this.#next(entry)
      if (next !== null) wait = Math.min(wait, Math.max(next.getTime() - now, 0) + 50)
    }
    this.#timer = setTimeout(() => {
      this.#loop()
    }, wait)
    this.#timer.unref()
  }

  /** Starts every job that is due. The loop calls it; tests call it with a fake clock. */
  tick(): void {
    const now = this.#now()
    for (const entry of this.#entries.values()) {
      // The clock went back (or was wrong): count from now instead of waiting for the old time.
      if (entry.coveredUntil.getTime() > now.getTime() + MAX_SLEEP_MS) this.#cover(entry, now)
      const due = this.#next(entry)
      if (due === null || due > now) continue
      this.#cover(entry, now)
      const { name, catchUp } = entry.job
      if (entry.running !== null) {
        this.#log.warn({ job: name }, 'job skipped: the previous run is still going')
      } else if (!catchUp && now.getTime() - due.getTime() > LATE_AFTER_MS) {
        this.#log.info({ job: name, missed: due.toISOString() }, 'missed job run skipped')
      } else {
        void this.#run(entry, due)
      }
    }
  }

  /** Starts a job now, outside its schedule. */
  runNow(name: string): 'started' | 'running' | 'unknown' {
    const entry = this.#entries.get(name)
    if (entry === undefined) return 'unknown'
    if (entry.running !== null) return 'running'
    void this.#run(entry, this.#now())
    return 'started'
  }

  /** Resolves once no job is running. */
  async idle(): Promise<void> {
    await Promise.all([...this.#entries.values()].flatMap((e) => e.running ?? []))
  }

  /**
   * The registered jobs only. A `jobs` row no plugin registers now (a portal switched off or
   * removed) is never listed, so it never reads as a stopped or failing job (#1207); it is kept,
   * so a portal switched back on catches up from the time it had covered.
   */
  async list(): Promise<JobState[]> {
    const rows = new Map((await this.#db.orm.select().from(jobs)).map((r) => [r.name, r]))
    return [...this.#entries.values()].map((entry) => {
      const { job, running } = entry
      const row = rows.get(job.name)
      return {
        name: job.name,
        description: job.description,
        schedule: job.schedule,
        running: running !== null,
        nextRunAt: this.#next(entry)?.toISOString() ?? null,
        lastStartedAt: row?.lastStartedAt ?? null,
        lastFinishedAt: row?.lastFinishedAt ?? null,
        lastStatus: row?.lastStatus ?? null,
        lastDurationMs: row?.lastDurationMs ?? null,
        lastError: row?.lastError ?? null,
      }
    })
  }

  /** Stops scheduling, aborts running jobs and waits up to `graceMs` for them to finish. */
  async stop(graceMs = 5_000): Promise<void> {
    this.#started = false
    clearTimeout(this.#timer)
    for (const entry of this.#entries.values())
      entry.controller?.abort(new Error('core is stopping'))
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      this.idle(),
      new Promise((resolve) => {
        timer = setTimeout(resolve, graceMs)
      }),
    ])
    clearTimeout(timer)
  }

  #cover(entry: Entry, until: Date): void {
    entry.coveredUntil = until
    this.#write(entry.job.name, { coveredUntil: until.toISOString() })
  }

  #run(entry: Entry, scheduledFor: Date): Promise<JobStatus> {
    const { name, timeoutMs } = entry.job
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)])
    const startedAt = this.#now()
    this.#write(name, { lastStartedAt: startedAt.toISOString() })
    const t0 = performance.now()

    const run = (async (): Promise<JobStatus> => {
      let status: JobStatus = 'ok'
      let error: string | null = null
      try {
        await abortable(entry.job.run(signal, scheduledFor), signal)
      } catch (err) {
        if (signal.aborted) {
          status = timedOut(signal) ? 'timeout' : 'aborted'
        } else {
          status = 'error'
          const message = err instanceof Error ? err.message : String(err)
          error = this.#scrubber.scrubText(message).slice(0, MAX_ERROR_LENGTH)
          // An ActionError is an expected refusal, such as a portal waiting for its connection.
          if (err instanceof ActionError) {
            this.#log.warn({ job: name, code: err.code }, 'job refused')
          } else {
            this.#log.error({ err, job: name }, 'job failed')
          }
        }
      }
      const ms = Math.round(performance.now() - t0)
      if (status === 'ok' && entry.job.quiet === true) {
        this.#log.debug({ job: name, status, ms }, 'job finished')
      } else {
        this.#log.info({ job: name, status, ms }, 'job finished')
      }
      this.#write(name, {
        lastFinishedAt: this.#now().toISOString(),
        lastStatus: status,
        lastDurationMs: ms,
        lastError: error,
      })
      entry.running = null
      entry.controller = null
      return status
    })()
    entry.running = run
    entry.controller = controller
    return run
  }

  /** Persists state without blocking the caller; a failed write is logged, not thrown. */
  #write(name: string, values: Partial<typeof jobs.$inferInsert>): void {
    void (async () => {
      try {
        await this.#db.orm.update(jobs).set(values).where(eq(jobs.name, name))
      } catch (err) {
        this.#log.error({ err, job: name }, 'could not save job state')
      }
    })()
  }
}
