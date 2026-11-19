// The hub's Desktop page (docs/design/v1-screens.md, section 7, "Desktop"): the console's screen
// and the glance slots. The console is the only desktop and the scene its only mode (ADR-0039):
// no mode, gate style, size, belt, dock or widget-windows control is left. A portal's cluster and
// "Keep open on the desktop" are on its portal's page (#616, #700).
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Card } from '@silas/ui'
import { coreKey, GateSaved, Layout, useCoreGet } from './api.ts'
import own from './DesktopPage.module.css'
import { GlanceSlotsCard } from './GlanceSlotsCard.tsx'
import styles from './Hub.module.css'

export function DesktopPage() {
  return (
    <>
      <h1>Desktop</h1>
      <p className={styles.lead}>How Silas stands on the desktop: its screen and the slots.</p>
      <div className={own.board}>
        <ScreenCard />
        <GlanceSlotsCard />
      </div>
    </>
  )
}

const LAYOUT = '/v1/layout'

type ReportedMonitor = NonNullable<Layout['monitors']>['monitors'][number]

/**
 * The console's screen (#593): the monitor it stands on, the one line left of the gate's card,
 * saved as soon as it is chosen (PATCH /v1/layout/scene/gate { monitor }).
 */
function ScreenCard() {
  const client = useCore()
  const queryClient = useQueryClient()
  const layout = useCoreGet(LAYOUT, Layout)
  // Pending until the layout is read again, so the choice never flicks back to the old one.
  const save = useMutation<GateSaved, CoreError, string>({
    mutationFn: (monitor) =>
      client.request('PATCH', `${LAYOUT}/scene/gate`, GateSaved, { body: { monitor } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: coreKey(LAYOUT) }),
  })
  const saved = layout.data?.scene?.gate.monitor
  const monitors = layout.data?.monitors?.monitors ?? []
  return (
    <Card title="Screen">
      {layout.error !== null && <p className={styles.error}>{layout.error.message}</p>}
      {layout.isPending && <p className={styles.muted}>Loading…</p>}
      {saved !== undefined && (
        <MonitorLine
          saved={saved}
          // The choice while it is saved, then what core holds: after a refusal, the old one.
          value={(save.isPending ? save.variables : undefined) ?? saved}
          monitors={monitors}
          saving={save.isPending}
          onSave={(monitor) => {
            save.mutate(monitor)
          }}
        />
      )}
      {saved !== undefined && monitors.length === 0 && (
        <p className={styles.muted}>The shell reports monitors when it runs.</p>
      )}
      {save.isSuccess && (
        <p className={styles.ok} role="status">
          Saved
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

/** The monitor's choice: Primary, each monitor the shell reported, and a saved one not connected. */
function MonitorLine(props: {
  saved: string
  value: string
  monitors: ReportedMonitor[]
  saving: boolean
  onSave: (monitor: string) => void
}) {
  // A monitor that isn't connected now still shows, so the choice isn't lost unseen.
  const known = props.saved === 'primary' || props.monitors.some((m) => m.key === props.saved)
  return (
    <label className={own.line}>
      Monitor
      <select
        value={props.value}
        disabled={props.saving}
        onChange={(e) => {
          props.onSave(e.currentTarget.value)
        }}
      >
        <option value="primary">Primary</option>
        {props.monitors.map((m, i) => (
          <option key={m.key} value={m.key}>
            Monitor {i + 1} · {Math.round(m.work.w)}×{Math.round(m.work.h)}
            {m.primary ? ' (primary)' : ''}
          </option>
        ))}
        {!known && <option value={props.saved}>A monitor not connected now</option>}
      </select>
    </label>
  )
}
