// The hub's System page (docs/design/v1-screens.md, section 7): what core has loaded and when its
// jobs run next, read only, and the findings (#613: from the Widgets and Settings pages, as they
// were). Each card keeps its own column, so none jumps when another's list arrives (#821).
import { Card } from '@silas/ui'
import { Actions, Jobs, Plugins, useCoreGet } from './api.ts'
import { FindingsCard } from './FindingsCard.tsx'
import styles from './Hub.module.css'

const dayOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

/**
 * A job's next run, short (#821): the time alone today, "tomorrow" and the time for the next day,
 * else the date and the time; never seconds.
 */
export function nextRun(iso: string | null, now = new Date()): string {
  if (iso === null) return 'not scheduled'
  const at = new Date(iso)
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const days = Math.round((dayOf(at) - dayOf(now)) / 86_400_000)
  if (days === 0) return time
  if (days === 1) return `tomorrow ${time}`
  return `${at.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`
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

export function SystemPage() {
  const actions = useCoreGet('/v1/actions', Actions)
  const jobs = useCoreGet('/v1/jobs', Jobs)
  const loaded = useCoreGet('/v1/plugins', Plugins)
  const portals = new Map((loaded.data?.plugins ?? []).map((p) => [p.id, p]))
  const counts = new Map<string, number>()
  for (const a of actions.data?.actions ?? []) {
    const id = a.name.slice(0, a.name.indexOf('.'))
    counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return (
    <>
      <h1>System</h1>
      <p className={styles.lead}>
        What core has loaded, when its jobs run next, and your findings.
      </p>
      <div className={styles.columns}>
        <Card title="Loaded">
          {actions.isPending && <p className={styles.muted}>Loading…</p>}
          {actions.error !== null && <p className={styles.error}>{actions.error.message}</p>}
          <ul className={styles.list}>
            {[...counts].map(([id, count]) => {
              const portal = portals.get(id)
              return (
                <li key={id}>
                  <span>
                    {/* A portal by its name, with its id after it; core's own parts by their id. */}
                    {portal === undefined ? (
                      <span className={styles.num}>{id}</span>
                    ) : (
                      <>
                        {portal.name} <span className={styles.id}>{id}</span>
                      </>
                    )}
                    {portal?.experimental !== undefined && (
                      <small className={styles.experimental}>
                        experimental: {portal.experimental}
                      </small>
                    )}
                  </span>
                  <span className={styles.count}>
                    {count} action{count === 1 ? '' : 's'}
                  </span>
                </li>
              )
            })}
          </ul>
        </Card>
        <Card title="Scheduled jobs" aside="next run">
          {jobs.isPending && <p className={styles.muted}>Loading…</p>}
          {jobs.error !== null && <p className={styles.error}>{jobs.error.message}</p>}
          <ul className={styles.list}>
            {(jobs.data?.jobs ?? []).map((j) => (
              <li key={j.name} title={j.description}>
                <span>
                  {j.name}
                  {lastRunLine(j.lastStatus) !== null && (
                    <small className={styles.failed}>{lastRunLine(j.lastStatus)}</small>
                  )}
                </span>
                <span className={styles.count}>
                  {j.running ? 'running now' : nextRun(j.nextRunAt)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
        <FindingsCard />
      </div>
    </>
  )
}
