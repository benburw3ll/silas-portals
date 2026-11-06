import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Card, Toggle } from '@silas/ui'
import { Actions, coreKey, Jobs, Plugins, PortalSwitches, useCoreGet } from './api.ts'
import styles from './Hub.module.css'

const when = (iso: string | null) => (iso === null ? 'never' : new Date(iso).toLocaleString())

/** What core has loaded, and the switch for each portal in this home. */
export function WidgetsPage() {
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
      <h1>Widgets</h1>
      <p className={styles.lead}>
        The plugins core has loaded. Each one with a widget gets its own window on the desktop.
      </p>
      <PortalsCard />
      <div className={styles.grid}>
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
      </div>
    </>
  )
}

const SWITCHES = '/v1/plugins/switches'

/**
 * Each portal's switch in this home (#201), as `cli plugins enable|disable` sets it. Core runs
 * only the portals that are on; a change restarts it a few seconds later, so every door and the
 * widget windows follow. Switching back within those seconds restarts nothing.
 */
function PortalsCard() {
  const client = useCore()
  const queryClient = useQueryClient()
  const switches = useCoreGet(SWITCHES, PortalSwitches)
  const save = useMutation<PortalSwitches, CoreError, { id: string; on: boolean }>({
    mutationFn: ({ id, on }) =>
      client.request('PATCH', `${SWITCHES}/${encodeURIComponent(id)}`, PortalSwitches, {
        body: { on },
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(coreKey(SWITCHES), data)
    },
  })
  const data = switches.data
  return (
    <Card title="Portals" accent="good">
      {switches.error !== null && <p className={styles.error}>{switches.error.message}</p>}
      <p className={styles.muted}>
        A portal that's off runs nothing: no jobs, tools, commands, alerts or widget window. Its
        data stays for when it's back on.
      </p>
      {data?.plugins.map((p) => (
        <div key={p.id} className={styles.group}>
          <label className={styles.line}>
            <Toggle
              checked={p.on}
              label={p.name}
              disabled={save.isPending}
              onChange={(on) => {
                save.mutate({ id: p.id, on })
              }}
            />
            {p.name}
            {p.devOnly && <span className={styles.muted}>dev only</span>}
            <span className={styles.muted}>
              {p.on === p.running
                ? p.on
                  ? 'on'
                  : 'off'
                : p.on
                  ? 'on after the restart'
                  : 'off after the restart'}
            </span>
          </label>
          <p className={styles.muted}>{p.description}</p>
          {p.experimental !== undefined && (
            <small className={styles.experimental}>experimental: {p.experimental}</small>
          )}
        </div>
      ))}
      {data?.restarting === true && (
        <p className={styles.ok} role="status">
          Saved. Core restarts in a few seconds to apply it; the hub and the widget windows close
          and open again.
        </p>
      )}
      {save.error !== null && (
        <p className={styles.error} role="alert">
          Not saved: {save.error.message}
        </p>
      )}
    </Card>
  )
}
