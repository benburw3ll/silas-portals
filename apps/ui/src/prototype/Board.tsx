// The board (ADR-0035, docs/design/desktop-board.md) at logical px on a frame the size of one of
// the owner's monitor shapes, with 9, 12 or 20 synthetic portals: prototype.html?board. Dev only
// (#497). All state is in the URL hash, so a link reproduces a view.
import { useEffect, useMemo, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { BOARD, placeBoard, portalName, syntheticClusters, zoneFor } from './board.ts'
import { MONITORS, placeScene, workArea, type Rect } from './geometry.ts'
import s from './prototype.module.css'

const BARS = ['bottom', 'top', 'left', 'right'] as const
type Bar = (typeof BARS)[number]
const DEFAULTS = {
  frame: 'landscape' as keyof typeof MONITORS,
  portals: 9,
  scale: 1.25,
  dpi: 0,
  bar: 'bottom' as Bar,
  hidden: [] as string[],
  zoom: 'fit' as 'fit' | '1',
}
type State = typeof DEFAULTS
const ALLOWED: Record<string, readonly string[] | undefined> = {
  frame: Object.keys(MONITORS),
  bar: BARS,
  zoom: ['fit', '1'],
}
const COUNTS = [9, 12, 20]
const DPIS = [1, 1.25, 1.5]

/** The hash as state; anything unreadable falls back to its default. */
function parse(hash: string): State {
  const q = new URLSearchParams(hash.slice(1))
  const num = (k: string, d: number, ok: (n: number) => boolean) => {
    const n = Number(q.get(k) ?? Number.NaN)
    return Number.isFinite(n) && ok(n) ? n : d
  }
  const pick = <T extends string>(k: string, d: T): T => {
    const v = q.get(k)
    return v !== null && ALLOWED[k]?.includes(v) === true ? (v as T) : d
  }
  return {
    frame: pick('frame', DEFAULTS.frame),
    portals: num('portals', DEFAULTS.portals, (n) => COUNTS.includes(n)),
    scale: num('scale', DEFAULTS.scale, (n) => n >= BOARD.minScale && n <= BOARD.maxScale),
    dpi: num('dpi', DEFAULTS.dpi, (n) => n === 0 || DPIS.includes(n)),
    bar: pick('bar', DEFAULTS.bar),
    hidden: (q.get('hidden') ?? '').split(',').filter((id) => /^example-portal-\d+$/.test(id)),
    zoom: pick('zoom', DEFAULTS.zoom),
  }
}

const set = (state: State, patch: Partial<State>) => {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries({ ...state, ...patch })) {
    q.set(k, Array.isArray(v) ? v.join(',') : String(v))
  }
  // Replaced, not pushed: a slider's every tick would otherwise be a history entry.
  history.replaceState(null, '', `#${q.toString()}`)
  window.dispatchEvent(new HashChangeEvent('hashchange'))
}

const on = (event: string) => (cb: () => void) => {
  window.addEventListener(event, cb)
  return () => {
    window.removeEventListener(event, cb)
  }
}
const onHash = on('hashchange')
const onResize = on('resize')

const at = (r: Rect): CSSProperties => ({ left: r.x, top: r.y, width: r.width, height: r.height })
const show = (r: Rect) => [r.x, r.y, r.width, r.height].map(Math.round).join(', ')
const short = (id: string) => `P${id.replace('example-portal-', '')}`

/** The strip of the frame the work area leaves: the taskbar, on its side. */
function taskbar(frame: { width: number; height: number }, wa: Rect): Rect {
  if (wa.y > 0) return { x: 0, y: 0, width: frame.width, height: wa.y }
  if (wa.x > 0) return { x: 0, y: 0, width: wa.x, height: frame.height }
  if (wa.width < frame.width) {
    return { x: wa.width, y: 0, width: frame.width - wa.width, height: frame.height }
  }
  return { x: 0, y: wa.height, width: frame.width, height: frame.height - wa.height }
}

export function Board() {
  const hash = useSyncExternalStore(onHash, () => location.hash)
  const room = useSyncExternalStore(onResize, () => window.innerWidth - 360)
  const st = useMemo(() => parse(hash), [hash])
  const [outlined, setOutlined] = useState<string | null>(null)
  useEffect(() => {
    if (outlined === null) return
    const t = setTimeout(() => {
      setOutlined(null)
    }, 1200)
    return () => {
      clearTimeout(t)
    }
  }, [outlined])

  const mon = MONITORS[st.frame]
  // Computed once per view, not on every render (a slider's tick is one view).
  const { wa, W, H, ids, hidden, zone, scene, plan } = useMemo(() => {
    const dpi = st.dpi === 0 ? mon.scale : st.dpi
    const wa = workArea(mon, dpi, st.bar)
    const clusters = syntheticClusters(st.portals)
    const ids = clusters.flatMap((c) => c.widgets.map((w) => w.id))
    const hidden = st.hidden.filter((id) => ids.includes(id))
    const zone = zoneFor(wa, st.portals)
    const orbs = Math.min(st.portals, 12)
    return {
      wa,
      W: Math.round(mon.width / dpi),
      H: Math.round(mon.height / dpi),
      ids,
      hidden,
      zone,
      scene: placeScene({ workArea: wa, gate: 620, cap: 1.11, slots: 0, orbs }),
      plan: placeBoard({ workArea: wa, zone, clusters, scale: st.scale, hidden }),
    }
  }, [st, mon])
  // Fit the frame's width beside the controls, never below a tenth.
  const zoom = st.zoom === '1' ? 1 : Math.min(1, Math.max(0.1, room / W))
  const hide = (id: string) => () => {
    set(st, { hidden: [...hidden, id] })
  }
  // An orb shows its hidden widget again; on a shown one it outlines the widget for a moment.
  const orb = (id: string) => () => {
    if (hidden.includes(id)) set(st, { hidden: hidden.filter((h) => h !== id) })
    else setOutlined(id)
  }
  const toggle = (id: string) => () => {
    set(st, {
      hidden: hidden.includes(id) ? hidden.filter((h) => h !== id) : [...hidden, id],
    })
  }
  const names = (list: readonly string[]) => list.map(portalName).join(', ') || 'none'

  return (
    <div className={s.page} data-wb-family="glass">
      <form className={s.controls} aria-label="Board controls">
        <label>
          Monitor shape
          <select
            value={st.frame}
            onChange={(e) => {
              set(st, { frame: e.target.value as State['frame'], dpi: 0 })
            }}
          >
            <option value="landscape">Landscape, 2560 × 1440 px</option>
            <option value="portrait">Portrait, 2160 × 3840 px</option>
          </select>
        </label>
        <label>
          Display scaling
          <select
            value={String(st.dpi)}
            onChange={(e) => {
              set(st, { dpi: Number(e.target.value) })
            }}
          >
            <option value="0">{`The monitor's own (${String(mon.scale * 100)}%)`}</option>
            {DPIS.map((d) => (
              <option key={d} value={String(d)}>{`${String(d * 100)}%`}</option>
            ))}
          </select>
        </label>
        <label>
          Taskbar
          <select
            value={st.bar}
            onChange={(e) => {
              set(st, { bar: e.target.value as Bar })
            }}
          >
            {BARS.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </label>
        <label>
          Portals
          <select
            value={String(st.portals)}
            onChange={(e) => {
              set(st, { portals: Number(e.target.value), hidden: [] })
            }}
          >
            {COUNTS.map((n) => (
              <option key={n} value={String(n)}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label>
          {`Board scale ${st.scale.toFixed(2)}`}
          <input
            type="range"
            min={BOARD.minScale}
            max={BOARD.maxScale}
            step={0.05}
            value={st.scale}
            onChange={(e) => {
              set(st, { scale: Number(e.target.value) })
            }}
          />
        </label>
        <fieldset>
          <legend>Hidden (board.hidden)</legend>
          {ids.map((id) => (
            <label key={id}>
              <input type="checkbox" checked={hidden.includes(id)} onChange={toggle(id)} />{' '}
              {portalName(id)}
            </label>
          ))}
        </fieldset>
        <label>
          Zoom
          <select
            value={st.zoom}
            onChange={(e) => {
              set(st, { zoom: e.target.value as State['zoom'] })
            }}
          >
            <option value="fit">fit</option>
            <option value="1">100% (logical px)</option>
          </select>
        </label>
      </form>

      <div className={s.stage}>
        <div style={{ width: W * zoom, height: H * zoom }}>
          <div
            className={s.frame}
            data-frame
            style={{ width: W, height: H, transform: `scale(${String(zoom)})` }}
          >
            <div className={s.taskbar} style={at(taskbar({ width: W, height: H }, wa))} />
            <div className={s.zone} style={at(zone)} />
            {plan.panels.map((p) => (
              <section key={p.cluster} className={s.panel} style={at(p.rect)} aria-label={p.name}>
                <h2>{p.name}</h2>
              </section>
            ))}
            {plan.widgets.map((w) => (
              <article
                key={w.id}
                className={`${s.widget} ${w.folded ? s.folded : ''} ${outlined === w.id ? s.outlined : ''}`}
                style={at(w.rect)}
                aria-label={portalName(w.id)}
              >
                <strong>{portalName(w.id)}</strong>
                <span>
                  {w.folded
                    ? 'Folded: its compact line'
                    : `Full body · ${String(Math.round(w.rect.height))} px`}
                </span>
                <button type="button" aria-label={`Hide ${portalName(w.id)}`} onClick={hide(w.id)}>
                  ×
                </button>
              </article>
            ))}
            <div
              className={s.ring}
              style={{ ...at(scene.gate), borderWidth: scene.gate.width * 0.14 }}
            />
            {scene.orbs.map((r, i) => {
              const id = ids[i]
              if (id === undefined) return null
              const dim = hidden.includes(id)
              return (
                <div key={id} className={`${s.orb} ${dim ? s.dim : ''}`} style={at(r)}>
                  <button
                    type="button"
                    title={`${portalName(id)}${dim ? ' (hidden: click to show)' : ''}`}
                    onClick={orb(id)}
                  >
                    {short(id)}
                  </button>
                </div>
              )
            })}
          </div>
        </div>
        <dl className={s.readout}>
          <dt>Work area</dt>
          <dd>{show(wa)}</dd>
          <dt>Orb zone (with labels)</dt>
          <dd>{show(zone)}</dd>
          <dt>{`Board (${plan.shape})`}</dt>
          <dd>{show(plan.area)}</dd>
          <dt>Column height</dt>
          <dd>{Math.round(plan.column)}</dd>
          <dt>Shown</dt>
          <dd>{`${String(plan.widgets.length - plan.folded.length)} full, ${String(plan.folded.length)} folded, ${String(plan.left.length)} left off, ${String(hidden.length)} hidden`}</dd>
          <dt>Folded (last first)</dt>
          <dd>{names(plan.folded)}</dd>
          <dt>Left off (no window)</dt>
          <dd>{names(plan.left)}</dd>
          <dt>Collection</dt>
          <dd>{`${String(Math.max(0, st.portals - 12))} portals past the 12 orbs`}</dd>
        </dl>
      </div>
    </div>
  )
}
