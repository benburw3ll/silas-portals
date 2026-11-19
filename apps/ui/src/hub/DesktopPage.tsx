// The hub's Desktop page (docs/design/v1-screens.md, section 7, "Desktop"): how the desktop
// stands, as cards in three columns from 1,280 px, two from 900 px, one under it, with the belt
// across the foot (#613); a widget's own cluster and compact choice are on its portal's page (#616).
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Button, Card, Toggle } from '@silas/ui'
import { BeltEditor } from './BeltEditor.tsx'
import {
  type BeltPatch,
  CompactSaved,
  type CompactValue,
  coreKey,
  type Dock,
  DockSaved,
  type Gate,
  type GatePatch,
  type GateStyle,
  Layout,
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
  return (
    <>
      <h1>Desktop</h1>
      <p className={styles.lead}>How Silas stands on the desktop: the gate, the belt, the slots.</p>
      <div className={own.board}>
        <div className={own.first}>
          <ModeCard />
          <DockCard />
          <WidgetWindowsCard />
        </div>
        <div className={own.second}>
          <GateCard />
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

/**
 * Widget windows (#295): whether a widget is compact by default, kept in core's layout store. A
 * widget's own choice (Default, On, Off) is on its portal's page (#616).
 */
function WidgetWindowsCard() {
  const client = useCore()
  const queryClient = useQueryClient()
  const layout = useCoreGet(LAYOUT, Layout)
  const saveDefault = useMutation<CompactSaved, CoreError, CompactValue>({
    mutationFn: (value) =>
      client.request('PATCH', `${LAYOUT}/compact`, CompactSaved, { body: { default: value } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: coreKey(LAYOUT) }),
  })
  const compact = layout.data?.compact
  return (
    <Card title="Widget windows" accent="info">
      {layout.error !== null && <p className={styles.error}>{layout.error.message}</p>}
      <p className={styles.muted}>
        A compact widget is one line until the mouse is over it. A portal’s page can say otherwise
        for its own widget.
      </p>
      {compact !== undefined && (
        <label className={styles.line}>
          <Toggle
            checked={compact.default === 'on'}
            label="Compact by default"
            disabled={saveDefault.isPending}
            onChange={(on) => {
              saveDefault.mutate(on ? 'on' : 'off')
            }}
          />
          Compact by default
        </label>
      )}
      {saveDefault.error !== null && (
        <p className={styles.error} role="alert">
          Not saved: {saveDefault.error.message}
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
  { value: 'console', label: 'Console' },
]

/**
 * The gate (#593): its monitor, its style and its size. The size slider follows the style: the
 * door's share of its full size, or the classic ring's diameter; the console (#694) has no size,
 * so no slider, and a size moved before switching to it is not sent. "Save gate" sends only the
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
  const sized = style !== 'console'
  const patch: GatePatch = {
    ...(monitor === saved ? {} : { monitor }),
    ...(style === gate.style ? {} : { style }),
    ...(!sized || doorScale === gate.doorScale ? {} : { doorScale }),
    ...(!sized || idleSize === gate.idleSize ? {} : { idleSize }),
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
      {!sized && (
        <p className={styles.muted}>
          A status strip, a rail with a row per portal and a pane. The door&apos;s art is not drawn.
        </p>
      )}
      {sized && (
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
