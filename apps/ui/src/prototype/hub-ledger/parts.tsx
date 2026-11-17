// The ledger mockup's small parts: the switch, the segmented choice, the panel, the form row, the
// state word, a portal's orb in its brass ring, and the sidebar's icons. Dev only.
import { OrbGlyph } from '@silas/ui'
import type { ReactNode } from 'react'
import type { Tone } from './data.ts'
import s from './ledger.module.css'

/** An on/off switch that says its state in words: On or Off inside the track. */
export function Switch(props: {
  checked: boolean
  label: string
  onChange: (on: boolean) => void
  big?: boolean
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked}
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      className={s.switch}
      data-big={props.big === true ? '' : undefined}
      onClick={() => {
        props.onChange(!props.checked)
      }}
    >
      <span className={s.track}>
        <span className={s.knob} />
        <span className={s.switchWord}>{props.checked ? 'On' : 'Off'}</span>
      </span>
    </button>
  )
}

/** One choice of a few, as pressed buttons in a group. */
export function Seg<V extends string>(props: {
  label: string
  value: V
  choices: readonly { value: V; label: ReactNode }[]
  onChange: (v: V) => void
}) {
  return (
    <span role="group" aria-label={props.label} className={s.seg}>
      {props.choices.map((c) => (
        <button
          key={c.value}
          type="button"
          aria-pressed={c.value === props.value}
          onClick={() => {
            props.onChange(c.value)
          }}
        >
          {c.label}
        </button>
      ))}
    </span>
  )
}

/** A quiet panel: a brass hairline on top, its title, an optional note at the right. */
export function Panel(props: {
  title: string
  id?: string
  aside?: ReactNode
  wide?: boolean
  children: ReactNode
}) {
  return (
    <section
      className={s.panel}
      id={props.id}
      aria-label={props.title}
      data-wide={props.wide === true ? '' : undefined}
    >
      <header className={s.panelHead}>
        <h3>{props.title}</h3>
        {props.aside !== undefined && <span className={s.aside}>{props.aside}</span>}
      </header>
      {props.children}
    </section>
  )
}

/** A ledger line: the label at the left, its control at the right, a note under the label. */
export function Row(props: { label: ReactNode; note?: ReactNode; children?: ReactNode }) {
  return (
    <div className={s.row}>
      <span className={s.rowLabel}>
        {props.label}
        {props.note !== undefined && <span className={s.note}>{props.note}</span>}
      </span>
      {props.children !== undefined && <span className={s.rowEnd}>{props.children}</span>}
    </div>
  )
}

/** A field with its label left of it at wide sizes, above it when the panel is narrow. */
export function Field(props: { label: string; note?: string; children: ReactNode }) {
  return (
    <label className={s.field}>
      <span className={s.rowLabel}>
        {props.label}
        {props.note !== undefined && <span className={s.note}>{props.note}</span>}
      </span>
      <span className={s.rowEnd}>{props.children}</span>
    </label>
  )
}

/** The state word in its tone: the dot carries the colour, the word the meaning. */
export function StateWord({ word, tone }: { word: string; tone: Tone }) {
  return (
    <span className={s.state} data-tone={tone}>
      {word}
    </span>
  )
}

/** A small chip: a count, a shape, Live or Draft. */
export function Chip({ children, tone = 'neutral' }: { children: ReactNode; tone?: Tone }) {
  return (
    <span className={s.chip} data-tone={tone}>
      {children}
    </span>
  )
}

/** A portal's glyph in a brass ring, the ring's inside in the state's tone; dim when off. */
export function Ring(props: { glyph: string; tone: Tone; size?: number; off?: boolean }) {
  // Without a size the ring follows the tiles' density (--ring); the glyph is sized in CSS.
  const size = props.size
  return (
    <span
      className={s.ring}
      data-tone={props.tone}
      data-off={props.off === true ? '' : undefined}
      style={size === undefined ? undefined : { width: size, height: size }}
    >
      <OrbGlyph name={props.glyph} size={size !== undefined && size >= 64 ? 48 : 24} />
    </span>
  )
}

const stroke = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const

const ICONS: Record<string, ReactNode> = {
  // A doorway: the gate the portals stand behind.
  portals: (
    <>
      <path d="M5 20V10a7 7 0 0 1 14 0v10" {...stroke} />
      <path d="M3 20h18M9.5 20v-9.5a2.5 2.5 0 0 1 5 0V20" {...stroke} />
    </>
  ),
  desktop: (
    <>
      <rect x="3" y="4" width="18" height="12" rx="1.5" {...stroke} />
      <path d="M8 20h8M12 16v4" {...stroke} />
    </>
  ),
  // A cog wheel.
  automations: (
    <>
      <circle cx="12" cy="12" r="3.2" {...stroke} />
      <path
        d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.2 2.2M16.2 16.2l2.2 2.2M5.6 18.4l2.2-2.2M16.2 7.8l2.2-2.2"
        {...stroke}
      />
    </>
  ),
  // A lantern: the one who keeps watch.
  silas: (
    <>
      <path d="M9 7h6l2 4v6l-2 3H9l-2-3v-6z" {...stroke} />
      <path d="M10 7V5a2 2 0 0 1 4 0v2M12 11.5v4" {...stroke} />
    </>
  ),
  usage: <path d="M4 20V11M9.5 20V5M15 20v-7M20.5 20V8" {...stroke} />,
  settings: (
    <>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" {...stroke} />
      <circle cx="15" cy="7" r="2" {...stroke} />
      <circle cx="9" cy="17" r="2" {...stroke} />
    </>
  ),
  system: (
    <>
      <rect x="6" y="6" width="12" height="12" rx="1.5" {...stroke} />
      <path
        d="M9.5 3v3M14.5 3v3M9.5 18v3M14.5 18v3M3 9.5h3M3 14.5h3M18 9.5h3M18 14.5h3"
        {...stroke}
      />
    </>
  ),
}

export function NavIcon({ name }: { name: string }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      {ICONS[name]}
    </svg>
  )
}
