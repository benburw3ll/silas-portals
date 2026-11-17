// The wall's small parts: the socketed orb, the lever switch, the framed panel, the plain form
// controls and the rail's page glyphs. Dev only (#582, direction B).
import { OrbGlyph, SCENE_LAYERS } from '@silas/ui'
import { useId, useState, type CSSProperties, type ReactNode } from 'react'
import type { PageId, Tone } from './data.ts'
import s from './wall.module.css'

export const toneVar = (t: Tone) => `var(--wb-tone-${t})`

/** A portal's orb in its socket: the tone is the orb's edge; an off orb is unlit. */
export function Orb(props: { glyph: string; tone: Tone; size: number; off?: boolean }) {
  const { glyph, tone, size, off = false } = props
  return (
    <span
      className={s.socket}
      data-off={off || undefined}
      data-small={size < 48 || undefined}
      style={{ '--size': `${String(size)}px` } as CSSProperties}
      aria-hidden="true"
    >
      <span className={s.orb} style={{ borderColor: off ? undefined : toneVar(tone) }}>
        <img src={SCENE_LAYERS.orb.src} alt="" draggable={false} />
        <OrbGlyph name={glyph} size={Math.round(size * 0.5)} />
      </span>
    </span>
  )
}

/** The lever: a real switch whose state is also a word, never colour alone. */
export function Lever(props: {
  label: string
  on: boolean
  onChange: (on: boolean) => void
  disabled?: boolean
}) {
  const { label, on, onChange, disabled = false } = props
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={s.lever}
      disabled={disabled}
      onClick={() => {
        onChange(!on)
      }}
    >
      <span className={s.leverTrack} aria-hidden="true">
        <span className={s.leverKnob} />
      </span>
      <span className={s.leverText}>{on ? 'On' : 'Off'}</span>
    </button>
  )
}

/** A lever that keeps its own state: the mockup saves nothing. */
export function LocalLever(props: { label: string; start: boolean; disabled?: boolean }) {
  const [on, setOn] = useState(props.start)
  return <Lever label={props.label} on={on} onChange={setOn} disabled={props.disabled ?? false} />
}

/** A panel framed like the door's board: a brass edge, an iron face, an engraved title. */
export function Panel(props: {
  title: string
  id?: string
  area?: string
  aside?: ReactNode
  children: ReactNode
}) {
  const heading = useId()
  return (
    <section
      id={props.id}
      className={s.panel}
      aria-labelledby={heading}
      style={props.area === undefined ? undefined : { gridArea: props.area }}
    >
      <header className={s.panelHead}>
        <h2 id={heading}>{props.title}</h2>
        {props.aside}
      </header>
      {props.children}
    </section>
  )
}

/** One choice of a few, as a radio group; it keeps its own state. */
export function Choice<T extends string>(props: {
  label: string
  options: readonly T[]
  start: T
  onPick?: (v: T) => void
}) {
  const [value, setValue] = useState<T>(props.start)
  return (
    <span role="radiogroup" aria-label={props.label} className={s.seg}>
      {props.options.map((o) => (
        <button
          key={o}
          type="button"
          role="radio"
          aria-checked={o === value}
          onClick={() => {
            setValue(o)
            props.onPick?.(o)
          }}
        >
          {o}
        </button>
      ))}
    </span>
  )
}

/** A labelled field: the label over its control. */
export function Field(props: {
  label: string
  hint?: string
  wide?: boolean
  children: ReactNode
}) {
  return (
    <label className={s.field} data-wide={props.wide === true || undefined}>
      <span>{props.label}</span>
      {props.children}
      {props.hint !== undefined && <small>{props.hint}</small>}
    </label>
  )
}

export function Select(props: { label?: string; options: readonly string[]; start?: string }) {
  return (
    <select className={s.input} aria-label={props.label} defaultValue={props.start}>
      {props.options.map((o) => (
        <option key={o}>{o}</option>
      ))}
    </select>
  )
}

/** A line of a panel: what it is on the left, its control on the right. */
export function Row(props: { title: ReactNode; note?: ReactNode; children?: ReactNode }) {
  return (
    <div className={s.row}>
      <div className={s.rowText}>
        <strong>{props.title}</strong>
        {props.note !== undefined && <span>{props.note}</span>}
      </div>
      {props.children !== undefined && <div className={s.rowEnd}>{props.children}</div>}
    </div>
  )
}

const ICONS: Record<PageId, ReactNode> = {
  portals: (
    <>
      <circle cx="7" cy="7" r="3.2" />
      <circle cx="17" cy="7" r="3.2" />
      <circle cx="7" cy="17" r="3.2" />
      <circle cx="17" cy="17" r="3.2" />
    </>
  ),
  desktop: (
    <>
      <rect x="3" y="4.5" width="18" height="12" rx="1.5" />
      <path d="M9 20h6M12 16.5V20" />
    </>
  ),
  automations: <path d="M13.5 2.5 5 13.5h6l-1.5 8L19 10h-6l.5-7.5Z" />,
  silas: (
    <>
      <path d="M5 10 3 3.5l5.5 3.2M19 10l2-6.5-5.5 3.2" />
      <path d="M5 11a7 7 0 0 1 14 0c0 5-3.5 9-7 9s-7-4-7-9Z" />
      <path d="M8.5 12.5 11 14M15.5 12.5 13 14" />
    </>
  ),
  usage: <path d="M4 20V11M9.5 20V4M15 20v-7M20.5 20V8" />,
  settings: (
    <>
      <path d="M3 7h10M17 7h4M3 17h4M11 17h10" />
      <circle cx="15" cy="7" r="2.2" />
      <circle cx="9" cy="17" r="2.2" />
    </>
  ),
  system: (
    <>
      <rect x="6" y="6" width="12" height="12" rx="1.5" />
      <path d="M9.5 3v3M14.5 3v3M9.5 18v3M14.5 18v3M3 9.5h3M3 14.5h3M18 9.5h3M18 14.5h3" />
    </>
  ),
}

export function PageIcon({ page }: { page: PageId }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICONS[page]}
    </svg>
  )
}
