// One portal's page (the real hub's `#/portals/<id>`): everything about the portal that today is
// spread over Widgets, Assistant and Automations. A header band with its glyph, state and switch,
// then two columns of quiet panels: its goals and times, nudges and automations at the left; what
// Silas may do, its slot views and its desktop options at the right.
import { useState } from 'react'
import { BELT, CLUSTERS, detailOf, PORTALS, ROOMS, SLOTS, stateWord, type May } from './data.ts'
import { useLedger } from './HubLedger.tsx'
import s from './ledger.module.css'
import { Chip, Field, Panel, Ring, Row, Seg, StateWord, Switch } from './parts.tsx'

const MAY: readonly { value: May; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'ask', label: 'Ask' },
  { value: 'never', label: 'Never' },
]
const COMPACT = [
  { value: 'default', label: 'Default' },
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' },
] as const

/** A switch that keeps its own state: the mockup saves nothing. */
function Local(props: { label: string; start: boolean; disabled?: boolean }) {
  const [on, setOn] = useState(props.start)
  return (
    <Switch checked={on} label={props.label} onChange={setOn} disabled={props.disabled === true} />
  )
}

function LocalSeg<V extends string>(props: {
  label: string
  start: V
  choices: readonly { value: V; label: string }[]
}) {
  const [value, setValue] = useState(props.start)
  return <Seg label={props.label} value={value} choices={props.choices} onChange={setValue} />
}

export function PortalPage() {
  const { href, isOn, setOn, portal } = useLedger()
  const on = isOn(portal.id)
  const state = stateWord(portal, on)
  const detail = detailOf(portal)
  const at = PORTALS.indexOf(portal)
  const before = PORTALS.at(at - 1) ?? portal
  const after = PORTALS[at + 1] ?? PORTALS[0] ?? portal
  const socket = BELT.indexOf(portal.name)
  const widget = portal.cluster !== 'none'
  return (
    <>
      <header className={s.band}>
        <Ring glyph={portal.glyph} tone={state.tone} off={!on} size={72} />
        <div className={s.bandText}>
          <nav aria-label="Breadcrumb" className={s.crumb}>
            <a href={href('portals')} className={s.back}>
              ← Back to portals
            </a>
            <a href={href('portals')}>Portals</a> <span aria-hidden="true">/</span>{' '}
            <span aria-current="page">{portal.name}</span>
          </nav>
          <h2>{portal.name}</h2>
          <p className={s.sub}>{portal.what}</p>
        </div>
        <div className={s.bandEnd}>
          <span className={s.bandState}>
            <StateWord {...state} />
            <span className={s.note}>{on ? portal.detail : 'Switched off: nothing runs'}</span>
          </span>
          <Switch
            big
            checked={on}
            label={`${portal.name} on`}
            onChange={(next) => {
              setOn(portal.id, next)
            }}
          />
          <div className={s.bandLinks}>
            <a href={href('portals', before.id)} aria-label={`Previous portal: ${before.name}`}>
              ‹ {before.name}
            </a>
            <a href={href('portals', after.id)} aria-label={`Next portal: ${after.name}`}>
              {after.name} ›
            </a>
          </div>
        </div>
      </header>
      <div className={s.body} key={portal.id}>
        {on && portal.setup !== undefined && (
          <div className={s.setup} role="status">
            <div>
              <b>One step to set it up</b>
              <span>{portal.setup}</span>
            </div>
            <button type="button" className={s.btn} data-primary="">
              Connect {portal.name}
            </button>
          </div>
        )}
        {on && portal.state === 'failing' && (
          <div className={s.setup} data-tone="bad" role="status">
            <div>
              <b>{portal.name} is not responding</b>
              <span>
                {portal.detail}. Its last good answer is kept; it is asked again each minute.
              </span>
            </div>
            <button type="button" className={s.btn}>
              Ask it now
            </button>
          </div>
        )}
        <div className={s.cols} data-cols="2">
          <div className={s.col}>
            <Panel title="Goals and times" id="goals" aside="Saved as you leave a field">
              {detail.wants.map((w) =>
                w.kind === 'switch' ? (
                  <Row key={w.label} label={w.label}>
                    <Local label={w.label} start={w.value === true} />
                  </Row>
                ) : (
                  <Field key={w.label} label={w.label}>
                    <input
                      className={s.in}
                      data-kind={w.kind}
                      inputMode={w.kind === 'number' ? 'numeric' : undefined}
                      defaultValue={String(w.value)}
                      placeholder={w.kind === 'text' ? 'No goal yet' : undefined}
                    />
                    {w.unit !== undefined && <span className={s.unit}>{w.unit}</span>}
                  </Field>
                ),
              )}
              <Row label="Memory" note={`Silas may remember things about ${portal.name}`}>
                <Local label={`Remember things about ${portal.name}`} start={detail.memory} />
              </Row>
            </Panel>
            <Panel
              title="Nudges"
              id="nudges"
              aside={<a href={href('silas')}>Quiet hours and limits are under Silas</a>}
            >
              {detail.nudges.length === 0 && (
                <p className={s.muted}>{portal.name} brings no nudges.</p>
              )}
              {detail.nudges.map((n) => (
                <div key={n.id} className={s.nudge} role="group" aria-label={n.title}>
                  <Row label={<b>{n.title}</b>} note={n.line}>
                    <Local label={`${n.title} nudge`} start={n.on} />
                  </Row>
                  {n.lock !== undefined && (
                    <div className={s.sub2}>
                      <span className={s.lockMark} aria-hidden="true" />
                      <span className={s.rowLabel}>Lock the lamps until it is done</span>
                      <select
                        className={s.in}
                        aria-label={`Room for ${n.title}`}
                        defaultValue={n.lock.room}
                      >
                        <option value="">No room</option>
                        {ROOMS.map((r) => (
                          <option key={r}>{r}</option>
                        ))}
                      </select>
                      <Local label={`${n.title} lock`} start={n.lock.on} />
                    </div>
                  )}
                </div>
              ))}
            </Panel>
            <Panel
              title="Automations"
              id="automations"
              aside={
                detail.waiting > 0 ? (
                  <a href={href('automations')}>
                    <Chip tone="warn">{detail.waiting} waiting for your yes</Chip>
                  </a>
                ) : undefined
              }
            >
              {detail.automations.length === 0 && (
                <p className={s.muted}>No contraptions running yet.</p>
              )}
              {detail.automations.map((a) => (
                <Row
                  key={a.id}
                  label={
                    <>
                      <a href={href('automations')}>{a.name}</a>{' '}
                      <Chip tone={a.state === 'Live' ? 'info' : 'neutral'}>{a.state}</Chip>
                    </>
                  }
                  note={a.when}
                >
                  <Local label={a.name} start={a.on} />
                </Row>
              ))}
            </Panel>
          </div>
          <div className={s.col}>
            <Panel title="What Silas may do" id="may" aside="Auto runs · Ask waits for your OK">
              {detail.may.map((m) => (
                <Row key={m.action} label={m.label} note={<code>{m.action}</code>}>
                  <LocalSeg
                    label={`Silas may ${m.label.toLowerCase()}`}
                    start={m.may}
                    choices={MAY}
                  />
                </Row>
              ))}
            </Panel>
            <Panel
              title="Slot views"
              id="views"
              aside={`${String(SLOTS.length)} slots on the desktop`}
            >
              {detail.views.length === 0 && (
                <p className={s.muted}>{portal.name} offers no glance view.</p>
              )}
              {detail.views.map((v) => (
                <Field key={v.id} label={v.name} note={v.shape}>
                  <select
                    className={s.in}
                    defaultValue={v.slot === null ? '' : String(v.slot)}
                    aria-label={`Slot for ${v.name}`}
                  >
                    <option value="">Not shown</option>
                    {SLOTS.map((slot, i) => (
                      <option key={slot.view} value={String(i + 1)}>
                        Slot {i + 1}
                        {v.slot === i + 1 ? '' : ` (now ${slot.portal})`}
                      </option>
                    ))}
                  </select>
                </Field>
              ))}
            </Panel>
            <Panel title="On the desktop" id="desktop">
              {widget ? (
                <>
                  <Field label="Cluster" note="Where its tile and its widget are grouped">
                    <select className={s.in} defaultValue={portal.cluster}>
                      {CLUSTERS.filter((c) => c.id !== 'none').map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Row label="Compact widget" note="Default follows the Desktop page">
                    <LocalSeg
                      label={`Compact for ${portal.name}`}
                      start={detail.compact}
                      choices={COMPACT}
                    />
                  </Row>
                  <Row
                    label="On the belt"
                    note={
                      socket < 0
                        ? 'In the collection only'
                        : `Socket ${String(socket + 1)} of ${String(BELT.length)}`
                    }
                  >
                    <Local
                      label={`${portal.name} on the belt`}
                      start={socket >= 0}
                      disabled={!on}
                    />
                  </Row>
                </>
              ) : (
                <p className={s.muted}>
                  {portal.name} has no widget, so it has no place on the desktop. Silas still speaks
                  for it.
                </p>
              )}
            </Panel>
          </div>
        </div>
      </div>
    </>
  )
}
