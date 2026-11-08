// The scene at logical px on a frame the size of one of the owner's monitors, with the controls
// for section 13's open points. All state is in the URL hash, so a link reproduces a view.
import { useEffect, useMemo, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { MONITORS, PAD, placeScene, workArea, type Rect } from './geometry.ts'
import { PAGES, type PageId } from './pages.ts'
import s from './prototype.module.css'

const DEFAULTS = {
  frame: 'landscape' as keyof typeof MONITORS,
  size: 620,
  cap: 1.11,
  slots: 3,
  belt: 6,
  focus: 'click' as 'click' | 'hover',
  entered: false,
  page: 'widgets' as PageId,
  fallback: [] as PageId[],
  rm: false,
  zoom: 'fit' as 'fit' | '1',
}
type State = typeof DEFAULTS
type Value = string | number | boolean | string[]

const PAGE_IDS: readonly string[] = PAGES.map((p) => p.id)
const ALLOWED: Record<string, readonly string[] | undefined> = {
  frame: Object.keys(MONITORS),
  focus: ['click', 'hover'],
  page: PAGE_IDS,
  zoom: ['fit', '1'],
}

/** The hash as state; anything unreadable falls back to its default. */
function parse(hash: string): State {
  const q = new URLSearchParams(hash.slice(1))
  const read = (k: string, d: Value): Value => {
    const v = q.get(k)
    if (v === null) return d
    if (typeof d === 'number') return Number.isFinite(Number(v)) ? Number(v) : d
    if (typeof d === 'boolean') return v === '1'
    if (Array.isArray(d)) return v.split(',').filter((p) => PAGE_IDS.includes(p))
    return ALLOWED[k]?.includes(v) ? v : d
  }
  return Object.fromEntries(Object.entries(DEFAULTS).map(([k, d]) => [k, read(k, d)])) as State
}

const set = (state: State, patch: Record<string, Value>) => {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries({ ...state, ...patch })) {
    q.set(k, Array.isArray(v) ? v.join(',') : typeof v === 'boolean' ? (v ? '1' : '0') : String(v))
  }
  // Replaced, not pushed: a slider's every tick would otherwise be a history entry.
  history.replaceState(null, '', `#${q.toString()}`)
  window.dispatchEvent(new HashChangeEvent('hashchange'))
}

const onHash = (cb: () => void) => {
  window.addEventListener('hashchange', cb)
  return () => {
    window.removeEventListener('hashchange', cb)
  }
}

/** The portals on the belt and in the collection: the design page's glyph set, as placeholders. */
const PORTALS = ['Lights', 'Door camera', 'Meals', 'Weight', 'Recovery', 'Physique', 'Habits']
  .concat(['Gratitude', 'Usage', 'Spare'])
  .map((name) => ({ name, mark: name.slice(0, 2).toUpperCase() }))
const SLOTS = [
  { title: 'Door Camera', body: 'Still · Idle' },
  { title: 'Meal Plan', body: 'Example dish · Dinner · 6:30' },
  { title: 'Weight Trend', body: '▁▂▃▂▁ 42.0 · +0.0' },
]
const EMPTY_SLOT = { title: 'Empty slot', body: 'Pick a view in the hub' }

const at = (r: Rect): CSSProperties => ({ left: r.x, top: r.y, width: r.width, height: r.height })
const show = (r: Rect) => [r.x, r.y, r.width, r.height].map(Math.round).join(', ')

type Opts = readonly (readonly [string, string])[]
interface Field {
  st: State
  k: keyof State
  label: string
}

function Pick({ st, k, label, options }: Field & { options: Opts }) {
  return (
    <label>
      {label}
      <select
        value={String(st[k])}
        onChange={(e) => {
          set(st, { [k]: e.target.value })
        }}
      >
        {options.map(([v, t]) => (
          <option key={v} value={v}>
            {t}
          </option>
        ))}
      </select>
    </label>
  )
}

function Num({
  st,
  k,
  label,
  min,
  max,
  step,
}: Field & { min: number; max: number; step?: number }) {
  const type = step === undefined ? 'number' : 'range'
  return (
    <label>
      {label} {String(st[k])}
      <input
        type={type}
        min={min}
        max={max}
        step={step}
        value={Number(st[k])}
        onChange={(e) => {
          set(st, { [k]: Number(e.target.value) })
        }}
      />
    </label>
  )
}

function Check({ label, checked, on }: { label: string; checked: boolean; on: () => void }) {
  return (
    <label>
      <input type="checkbox" checked={checked} onChange={on} /> {label}
    </label>
  )
}

export function Prototype() {
  const hash = useSyncExternalStore(onHash, () => location.hash)
  const st = useMemo(() => parse(hash), [hash])
  const [open, setOpen] = useState<number | null>(null)
  const mon = MONITORS[st.frame]
  const wa = workArea(mon, mon.scale)
  const [W, H] = [Math.round(mon.width / mon.scale), Math.round(mon.height / mon.scale)]
  const scene = placeScene({
    workArea: wa,
    gate: st.size,
    cap: st.cap,
    slots: st.slots,
    orbs: st.belt,
  })
  const zoom = st.zoom === '1' ? 1 : Math.min(1, (window.innerWidth - 360) / W)
  const ring = st.entered ? scene.entered : scene.gate
  const fallback = st.entered && st.fallback.includes(st.page)
  const inset = {
    x: wa.x + PAD,
    y: wa.y + PAD,
    width: wa.width - 2 * PAD,
    height: wa.height - 2 * PAD,
  }
  const toggle = (id: PageId) => () => {
    const on = st.fallback.includes(id)
    set(st, { fallback: on ? st.fallback.filter((p) => p !== id) : [...st.fallback, id] })
  }
  const flip = (k: 'entered' | 'rm') => () => {
    set(st, { [k]: !st[k] })
  }
  const focusOn = (i: number | null, how: State['focus']) => () => {
    if (st.focus === how) setOpen(how === 'click' && open === i ? null : i)
  }
  // Escape leaves the gate and closes the focus view (section 7).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(null)
      if (st.entered) set(st, { entered: false })
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [st])
  const focused = open !== null && open < st.belt ? PORTALS[open] : undefined

  return (
    <div className={`${s.page} ${st.rm ? s.still : ''}`} data-wb-family="glass">
      <form className={s.controls} aria-label="Scene controls">
        <Pick
          st={st}
          k="frame"
          label="Frame"
          options={[
            ['landscape', '2560 × 1440 at 100%'],
            ['portrait', '2160 × 3840 at 150%'],
          ]}
        />
        <Num st={st} k="size" label="Gate idle size (px)" min={500} max={800} step={5} />
        <Num st={st} k="cap" label="Growth cap (×)" min={1} max={1.5} step={0.01} />
        <Num st={st} k="slots" label="Slots" min={0} max={5} />
        <Num st={st} k="belt" label="Belt limit" min={4} max={10} />
        <Pick
          st={st}
          k="focus"
          label="Focus opens on"
          options={[
            ['click', 'click'],
            ['hover', 'hover (preview)'],
          ]}
        />
        <Check label="Entered" checked={st.entered} on={flip('entered')} />
        <Pick st={st} k="page" label="Page" options={PAGES.map((p) => [p.id, p.label])} />
        <fieldset>
          <legend>Fallback (takes over the view)</legend>
          {PAGES.map((p) => (
            <Check
              key={p.id}
              label={p.label}
              checked={st.fallback.includes(p.id)}
              on={toggle(p.id)}
            />
          ))}
        </fieldset>
        <Check label="Reduced motion" checked={st.rm} on={flip('rm')} />
        <Pick
          st={st}
          k="zoom"
          label="Zoom"
          options={[
            ['fit', 'fit'],
            ['1', '100% (logical px)'],
          ]}
        />
      </form>

      <div className={s.stage}>
        <div style={{ width: W * zoom, height: H * zoom }}>
          <div
            className={s.frame}
            data-frame
            style={{ width: W, height: H, transform: `scale(${String(zoom)})` }}
          >
            <div className={s.taskbar} style={{ top: wa.y + wa.height, height: H - wa.height }} />
            {scene.slots.map((r, i) => {
              const slot = SLOTS[i] ?? EMPTY_SLOT
              const switcher = scene.switched > 0 && i === scene.slots.length - 1
              return (
                <div key={i} className={s.slot} style={at(r)}>
                  <strong>{slot.title}</strong>
                  <span>{switcher ? `1 of ${String(scene.switched)} · switch` : slot.body}</span>
                </div>
              )
            })}
            <div className={s.zone} style={at(scene.zone)} />
            <button
              type="button"
              className={s.ring}
              aria-label={st.entered ? 'Leave the gate' : 'Enter the gate'}
              style={{ ...at(ring), borderWidth: ring.width * 0.14 }}
              onClick={flip('entered')}
            />
            {scene.orbs.map((r, i) => (
              <div key={i} className={s.orb} style={at(r)}>
                <button
                  type="button"
                  title={PORTALS[i]?.name}
                  onClick={focusOn(i, 'click')}
                  onMouseEnter={focusOn(i, 'hover')}
                  onMouseLeave={focusOn(null, 'hover')}
                >
                  {PORTALS[i]?.mark}
                </button>
              </div>
            ))}
            {focused !== undefined && (
              <div className={s.focus} style={at(scene.focus)}>
                <strong>{focused.name}</strong>
                <span>The portal’s body (#392)</span>
              </div>
            )}
            {st.entered && (
              <div
                className={fallback ? s.takeover : s.interior}
                style={at(fallback ? inset : scene.interior)}
              >
                <div className={s.banner}>Overlord Watchtower</div>
                <nav className={s.nav} aria-label="Hub pages">
                  {PAGES.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      aria-current={p.id === st.page ? 'page' : undefined}
                      onClick={() => {
                        set(st, { page: p.id })
                      }}
                    >
                      <b>{p.label.slice(0, 2)}</b>
                      {p.label}
                    </button>
                  ))}
                  {fallback && (
                    <button type="button" onClick={flip('entered')}>
                      Back to the scene
                    </button>
                  )}
                </nav>
                <iframe
                  key={st.page}
                  title={`${st.page} page`}
                  src={`prototype.html?interior=${st.page}`}
                  className={s.content}
                />
              </div>
            )}
          </div>
        </div>
        <dl className={s.readout}>
          <dt>Work area</dt>
          <dd>{show(wa)}</dd>
          <dt>Gate idle / entered</dt>
          <dd>{`${show(scene.gate)} / ${show(scene.entered)}`}</dd>
          <dt>Inside the ring</dt>
          <dd>{show(scene.interior)}</dd>
          <dt>Orb zone</dt>
          <dd>{show(scene.zone)}</dd>
          <dt>Slots</dt>
          <dd>{scene.slots.map(show).join(' · ') || 'none'}</dd>
          <dt>{`Focus (${scene.focusSide})`}</dt>
          <dd>{show(scene.focus)}</dd>
          <dt>Collection</dt>
          <dd>{`${String(Math.max(0, PORTALS.length - st.belt))} portals off the belt`}</dd>
        </dl>
      </div>
    </div>
  )
}
