// The hub's Portals page (docs/design/v1-screens.md, section 7): every portal and its switch. Until
// the shelves of tiles land (#614), the switches card from the Widgets page, as it was (#613).
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Card, Toggle } from '@silas/ui'
import { coreKey, PortalSwitches, useCoreGet } from './api.ts'
import styles from './Hub.module.css'

export const SWITCHES = '/v1/plugins/switches'

export function PortalsPage() {
  return (
    <>
      <h1>Portals</h1>
      <p className={styles.lead}>Each portal in this home, and whether it runs.</p>
      <PortalsCard />
    </>
  )
}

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
