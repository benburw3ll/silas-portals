// The Desktop page: the mode, the gate, the belt (a placeholder: its editor is another issue), the
// slots, the dock and the widget windows, as framed panels in two or three columns. Dev only
// (#582, direction B).
import { useState } from 'react'
import { BELT, BELT_LIMIT, MONITORS, SLOTS } from './data.ts'
import { Choice, LocalLever, Orb, Panel, Row, Select } from './parts.tsx'
import s from './wall.module.css'

const SIZES = { Small: 0.74, Medium: 0.87, Large: 1 } as const
type Size = keyof typeof SIZES
type Style = 'Tower door' | 'Classic'

/** A small drawing of the gate as chosen: a round-topped door, or the classic ring. */
function GatePreview({ style, size }: { style: Style; size: Size }) {
  const k = SIZES[size]
  return (
    <svg
      className={s.gatePreview}
      viewBox="0 0 220 120"
      role="img"
      aria-label={`${style}, ${size}`}
    >
      <rect x="1" y="1" width="218" height="118" rx="6" fill="#0b0810" stroke="#4d4058" />
      <rect x="1" y="106" width="218" height="13" fill="#17131c" />
      <g transform={`translate(110 106) scale(${String(k)})`}>
        {style === 'Tower door' ? (
          <>
            <path
              d="M-34 0V-52a34 34 0 0 1 68 0V0Z"
              fill="rgb(150 90 255 / 0.3)"
              stroke="#dcb46a"
              strokeWidth="5"
            />
            <path d="M-56 0H56" stroke="#a8834a" strokeWidth="6" strokeLinecap="round" />
          </>
        ) : (
          <circle cy="-48" r="42" fill="rgb(150 90 255 / 0.3)" stroke="#dcb46a" strokeWidth="5" />
        )}
      </g>
    </svg>
  )
}

export function DesktopPage() {
  const [style, setStyle] = useState<Style>('Tower door')
  const [size, setSize] = useState<Size>('Medium')
  return (
    <div className={s.page}>
      <header className={s.pageHead}>
        <div>
          <h1>Desktop</h1>
          <p>How Silas stands on the desktop. Each change saves at once.</p>
        </div>
        <p className={s.saved} role="status">
          Saved
        </p>
      </header>
      <div className={s.desktop}>
        <Panel title="Mode" area="mode">
          <Choice label="Desktop mode" options={['Scene', 'Widget windows']} start="Scene" />
          <p className={s.lead}>
            Switching restarts core; the desktop comes back in the new mode in a few seconds. The
            hotkey and the tray’s Open hub work in both.
          </p>
        </Panel>
        <Panel title="Gate" area="gate">
          <GatePreview style={style} size={size} />
          <Row title="Style">
            <Choice
              label="Gate style"
              options={['Tower door', 'Classic']}
              start={style}
              onPick={setStyle}
            />
          </Row>
          <Row title="Size">
            <Choice
              label="Gate size"
              options={['Small', 'Medium', 'Large']}
              start={size}
              onPick={setSize}
            />
          </Row>
          <Row title="Monitor">
            <Select label="Gate monitor" options={MONITORS} />
          </Row>
        </Panel>
        <Panel
          title="Belt"
          area="belt"
          aside={
            <span className={s.count}>
              {BELT.length} of {BELT_LIMIT} sockets filled
            </span>
          }
        >
          <ol className={s.belt} aria-label="On the belt">
            {Array.from({ length: BELT_LIMIT }, (_, i) => {
              const p = BELT[i]
              return (
                <li key={i} data-empty={p === undefined || undefined}>
                  {p === undefined ? (
                    <span className={s.emptySocket} aria-hidden="true" />
                  ) : (
                    <Orb glyph={p.glyph} tone="good" size={52} />
                  )}
                  <span>{p?.name ?? 'Empty'}</span>
                </li>
              )
            })}
          </ol>
          <div className={s.beltFoot}>
            <p className={s.lead}>
              The order here is the order under the gate. A portal’s own page puts it on the belt or
              takes it off.
            </p>
            <label className={s.inline}>
              Sockets
              <Select options={['9', '10', '11', '12']} start="12" />
            </label>
            <button type="button" className={s.btn}>
              Change the order
            </button>
          </div>
        </Panel>
        <Panel
          title="Slots"
          area="slots"
          aside={
            <label className={s.inline}>
              Shown
              <Select label="Slots on the desktop" options={['0', '1', '2', '3', '4']} start="3" />
            </label>
          }
        >
          <ol className={s.slots} aria-label="Glance slots">
            {SLOTS.map((slot, i) => (
              <li key={slot.portal} aria-label={`Slot ${String(i + 1)}`}>
                <b>{i + 1}</b>
                <div className={s.rowText}>
                  <strong>{slot.portal}</strong>
                  <span>{slot.view}</span>
                </div>
                <button
                  type="button"
                  className={s.icon}
                  aria-label={`Move slot ${String(i + 1)} up`}
                  disabled={i === 0}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className={s.icon}
                  aria-label={`Move slot ${String(i + 1)} down`}
                  disabled={i === SLOTS.length - 1}
                >
                  ↓
                </button>
                <button type="button" className={s.btn}>
                  Change
                </button>
              </li>
            ))}
          </ol>
          <p className={s.lead}>A portal’s page lists the views it offers.</p>
        </Panel>
        <Panel title="Dock" area="dock">
          <Row title="Monitor">
            <Select label="Dock monitor" options={MONITORS} />
          </Row>
          <Row title="Side">
            <Choice label="Dock side" options={['Left', 'Right']} start="Right" />
          </Row>
          <Row title="Gap" note="0 to 64 px">
            <input
              className={s.input}
              type="number"
              min={0}
              max={64}
              defaultValue={12}
              aria-label="Dock gap"
            />
          </Row>
        </Panel>
        <Panel title="Widget windows" area="wins">
          <Row title="Compact by default" note="A portal’s page can say otherwise">
            <LocalLever label="Compact by default" start={false} />
          </Row>
        </Panel>
      </div>
    </div>
  )
}
