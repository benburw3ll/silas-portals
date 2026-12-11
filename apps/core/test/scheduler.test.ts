import { ActionError } from '@silas/sdk'
import { pino } from 'pino'
import { afterEach, describe, expect, it } from 'vitest'
import { openDatabase, type Db } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { holdMs, Scheduler, type ScheduledJob } from '../src/jobs/scheduler.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import { silentLogger } from './helpers.ts'

// A fake clock and UTC cron times, so the tests read like a timeline.
let now = new Date()
const at = (hhmm: string) => {
  now = new Date(`2026-03-10T${hhmm}:00.000Z`)
}

const dbs: Db[] = []
afterEach(() => {
  for (const db of dbs.splice(0)) db.close()
})

async function freshDb(): Promise<Db> {
  const db = openDatabase(':memory:')
  await migrate(db.sqlite, [CORE_MIGRATIONS])
  dbs.push(db)
  return db
}

function scheduler(db: Db, scrubber = new Scrubber()): Scheduler {
  return new Scheduler({ db, log: silentLogger(), scrubber, now: () => now, timeZone: () => 'UTC' })
}

/** An hourly job that records the scheduled time of each run. */
function hourly(overrides: Partial<ScheduledJob> = {}) {
  const runs: string[] = []
  const job: ScheduledJob = {
    name: 'test.hourly',
    description: 'test',
    schedule: '0 * * * *',
    catchUp: true,
    timeoutMs: 1_000,
    run: (_signal, scheduledFor) => {
      runs.push(scheduledFor.toISOString().slice(11, 16))
      return Promise.resolve()
    },
    ...overrides,
  }
  return { job, runs }
}

/** Ticks at a time of day and waits for whatever started. */
async function tickAt(s: Scheduler, hhmm: string): Promise<void> {
  at(hhmm)
  s.tick()
  await s.idle()
}

describe('Scheduler', () => {
  it('never lists a jobs row no plugin registers, and keeps it for a portal switched back on (#1207)', async () => {
    const db = await freshDb()
    const first = scheduler(db)
    at('10:30')
    await first.add(
      hourly({
        name: 'zorbulon.gone',
        run: () => Promise.reject(new Error('a synthetic failure')),
      }).job,
    )
    await tickAt(first, '11:00')
    expect((await first.list()).map((j) => [j.name, j.lastStatus])).toEqual([
      ['zorbulon.gone', 'error'],
    ])
    // The next start: the portal is off or removed, so only another job registers.
    const next = scheduler(db)
    await next.add(hourly().job)
    expect((await next.list()).map((j) => j.name)).toEqual(['test.hourly'])
    expect(next.runNow('zorbulon.gone')).toBe('unknown')
    // Its row stays, so switching the portal back on catches up from where it was covered.
    const back = scheduler(db)
    const { job, runs } = hourly({ name: 'zorbulon.gone' })
    await back.add(job)
    await tickAt(back, '13:10')
    expect(runs).toEqual(['12:00'])
  })

  it('waits for the first scheduled time, then runs once per time', async () => {
    const s = scheduler(await freshDb())
    const { job, runs } = hourly()
    at('10:30')
    await s.add(job)
    await tickAt(s, '10:30')
    await tickAt(s, '11:00')
    await tickAt(s, '11:00')
    await tickAt(s, '11:30')
    expect(runs).toEqual(['11:00'])
  })

  it('catches up once after several missed times', async () => {
    const s = scheduler(await freshDb())
    const { job, runs } = hourly()
    at('10:30')
    await s.add(job)
    await tickAt(s, '15:20') // slept through 11:00 to 15:00
    await tickAt(s, '15:40')
    await tickAt(s, '16:00')
    expect(runs).toEqual(['11:00', '16:00'])
  })

  it('skips missed times for jobs that do not catch up', async () => {
    const s = scheduler(await freshDb())
    const { job, runs } = hourly({ catchUp: false })
    at('10:30')
    await s.add(job)
    await tickAt(s, '15:20')
    await tickAt(s, '16:01') // a minute late is still on time
    expect(runs).toEqual(['16:00'])
  })

  it('never overlaps: a run still going skips the next time', async () => {
    const s = scheduler(await freshDb())
    let release: (() => void) | undefined
    const { job, runs } = hourly()
    const slow: ScheduledJob = {
      ...job,
      run: async (signal, scheduledFor) => {
        await job.run(signal, scheduledFor)
        await new Promise<void>((resolve) => {
          release = resolve
        })
      },
    }
    at('10:30')
    await s.add(slow)
    at('11:00')
    s.tick()
    at('12:00')
    s.tick() // 11:00 is still running
    expect(s.runNow('test.hourly')).toBe('running')
    release?.()
    await s.idle()
    await tickAt(s, '12:30')
    expect(runs).toEqual(['11:00'])
  })

  it('remembers how far it got across restarts', async () => {
    const db = await freshDb()
    const first = scheduler(db)
    const { job, runs } = hourly()
    at('10:30')
    await first.add(job)
    await tickAt(first, '11:00')
    await first.stop()

    const second = scheduler(db) // core restarted at 11:30
    at('11:30')
    await second.add(job)
    await tickAt(second, '11:30')
    await second.stop()

    const third = scheduler(db) // core was off from 11:30 to 14:10
    at('14:10')
    await third.add(job)
    await tickAt(third, '14:10')
    expect(runs).toEqual(['11:00', '12:00'])
  })

  it('records failures with secrets masked, and timeouts; a job that never ends holds its slot only so long', async () => {
    const scrubber = new Scrubber()
    scrubber.add('super-secret-value-123')
    const s = scheduler(await freshDb(), scrubber)
    at('10:30')
    await s.add(
      hourly({
        name: 'test.fails',
        run: () => Promise.reject(new Error('token super-secret-value-123 was refused')),
      }).job,
    )
    let starts = 0
    await s.add(
      hourly({
        name: 'test.hangs',
        timeoutMs: 20,
        run: () => {
          starts++
          return new Promise<never>(() => undefined)
        },
      }).job,
    )
    await tickAt(s, '11:00')
    const states = Object.fromEntries((await s.list()).map((j) => [j.name, j]))
    expect(states['test.fails']).toMatchObject({
      lastStatus: 'error',
      lastError: 'token [secret] was refused',
      nextRunAt: '2026-03-10T12:00:00.000Z',
    })
    // Its run ended at the limit, but the job goes on: it keeps its slot (CI-2)...
    expect(states['test.hangs']).toMatchObject({
      running: true,
      lastStatus: 'timeout',
      lastError: null,
    })
    at('11:09')
    expect(s.runNow('test.hangs')).toBe('running')
    // ...for its hold from its start (ten minutes here), not until core restarts.
    expect(holdMs({ timeoutMs: 20 })).toBe(10 * 60_000)
    at('11:10')
    expect(s.runNow('test.hangs')).toBe('started')
    await s.idle()
    expect(starts).toBe(2)
    // Stop waits for the jobs that never end only its grace.
    const t0 = performance.now()
    await s.stop(50)
    expect(performance.now() - t0).toBeLessThan(2_000)
  })

  it('never starts a second copy of a job going on past its limit, and stop waits for it (CI-2)', async () => {
    const s = scheduler(await freshDb())
    let inside = 0
    let most = 0
    const { job } = hourly({
      schedule: '* * * * *',
      timeoutMs: 20,
      // A fetch with no signal, say: it runs on past its limit, then ends by itself.
      run: async () => {
        inside++
        most = Math.max(most, inside)
        await new Promise((resolve) => setTimeout(resolve, 150))
        inside--
      },
    })
    at('10:30')
    await s.add(job)
    await tickAt(s, '11:00') // its run ends at the 20 ms limit
    expect((await s.list())[0]).toMatchObject({ running: true, lastStatus: 'timeout' })
    await tickAt(s, '11:01') // 11:00's copy is still inside run()
    expect(s.runNow('test.hourly')).toBe('running')
    await s.stop(1_000)
    expect(most).toBe(1)
    expect(inside).toBe(0) // stop() returned only once the job had ended
    expect((await s.list())[0]?.running).toBe(false)
  })

  it('logs an ActionError at warn and anything else at error', async () => {
    interface Line {
      level: number
      msg: string
      job?: string
      code?: string
    }
    const lines: Line[] = []
    const log = pino({ level: 'info' }, { write: (l: string) => lines.push(JSON.parse(l) as Line) })
    const s = new Scheduler({
      db: await freshDb(),
      log,
      scrubber: new Scrubber(),
      now: () => now,
      timeZone: () => 'UTC',
    })
    at('10:30')
    const refuse = () => Promise.reject(new ActionError('test_not_set_up', 'Not set up.', 503))
    await s.add(hourly({ name: 'test.refuses', run: refuse }).job)
    await s.add(hourly({ name: 'test.breaks', run: () => Promise.reject(new Error('boom')) }).job)
    await tickAt(s, '11:00')
    const failures = lines.filter((l) => l.msg !== 'job finished')
    expect(failures).toEqual([
      expect.objectContaining({
        level: 40,
        msg: 'job refused',
        job: 'test.refuses',
        code: 'test_not_set_up',
      }),
      expect.objectContaining({ level: 50, msg: 'job failed', job: 'test.breaks' }),
    ])
  })

  it('aborts running jobs when stopped', async () => {
    const s = scheduler(await freshDb())
    let sawAbort = false
    at('10:30')
    await s.add(
      hourly({
        run: (signal) =>
          new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => {
              sawAbort = true
              resolve()
            })
          }),
      }).job,
    )
    expect(s.runNow('test.hourly')).toBe('started')
    await s.stop(1_000)
    expect(sawAbort).toBe(true)
    expect((await s.list())[0]?.lastStatus).toBe('aborted')
  })

  it('follows the clock when it goes back', async () => {
    const s = scheduler(await freshDb())
    const { job, runs } = hourly()
    at('12:00')
    await s.add(job)
    await tickAt(s, '09:00')
    await tickAt(s, '10:00')
    expect(runs).toEqual(['10:00'])
  })

  it('refuses bad patterns and duplicate names', async () => {
    const s = scheduler(await freshDb())
    await expect(s.add(hourly({ schedule: 'every hour' }).job)).rejects.toThrow()
    await s.add(hourly().job)
    await expect(s.add(hourly().job)).rejects.toThrow(/twice/)
    expect(s.runNow('nope')).toBe('unknown')
  })
})
