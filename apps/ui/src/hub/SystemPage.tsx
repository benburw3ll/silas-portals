// The hub's System page (docs/design/v1-screens.md, section 7): what core has loaded and when its
// jobs run, read only, and the findings (#613: from the Widgets and Settings pages, as they were).
import { Card } from '@silas/ui'
import { Actions, Jobs, Plugins, useCoreGet } from './api.ts'
import { FindingsCard } from './FindingsCard.tsx'
import styles from './Hub.module.css'

const when = (iso: string | null) => (iso === null ? 'never' : new Date(iso).toLocaleString())

export function SystemPage() {
  const actions = useCoreGet('/v1/actions', Actions)
  const jobs = useCoreGet('/v1/jobs', Jobs)
  const loaded = useCoreGet('/v1/plugins', Plugins)
  const experimental = new Map(
    (loaded.data?.plugins ?? []).flatMap((p) =>
      p.experimental === undefined ? [] : [[p.id, p.experimental] as const],
    ),
  )
  const plugins = new Map<string, number>()
  for (const a of actions.data?.actions ?? []) {
    const id = a.name.slice(0, a.name.indexOf('.'))
    plugins.set(id, (plugins.get(id) ?? 0) + 1)
  }
  return (
    <>
      <h1>System</h1>
      <p className={styles.lead}>The plugins core has loaded, its scheduled jobs, and findings.</p>
      <div className={styles.cards}>
        <Card title="Plugins" accent="info">
          {actions.isPending && <p className={styles.muted}>Loading…</p>}
          {actions.error !== null && <p className={styles.error}>{actions.error.message}</p>}
          <ul className={styles.list}>
            {[...plugins].map(([id, count]) => (
              <li key={id}>
                <span>
                  {id}
                  {experimental.has(id) && (
                    <small className={styles.experimental}>
                      experimental: {experimental.get(id)}
                    </small>
                  )}
                </span>
                <span className={styles.muted}>
                  {count} action{count === 1 ? '' : 's'}
                </span>
              </li>
            ))}
          </ul>
        </Card>
        <Card title="Scheduled jobs" accent="gold">
          {jobs.error !== null && <p className={styles.error}>{jobs.error.message}</p>}
          <ul className={styles.list}>
            {(jobs.data?.jobs ?? []).map((j) => (
              <li key={j.name} title={j.description}>
                <span>{j.name}</span>
                <span className={styles.muted}>next {when(j.nextRunAt)}</span>
              </li>
            ))}
          </ul>
        </Card>
        <FindingsCard />
      </div>
    </>
  )
}
