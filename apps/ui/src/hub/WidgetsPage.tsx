import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Button, Card, Toggle } from '@silas/ui'
import {
  Actions,
  type BeltPatch,
  type Cluster,
  CLUSTERS,
  ClusterSaved,
  CompactSaved,
  type CompactValue,
  coreKey,
  type Dock,
  DockSaved,
  type Gate,
  type GatePatch,
  type GateStyle,
  Jobs,
  Layout,
  Plugins,
  PortalSwitches,
  type SceneMode,
  SceneSaved,
  useCoreGet,
} from './api.ts'
import { GlanceSlotsCard } from './GlanceSlotsCard.tsx'
import styles from './Hub.module.css'
import own from './WidgetsPage.module.css'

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
      <DesktopCard />
      <GlanceSlotsCard />
      <PortalsCard />
      <div className={styles.grid}>
        <ClustersCard names={new Map((loaded.data?.plugins ?? []).map((p) => [p.id, p.name]))} />
        <DockCard />
      </div>
      <CompactCard names={new Map((loaded.data?.plugins ?? []).map((p) => [p.id, p.name]))} />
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

const LAYOUT = '/v1/layout'

/** The headings of the three clusters (docs/design/v1-screens.md, section 2). */
const CLUSTER_TITLE: Record<Cluster, string> = { home: 'Home', body: 'Body', mind: 'Mind & tools' }

/**
 * The desktop widgets in their clusters (#294). The cluster sets the order the shell's Tidy
 * stacks them in, Home at the top; moving a widget here moves nothing until the next tidy.
 */
function ClustersCard({ names }: { names: Map<string, string> }) {
  const client = useCore()
  const queryClient = useQueryClient()
  const layout = useCoreGet(LAYOUT, Layout)
  const plugins = useCoreGet('/v1/plugins', Plugins)
  const save = useMutation<ClusterSaved, CoreError, { widget: string; cluster: Cluster }>({
    mutationFn: ({ widget, cluster }) =>
      client.request('PATCH', `${LAYOUT}/${encodeURIComponent(widget)}/cluster`, ClusterSaved, {
        body: { cluster },
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: coreKey(LAYOUT) }),
  })
  const data = layout.data
  const saved = new Map((data?.widgets ?? []).map((w) => [w.widget, w.cluster]))
  const clusterOf = (id: string): Cluster => saved.get(id) ?? data?.defaultClusters[id] ?? 'body'
  const widgets = (plugins.data?.plugins ?? []).filter((p) => p.widget).map((p) => p.id)
  return (
    <Card title="Desktop clusters" accent="info">
      {layout.error !== null && <p className={styles.error}>{layout.error.message}</p>}
      <p className={styles.muted}>
        Tidy widgets (the tray) stacks them down the dock in this order: Home first, then Body, then
        Mind &amp; tools.
      </p>
      {data !== undefined &&
        CLUSTERS.map((c) => (
          <section key={c} aria-label={CLUSTER_TITLE[c]}>
            <h3 className={styles.section}>{CLUSTER_TITLE[c]}</h3>
            <ul className={styles.list}>
              {widgets
                .filter((id) => clusterOf(id) === c)
                .map((id) => {
                  const name = names.get(id) ?? id
                  return (
                    <li key={id}>
                      <span>{name}</span>
                      <select
                        aria-label={`Cluster for ${name}`}
                        value={c}
                        disabled={save.isPending}
                        onChange={(e) => {
                          const value = e.currentTarget.value
                          const cluster = CLUSTERS.find((k) => k === value)
                          if (cluster !== undefined) save.mutate({ widget: id, cluster })
                        }}
                      >
                        {CLUSTERS.map((k) => (
                          <option key={k} value={k}>
                            {CLUSTER_TITLE[k]}
                          </option>
                        ))}
                      </select>
                    </li>
                  )
                })}
            </ul>
          </section>
        ))}
      {save.error !== null && (
        <p className={styles.error} role="alert">
          Not saved: {save.error.message}
        </p>
      )}
    </Card>
  )
}

/** Each widget's choice: follow the default (null), or on or off whatever the default is. */
const COMPACT_CHOICES: readonly { value: CompactValue | null; label: string }[] = [
  { value: null, label: 'Default' },
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' },
]

/**
 * Compact widgets (#295): the default and each widget's override, kept in core's layout store.
 * A widget follows the default until it's set here; Default clears its override again.
 */
function CompactCard({ names }: { names: Map<string, string> }) {
  const client = useCore()
  const queryClient = useQueryClient()
  const layout = useCoreGet(LAYOUT, Layout)
  const plugins = useCoreGet('/v1/plugins', Plugins)
  const done = () => queryClient.invalidateQueries({ queryKey: coreKey(LAYOUT) })
  const saveDefault = useMutation<CompactSaved, CoreError, CompactValue>({
    mutationFn: (value) =>
      client.request('PATCH', `${LAYOUT}/compact`, CompactSaved, { body: { default: value } }),
    onSuccess: done,
  })
  const save = useMutation<
    CompactSaved,
    CoreError,
    { widget: string; compact: CompactValue | null }
  >({
    mutationFn: ({ widget, compact }) =>
      client.request('PATCH', `${LAYOUT}/${encodeURIComponent(widget)}/compact`, CompactSaved, {
        body: { compact },
      }),
    onSuccess: done,
  })
  const compact = layout.data?.compact
  const widgets = (plugins.data?.plugins ?? []).filter((p) => p.widget).map((p) => p.id)
  const saving = save.isPending || saveDefault.isPending
  const error = save.error ?? saveDefault.error
  return (
    <Card title="Compact widgets" accent="info">
      {layout.error !== null && <p className={styles.error}>{layout.error.message}</p>}
      <p className={styles.muted}>A compact widget is one line until the mouse is over it.</p>
      {compact !== undefined && (
        <>
          <label className={styles.line}>
            <Toggle
              checked={compact.default === 'on'}
              label="Compact by default"
              disabled={saving}
              onChange={(on) => {
                saveDefault.mutate(on ? 'on' : 'off')
              }}
            />
            Compact by default
          </label>
          <ul className={styles.list}>
            {widgets.map((id) => {
              const name = names.get(id) ?? id
              const current = compact.widgets[id] ?? null
              return (
                <li key={id}>
                  <span>{name}</span>
                  <span role="group" aria-label={`Compact for ${name}`} className={own.choices}>
                    {COMPACT_CHOICES.map((choice) => (
                      <Button
                        key={choice.label}
                        variant={current === choice.value ? 'primary' : 'default'}
                        aria-pressed={current === choice.value}
                        disabled={saving}
                        onClick={() => {
                          if (current !== choice.value) {
                            save.mutate({ widget: id, compact: choice.value })
                          }
                        }}
                      >
                        {choice.label}
                      </Button>
                    ))}
                  </span>
                </li>
              )
            })}
          </ul>
        </>
      )}
      {error !== null && (
        <p className={styles.error} role="alert">
          Not saved: {error.message}
        </p>
      )}
    </Card>
  )
}

const MODE_CHOICES: readonly { value: SceneMode; label: string }[] = [
  { value: 'windows', label: 'Widget windows' },
  { value: 'scene', label: 'Scene' },
]

/**
 * The desktop (#387, ADR-0030): today's widget windows or the scene, and the gate's monitor. A
 * new mode restarts core, and the shell opens the new mode's windows when it is back.
 */
function DesktopCard() {
  const client = useCore()
  const queryClient = useQueryClient()
  const layout = useCoreGet(LAYOUT, Layout)
  const done = () => queryClient.invalidateQueries({ queryKey: coreKey(LAYOUT) })
  const saveMode = useMutation<SceneSaved, CoreError, SceneMode>({
    mutationFn: (mode) =>
      client.request('PATCH', `${LAYOUT}/scene/mode`, SceneSaved, { body: { mode } }),
    onSuccess: done,
  })
  const saveGate = useMutation<SceneSaved, CoreError, GatePatch>({
    mutationFn: (gate) =>
      client.request('PATCH', `${LAYOUT}/scene/gate`, SceneSaved, { body: gate }),
    onSuccess: done,
  })
  const switches = useCoreGet(SWITCHES, PortalSwitches)
  const saveBelt = useMutation<SceneSaved, CoreError, BeltPatch>({
    mutationFn: (belt) =>
      client.request('PATCH', `${LAYOUT}/scene/belt`, SceneSaved, { body: belt }),
    onSuccess: done,
  })
  const scene = layout.data?.scene
  const error = saveMode.error ?? saveGate.error ?? saveBelt.error
  return (
    <Card title="Desktop" accent="gold">
      {layout.error !== null && <p className={styles.error}>{layout.error.message}</p>}
      {layout.isPending && <p className={styles.muted}>Loading…</p>}
      {scene !== undefined && (
        <>
          <span role="group" aria-label="Desktop mode" className={own.choices}>
            {MODE_CHOICES.map((choice) => (
              <Button
                key={choice.value}
                aria-pressed={scene.mode === choice.value}
                disabled={saveMode.isPending}
                onClick={() => {
                  if (scene.mode !== choice.value) saveMode.mutate(choice.value)
                }}
              >
                {choice.label}
              </Button>
            ))}
          </span>
          <p className={styles.muted}>
            Switching restarts core; the widgets come back in the new mode in a few seconds. The
            hotkey and the tray&apos;s Open hub keep working in both modes.
          </p>
          <GateForm
            key={JSON.stringify(scene.gate)}
            gate={scene.gate}
            monitors={layout.data?.monitors?.monitors ?? []}
            saving={saveGate.isPending}
            onSave={(patch) => {
              saveGate.mutate(patch)
            }}
          />
          <BeltForm
            key={scene.belt.limit}
            belt={scene.belt}
            portals={(switches.data?.plugins ?? []).filter((p) => p.widget)}
            saving={saveBelt.isPending}
            onSave={(patch) => {
              saveBelt.mutate(patch)
            }}
          />
        </>
      )}
      {(saveMode.isSuccess || saveGate.isSuccess || saveBelt.isSuccess) && error === null && (
        <p className={styles.ok} role="status">
          Saved
        </p>
      )}
      {error !== null && (
        <p className={styles.error} role="alert">
          Not saved: {error.message}
        </p>
      )}
    </Card>
  )
}

/**
 * The scene's belt (#390): how many orbs, and which portals in which order, the same list the
 * scene's collection marks "Equipped". Each change saves at once; a portal that is off can't be
 * equipped. The scene page itself writes nothing (ADR-0030), so this is where the belt changes.
 */
function BeltForm({
  belt,
  portals,
  saving,
  onSave,
}: {
  belt: { limit: number; order: string[] }
  portals: { id: string; name: string; on: boolean }[]
  saving: boolean
  onSave: (patch: BeltPatch) => void
}) {
  const [limit, setLimit] = useState(belt.limit)
  const names = new Map(portals.map((p) => [p.id, p.name]))
  const order = belt.order
  const rest = portals.filter((p) => !order.includes(p.id))
  const full = order.length >= belt.limit
  const swap = (i: number, j: number) => {
    onSave({ order: order.map((id, k) => (k === i ? order[j] : k === j ? order[i] : id) ?? id) })
  }
  return (
    <div className={styles.form}>
      <h3>The belt</h3>
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault()
          onSave({ limit })
        }}
      >
        <label className={styles.field}>
          Orbs on the belt
          <input
            type="number"
            min={1}
            max={12}
            value={limit}
            onChange={(e) => {
              setLimit(Number(e.currentTarget.value))
            }}
          />
        </label>
        <div>
          <Button type="submit" disabled={saving || limit === belt.limit || !(limit >= 1)}>
            Save limit
          </Button>
        </div>
      </form>
      <ol aria-label="On the belt" className={styles.list}>
        {order.map((id, i) => {
          const name = names.get(id) ?? id
          return (
            <li key={id}>
              <span>{name}</span>
              <span className={own.choices}>
                <Button
                  aria-label={`Move ${name} up`}
                  disabled={saving || i === 0}
                  onClick={() => {
                    swap(i, i - 1)
                  }}
                >
                  Up
                </Button>
                <Button
                  aria-label={`Move ${name} down`}
                  disabled={saving || i === order.length - 1}
                  onClick={() => {
                    swap(i, i + 1)
                  }}
                >
                  Down
                </Button>
                <Button
                  aria-label={`Unequip ${name}`}
                  disabled={saving}
                  onClick={() => {
                    onSave({ order: order.filter((o) => o !== id) })
                  }}
                >
                  Unequip
                </Button>
              </span>
            </li>
          )
        })}
      </ol>
      {order.length === 0 && <p className={styles.muted}>No orbs: equip a portal below.</p>}
      <ul aria-label="In the collection only" className={styles.list}>
        {rest.map((p) => (
          <li key={p.id}>
            <span>{p.name}</span>
            {p.on ? (
              <Button
                aria-label={`Equip ${p.name}`}
                disabled={saving || full}
                onClick={() => {
                  onSave({ order: [...order, p.id] })
                }}
              >
                Equip
              </Button>
            ) : (
              <span className={styles.muted}>Off</span>
            )}
          </li>
        ))}
      </ul>
      {full && rest.some((p) => p.on) && (
        <p className={styles.muted}>The belt is full: raise the limit or unequip one first.</p>
      )}
    </div>
  )
}

const GATE_STYLE_CHOICES: readonly { value: GateStyle; label: string }[] = [
  { value: 'door', label: 'Tower door' },
  { value: 'classic', label: 'Classic' },
]

/**
 * The gate (#593): its monitor, its style and its size. The size slider follows the style: the
 * door's share of its full size, or the classic ring's diameter. "Save gate" sends only the
 * fields that changed, in one PATCH.
 */
function GateForm({
  gate,
  monitors,
  saving,
  onSave,
}: {
  gate: Gate
  monitors: ReportedMonitor[]
  saving: boolean
  onSave: (patch: GatePatch) => void
}) {
  const saved = gate.monitor
  const [monitor, setMonitor] = useState(saved)
  const [style, setStyle] = useState(gate.style)
  const [doorScale, setDoorScale] = useState(gate.doorScale)
  const [idleSize, setIdleSize] = useState(gate.idleSize)
  // A gate monitor that isn't connected now still shows, so the choice isn't lost unseen.
  const known = saved === 'primary' || monitors.some((m) => m.key === saved)
  const patch: GatePatch = {
    ...(monitor === saved ? {} : { monitor }),
    ...(style === gate.style ? {} : { style }),
    ...(doorScale === gate.doorScale ? {} : { doorScale }),
    ...(idleSize === gate.idleSize ? {} : { idleSize }),
  }
  const door = style === 'door'
  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault()
        onSave(patch)
      }}
    >
      <label className={styles.field}>
        The gate&apos;s monitor
        <select
          value={monitor}
          onChange={(e) => {
            setMonitor(e.currentTarget.value)
          }}
        >
          <option value="primary">Primary</option>
          {monitors.map((m, i) => (
            <option key={m.key} value={m.key}>
              Monitor {i + 1} · {Math.round(m.work.w)}×{Math.round(m.work.h)}
              {m.primary ? ' (primary)' : ''}
            </option>
          ))}
          {!known && <option value={saved}>A monitor not connected now</option>}
        </select>
      </label>
      {monitors.length === 0 && (
        <p className={styles.muted}>The shell reports monitors when it runs.</p>
      )}
      <label className={styles.field}>
        Gate style
        <select
          value={style}
          onChange={(e) => {
            setStyle(e.currentTarget.value as GateStyle)
          }}
        >
          {GATE_STYLE_CHOICES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      <label className={styles.field}>
        Gate size{' '}
        <span className={styles.muted}>
          {door ? `${String(Math.round(doorScale * 100))}%` : `${String(idleSize)} px`}
        </span>
        <input
          type="range"
          min={door ? 0.8 : 400}
          max={door ? 1.2 : 900}
          step={door ? 0.05 : 10}
          value={door ? doorScale : idleSize}
          onChange={(e) => {
            const v = Number(e.currentTarget.value)
            if (door) setDoorScale(Math.round(v * 100) / 100)
            else setIdleSize(Math.round(v))
          }}
        />
      </label>
      {/* Until the shell and the scene page draw the door (#594, #595), which remove this line. */}
      {door && (
        <p className={styles.muted}>
          The desktop draws the tower door once the next update builds it; until then it shows the
          classic gate at its classic size.
        </p>
      )}
      <div>
        <Button
          type="submit"
          variant="primary"
          disabled={saving || Object.keys(patch).length === 0}
        >
          Save gate
        </Button>
      </div>
    </form>
  )
}

/**
 * The dock (#294): the monitor, the edge and the gap the widgets stack down, on a first run, a
 * monitor setup with no saved places, and the tray's Tidy widgets. Saving moves nothing.
 */
function DockCard() {
  const client = useCore()
  const queryClient = useQueryClient()
  const layout = useCoreGet(LAYOUT, Layout)
  // Here, not in the form: the form starts over when the saved dock changes, and the "Saved"
  // note must outlast that.
  const save = useMutation<DockSaved, CoreError, Dock>({
    mutationFn: (body) => client.request('PATCH', `${LAYOUT}/dock`, DockSaved, { body }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: coreKey(LAYOUT) }),
  })
  const data = layout.data
  return (
    <Card title="Dock" accent="gold">
      {layout.error !== null && <p className={styles.error}>{layout.error.message}</p>}
      {layout.isPending && <p className={styles.muted}>Loading…</p>}
      {data !== undefined && (
        <DockForm
          key={JSON.stringify(data.dock)}
          dock={data.dock}
          monitors={data.monitors?.monitors ?? []}
          saving={save.isPending}
          onSave={(dock) => {
            save.mutate(dock)
          }}
        />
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

type ReportedMonitor = NonNullable<Layout['monitors']>['monitors'][number]

function DockForm({
  dock,
  monitors,
  saving,
  onSave,
}: {
  dock: Dock
  monitors: ReportedMonitor[]
  saving: boolean
  onSave: (dock: Dock) => void
}) {
  const [monitor, setMonitor] = useState(dock.monitor)
  const [edge, setEdge] = useState(dock.edge)
  // The box's own text, so clearing it is allowed while typing; empty means no gap.
  const [gapText, setGapText] = useState(String(dock.gap))
  const gap = gapText.trim() === '' ? 0 : Number(gapText)
  const gapOk = Number.isInteger(gap) && gap >= 0 && gap <= 64
  // A docked monitor that isn't connected now still shows, so saving keeps it.
  const known = dock.monitor === 'primary' || monitors.some((m) => m.key === dock.monitor)
  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault()
        if (gapOk) onSave({ monitor, edge, gap })
      }}
    >
      <div className={own.fields}>
        <label className={styles.field}>
          Monitor
          <select
            value={monitor}
            onChange={(e) => {
              setMonitor(e.currentTarget.value)
            }}
          >
            <option value="primary">Primary</option>
            {monitors.map((m, i) => (
              <option key={m.key} value={m.key}>
                Monitor {i + 1} · {Math.round(m.work.w)}×{Math.round(m.work.h)}
                {m.primary ? ' (primary)' : ''}
              </option>
            ))}
            {!known && <option value={dock.monitor}>A monitor not connected now</option>}
          </select>
        </label>
        <label className={styles.field}>
          Edge
          <select
            value={edge}
            onChange={(e) => {
              setEdge(e.currentTarget.value === 'left' ? 'left' : 'right')
            }}
          >
            <option value="right">Right</option>
            <option value="left">Left</option>
          </select>
        </label>
        <label className={styles.field}>
          Gap (px)
          <input
            type="number"
            min={0}
            max={64}
            step={1}
            value={gapText}
            aria-invalid={!gapOk}
            onChange={(e) => {
              setGapText(e.currentTarget.value)
            }}
          />
        </label>
      </div>
      {!gapOk && <p className={styles.error}>The gap is a whole number from 0 to 64.</p>}
      {monitors.length === 0 && (
        <p className={styles.muted}>The shell reports monitors when it runs.</p>
      )}
      <div>
        <Button type="submit" variant="primary" disabled={saving || !gapOk}>
          Save dock
        </Button>
      </div>
    </form>
  )
}
