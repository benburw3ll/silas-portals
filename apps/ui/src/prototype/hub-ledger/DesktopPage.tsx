// The Desktop page: what stands on the desktop and where. The belt runs across the top as the
// door's own shelf (a placeholder: its editor is another issue), then the mode and the gate, the
// slots and the dock, and one table of every portal's place, each row a link to its page.
import { useState } from 'react'
import { BELT, BELT_LIMIT, CLUSTERS, MONITORS, named, PORTALS, SLOTS, stateWord } from './data.ts'
import { useLedger } from './HubLedger.tsx'
import s from './ledger.module.css'
import { Chip, Field, Panel, Ring, Row, Seg, Switch } from './parts.tsx'

export function DesktopPage() {
  const { href, isOn } = useLedger()
  const [mode, setMode] = useState<'windows' | 'scene'>('scene')
  const [style, setStyle] = useState<'door' | 'classic'>('door')
  const [size, setSize] = useState(100)
  const [side, setSide] = useState<'left' | 'right'>('right')
  const [compact, setCompact] = useState(false)
  const empty = Array.from({ length: BELT_LIMIT - BELT.length }, (_, i) => i)
  return (
    <>
      <header className={s.pageHead}>
        <div className={s.pageTitle}>
          <h2>Desktop</h2>
          <p className={s.sub}>
            The scene with the tower door · <span className={s.num}>{BELT.length}</span> on the belt
            · <span className={s.num}>{SLOTS.length}</span> slots
          </p>
        </div>
      </header>
      <div className={s.body}>
        <Panel
          title="Belt"
          wide
          aside={
            <>
              <span className={s.num}>{BELT.length}</span> of{' '}
              <span className={s.num}>{BELT_LIMIT}</span> sockets · a stand-in: the belt’s editor is
              drawn in its own issue
            </>
          }
        >
          <ol className={s.shelf} aria-label="On the belt">
            {BELT.map((name) => {
              const p = named(name)
              const on = isOn(p.id)
              return (
                <li key={name}>
                  <a href={href('portals', p.id)} className={s.socket}>
                    <Ring glyph={p.glyph} tone={stateWord(p, on).tone} off={!on} size={52} />
                    <span className={s.plate}>{name}</span>
                  </a>
                </li>
              )
            })}
            {empty.map((i) => (
              <li key={i}>
                <span className={s.socket} data-empty="">
                  <span className={s.well} />
                  <span className={s.plate}>Empty</span>
                </span>
              </li>
            ))}
          </ol>
        </Panel>
        <div className={s.cols} data-cols="3" data-early="">
          <div className={s.col}>
            <Panel title="Mode">
              <Row label="The desktop shows" note="Switching restarts core; it is back in seconds">
                <Seg
                  label="Desktop mode"
                  value={mode}
                  onChange={setMode}
                  choices={[
                    { value: 'windows', label: 'Widget windows' },
                    { value: 'scene', label: 'Scene' },
                  ]}
                />
              </Row>
            </Panel>
            <Panel title="Gate">
              <Row label="Style">
                <Seg
                  label="Gate style"
                  value={style}
                  onChange={setStyle}
                  choices={[
                    { value: 'door', label: 'Tower door' },
                    { value: 'classic', label: 'Classic' },
                  ]}
                />
              </Row>
              <Field label="Size" note={style === 'door' ? '80% to 120% of the door' : 'The ring'}>
                <input
                  type="range"
                  className={s.range}
                  min={80}
                  max={120}
                  step={5}
                  value={size}
                  onChange={(e) => {
                    setSize(Number(e.currentTarget.value))
                  }}
                />
                <output className={s.num}>{size}%</output>
              </Field>
              <Field label="Monitor">
                <select className={s.in} defaultValue={MONITORS[1]}>
                  {MONITORS.map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              </Field>
              <div className={s.actions}>
                <button type="button" className={s.btn} data-primary="">
                  Save gate
                </button>
              </div>
            </Panel>
          </div>
          <div className={s.col}>
            <Panel
              title="Slots"
              aside={
                <label className={s.inline}>
                  Slots on the desktop
                  <select className={s.in} defaultValue="3">
                    {[0, 1, 2, 3, 4].map((n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </select>
                </label>
              }
            >
              <ol className={s.plain} aria-label="Glance slots">
                {SLOTS.map((slot, i) => (
                  <li key={slot.view} className={s.row} aria-label={`Slot ${String(i + 1)}`}>
                    <span className={s.slotNo}>{i + 1}</span>
                    <span className={s.rowLabel}>
                      <a href={href('portals', named(slot.portal).id)}>{slot.portal}</a> ·{' '}
                      {slot.view}
                      <span className={s.note}>{slot.shape}</span>
                    </span>
                    <span className={s.rowEnd}>
                      <button
                        type="button"
                        className={s.btn}
                        data-icon=""
                        aria-label={`Move slot ${String(i + 1)} up`}
                        disabled={i === 0}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className={s.btn}
                        data-icon=""
                        aria-label={`Move slot ${String(i + 1)} down`}
                        disabled={i === SLOTS.length - 1}
                      >
                        ↓
                      </button>
                      <button type="button" className={s.btn}>
                        Change
                      </button>
                    </span>
                  </li>
                ))}
              </ol>
            </Panel>
            <Panel title="Dock" aside="For widget windows">
              <Field label="Monitor">
                <select className={s.in} defaultValue={MONITORS[0]}>
                  {MONITORS.map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              </Field>
              <Row label="Side">
                <Seg
                  label="Dock side"
                  value={side}
                  onChange={setSide}
                  choices={[
                    { value: 'left', label: 'Left' },
                    { value: 'right', label: 'Right' },
                  ]}
                />
              </Row>
              <Field label="Gap between widgets">
                <input className={s.in} data-kind="number" inputMode="numeric" defaultValue="12" />
                <span className={s.unit}>px</span>
              </Field>
              <div className={s.actions}>
                <button type="button" className={s.btn}>
                  Save dock
                </button>
              </div>
            </Panel>
          </div>
          <div className={s.col}>
            <Panel title="Portals on the desktop" aside="Set on each portal’s page">
              <Row label="Compact widgets by default">
                <Switch checked={compact} label="Compact by default" onChange={setCompact} />
              </Row>
              <table className={s.table}>
                <thead>
                  <tr>
                    <th scope="col">Portal</th>
                    <th scope="col">Cluster</th>
                    <th scope="col">Compact</th>
                    <th scope="col">Belt</th>
                  </tr>
                </thead>
                <tbody>
                  {PORTALS.filter((p) => p.cluster !== 'none').map((p) => {
                    const socket = BELT.indexOf(p.name)
                    return (
                      <tr key={p.id} data-off={isOn(p.id) ? undefined : ''}>
                        <th scope="row">
                          <a href={href('portals', p.id)}>{p.name}</a>
                        </th>
                        <td>{CLUSTERS.find((c) => c.id === p.cluster)?.title}</td>
                        <td>{p.name === 'Meals' ? <Chip>On</Chip> : 'Default'}</td>
                        <td className={s.num}>{socket < 0 ? '–' : socket + 1}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </Panel>
          </div>
        </div>
      </div>
    </>
  )
}
