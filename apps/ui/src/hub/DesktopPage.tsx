// The hub's Desktop page (docs/design/v1-screens.md, section 7, "Desktop"): how the desktop
// stands, as cards in three columns from 1,280 px, two from 900 px, one under it, with the belt
// across the foot. The cards came from the Widgets page unchanged in what they do (#613).
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Button, Card, Toggle } from '@silas/ui'
import { BeltEditor } from './BeltEditor.tsx'
import {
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
  Layout,
  Plugins,
  PortalSwitches,
  type SceneMode,
  SceneSaved,
  useCoreGet,
} from './api.ts'
import own from './DesktopPage.module.css'
import { GlanceSlotsCard } from './GlanceSlotsCard.tsx'
import styles from './Hub.module.css'
import { SWITCHES } from './PortalsPage.tsx'

export function DesktopPage() {
  const plugins = useCoreGet('/v1/plugins', Plugins)
  const names = new Map((plugins.data?.plugins ?? []).map((p) => [p.id, p.name]))
  return (
    <>
      <h1>Desktop</h1>
      <p className={styles.lead}>How Silas stands on the desktop: the gate, the belt, the slots.</p>
      <div className={own.board}>
        <div className={own.first}>
          <ModeCard />
          <DockCard />
          <CompactCard names={names} />
        </div>
        <div className={own.second}>
          <GateCard />
          <ClustersCard names={names} />
        </div>
        <div className={own.third}>
          <GlanceSlotsCard />
        </div>
        <div className={own.foot}>
          <BeltCard />
        </div>
      </div>
    </>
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

/** A PATCH to the layout's scene settings, which then reads the layout again. */
function useSceneSave<V>(part: 'mode' | 'gate' | 'belt') {
  const client = useCore()
  const queryClient = useQueryClient()
  return useMutation<SceneSaved, CoreError, V>({
    mutationFn: (body) => client.request('PATCH', `${LAYOUT}/scene/${part}`, SceneSaved, { body }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: coreKey(LAYOUT) }),
  })
}

/** "Saved" or "Not saved: <why>" under a card's form. */
function SaveLine({ ok, error }: { ok: boolean; error: CoreError | null }) {
  if (error !== null) {
    return (
      <p className={styles.error} role="alert">
        Not saved: {error.message}
      </p>
    )
  }
  return ok ? (
    <p className={styles.ok} role="status">
      Saved
    </p>
  ) : null
}

/**
 * The desktop's mode (#387, ADR-0030): today's widget windows or the scene. A new mode restarts
 * core, and the shell opens the new mode's windows when it is back.
 */
function ModeCard() {
  const layout = useCoreGet(LAYOUT, Layout)
  const save = useSceneSave<{ mode: SceneMode }>('mode')
  const scene = layout.data?.scene
  return (
    <Card title="Mode" accent="gold">
      {layout.error !== null && <p className={styles.error}>{layout.error.message}</p>}
      {layout.isPending && <p className={styles.muted}>Loading…</p>}
      {scene !== undefined && (
        <>
          <span role="group" aria-label="Desktop mode" className={own.choices}>
            {MODE_CHOICES.map((choice) => (
              <Button
                key={choice.value}
                aria-pressed={scene.mode === choice.value}
                disabled={save.isPending}
                onClick={() => {
                  if (scene.mode !== choice.value) save.mutate({ mode: choice.value })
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
        </>
      )}
      <SaveLine ok={save.isSuccess} error={save.error} />
    </Card>
  )
}

/** The gate (#593): its monitor, its style and its size. */
function GateCard() {
  const layout = useCoreGet(LAYOUT, Layout)
  const save = useSceneSave<GatePatch>('gate')
  const gate = layout.data?.scene?.gate
  return (
    <Card title="Gate" accent="gold">
      {layout.error !== null && <p className={styles.error}>{layout.error.message}</p>}
      {layout.isPending && <p className={styles.muted}>Loading…</p>}
      {gate !== undefined && (
        <GateForm
          key={JSON.stringify(gate)}
          gate={gate}
          monitors={layout.data?.monitors?.monitors ?? []}
          saving={save.isPending}
          onSave={(patch) => {
            save.mutate(patch)
          }}
        />
      )}
      <SaveLine ok={save.isSuccess} error={save.error} />
    </Card>
  )
}

/** The belt on a small door (#596), whatever the gate's style; its editor says what it saved. */
function BeltCard() {
  const layout = useCoreGet(LAYOUT, Layout)
  const switches = useCoreGet(SWITCHES, PortalSwitches)
  const save = useSceneSave<BeltPatch>('belt')
  const belt = layout.data?.scene?.belt
  return (
    <Card title="Belt" accent="gold">
      {layout.error !== null && <p className={styles.error}>{layout.error.message}</p>}
      {layout.isPending && <p className={styles.muted}>Loading…</p>}
      {belt !== undefined && (
        <BeltEditor
          belt={belt}
          portals={(switches.data?.plugins ?? []).filter((p) => p.widget)}
          onSave={(patch) => save.mutateAsync(patch)}
        />
      )}
    </Card>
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
