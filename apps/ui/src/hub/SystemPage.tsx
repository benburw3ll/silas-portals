// The hub's System page (docs/design/v1-screens.md, section 7): when core's jobs ran and run next,
// read only, and the findings (#613: from the Widgets and Settings pages, as they were). Each card
// keeps its own column, so none jumps when another's list arrives (#821). What core loaded is
// `cli doctor`'s to list, not a card here (#1441).
import { Card } from '@silas/ui'
import { Jobs, useCoreGet } from './api.ts'
import { FindingsCard } from './FindingsCard.tsx'
import styles from './Hub.module.css'
import { LoadLine } from './LoadLine.tsx'

const dayOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

/** A time, short: the time alone today, a word for the day either side, else the date. */
function short(iso: string, now: Date): string {
  const at = new Date(iso)
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const days = Math.round((dayOf(at) - dayOf(now)) / 86_400_000)
  if (days === 0) return time
  if (days === 1) return `tomorrow ${time}`
  if (days === -1) return `yesterday ${time}`
  return `${at.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`
}

/**
 * A job's next run, short (#821): the time alone today, "tomorrow" and the time for the next day,
 * else the date and the time; never seconds.
 */
export function nextRun(iso: string | null, now = new Date()): string {
  return iso === null ? 'not scheduled' : short(iso, now)
}

/**
 * What a job's last run left to say (#866), in red under its name: it failed, or it ran out of
 * time. Nothing for a run that went well, one that was stopped, or a job that never ran.
 */
export function lastRunLine(status: string | null): string | null {
  if (status === 'error') return 'failed last run'
  if (status === 'timeout') return 'timed out last run'
  return null
}

/**
 * When a job last ran, in words (#1441): "last ran 10:42", or "failed 10:42" and "timed out
 * 10:42" for a run that went wrong (#866); null for a job that never ran.
 */
export function lastRan(
  status: string | null,
  finishedAt: string | null,
  now = new Date(),
): { text: string; failed: boolean } | null {
  if (finishedAt === null) return null
  const at = short(finishedAt, now)
  if (status === 'error') return { text: `failed ${at}`, failed: true }
  if (status === 'timeout') return { text: `timed out ${at}`, failed: true }
  return { text: `last ran ${at}`, failed: false }
}

export function SystemPage() {
  const jobs = useCoreGet('/v1/jobs', Jobs)
  const now = new Date()
  return (
    <>
      <h1>System</h1>
      <p className={styles.lead}>When core's jobs ran and run next, and your findings.</p>
      <div className={styles.columns}>
        <Card title="Scheduled jobs" aside="next run">
          <LoadLine read={jobs} />
          <ul className={styles.list}>
            {(jobs.data?.jobs ?? []).map((j) => {
              const last = lastRan(j.lastStatus, j.lastFinishedAt, now)
              return (
                <li key={j.name}>
                  {/* What it does first, its id muted after it, then when it last ran. */}
                  <span>
                    {j.description === '' ? j.name : j.description}{' '}
                    {j.description !== '' && <span className={styles.id}>{j.name}</span>}
                    {last !== null && (
                      <small className={last.failed ? styles.failed : styles.ran}>
                        {last.text}
                      </small>
                    )}
                  </span>
                  <span className={styles.count}>
                    {j.running ? 'running now' : nextRun(j.nextRunAt, now)}
                  </span>
                </li>
              )
            })}
          </ul>
        </Card>
        <FindingsCard />
      </div>
    </>
  )
}
