// The Silas page: who the assistant is and what holds it back. Three columns at the widest size:
// who it is and its rules; its limits, Telegram, alerts and the nudges' overall settings; and a
// console at the right to try it and read the exact prompt. What Silas may do with one portal, and
// that portal's nudges, moved to the portal's own page.
import { useState } from 'react'
import { SILAS } from './data.ts'
import { useLedger } from './HubLedger.tsx'
import s from './ledger.module.css'
import { Chip, Field, Panel, Row, Switch } from './parts.tsx'

function Local(props: { label: string; start: boolean }) {
  const [on, setOn] = useState(props.start)
  return <Switch checked={on} label={props.label} onChange={setOn} />
}

const MODELS = ['Small', 'Medium', 'Large']

export function SilasPage() {
  const { href } = useLedger()
  const [dirty, setDirty] = useState(true)
  const touch = () => {
    setDirty(true)
  }
  return (
    <>
      <header className={s.pageHead}>
        <div className={s.pageTitle}>
          <h2>{SILAS.name}</h2>
          <p className={s.sub}>
            The assistant’s name, rules and limits · what it may do with a portal is on{' '}
            <a href={href('portals')}>that portal’s page</a>
          </p>
        </div>
        {dirty && (
          <div className={s.tools} role="region" aria-label="Unsaved changes">
            <span className={s.toolLabel}>Unsaved changes</span>
            <button
              type="button"
              className={s.btn}
              onClick={() => {
                setDirty(false)
              }}
            >
              Discard
            </button>
            <button
              type="button"
              className={s.btn}
              data-primary=""
              onClick={() => {
                setDirty(false)
              }}
            >
              Save changes
            </button>
          </div>
        )}
      </header>
      <div className={s.body}>
        <div className={s.cols} data-cols="3" data-early="">
          <div className={s.col}>
            <Panel title="Name, tone and voice">
              <Field label="Name">
                <input className={s.in} defaultValue={SILAS.name} onChange={touch} />
              </Field>
              <Field label="Tone">
                <select className={s.in} defaultValue={SILAS.tone} onChange={touch}>
                  <option>{SILAS.tone}</option>
                  <option>Warm and plain</option>
                  <option>Strict</option>
                </select>
              </Field>
              <label className={s.stack}>
                Voice, in your words
                <textarea className={s.in} rows={2} defaultValue={SILAS.voice} onChange={touch} />
              </label>
            </Panel>
            <Panel title="Your rules" aside={`${String(SILAS.rules.length)} rules`}>
              <ol className={s.plain}>
                {SILAS.rules.map((rule, i) => (
                  <li key={rule} className={s.row}>
                    <span className={s.slotNo}>{i + 1}</span>
                    <input
                      className={`${s.in} ${s.grow}`}
                      aria-label={`Rule ${String(i + 1)}`}
                      defaultValue={rule}
                      onChange={touch}
                    />
                    <button
                      type="button"
                      className={s.btn}
                      data-icon=""
                      aria-label={`Delete rule ${String(i + 1)}`}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ol>
              <div className={s.row}>
                <input
                  className={`${s.in} ${s.grow}`}
                  aria-label="New rule"
                  placeholder="A new rule"
                />
                <button type="button" className={s.btn}>
                  Add
                </button>
              </div>
            </Panel>
            <Panel title="Always follows" aside="Core’s own, not yours to change">
              <ul className={s.bullets}>
                {SILAS.always.map((rule) => (
                  <li key={rule}>{rule}</li>
                ))}
              </ul>
            </Panel>
          </div>
          <div className={s.col}>
            <Panel title="Limits and model">
              <Field label="Most turns an hour">
                <input className={s.in} data-kind="number" inputMode="numeric" defaultValue="20" />
              </Field>
              <Field label="Most tool calls a turn">
                <input className={s.in} data-kind="number" inputMode="numeric" defaultValue="6" />
              </Field>
              <Field label="Model for chat">
                <select className={s.in} defaultValue="Medium">
                  {MODELS.map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              </Field>
              <Field label="Model for hard questions">
                <select className={s.in} defaultValue="Large">
                  {MODELS.map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              </Field>
              <Row label="Step up to the larger model when stuck">
                <Local label="Step up when stuck" start={true} />
              </Row>
            </Panel>
            <Panel title="Telegram" aside={<Chip tone="info">Live</Chip>}>
              <Row label="The bot is listening" note="Last message 4 minutes ago">
                <button type="button" className={s.btn}>
                  Send a test
                </button>
              </Row>
            </Panel>
            <Panel title="Alerts">
              {SILAS.alerts.map((a) => (
                <Row key={a.title} label={a.title}>
                  <Local label={a.title} start={a.on} />
                </Row>
              ))}
            </Panel>
            <Panel title="Nudges, overall" aside="Each nudge is on its portal’s page">
              <Field label="Most nudges a day">
                <input className={s.in} data-kind="number" inputMode="numeric" defaultValue="6" />
              </Field>
              <Field label="Snooze">
                <input className={s.in} data-kind="number" inputMode="numeric" defaultValue="20" />
                <span className={s.unit}>min</span>
              </Field>
              <Field label="Quiet hours">
                <input className={s.in} data-kind="time" defaultValue="22:00" />
                <span className={s.unit}>to</span>
                <input
                  className={s.in}
                  data-kind="time"
                  defaultValue="07:00"
                  aria-label="Quiet hours end"
                />
              </Field>
              <Row label="Every lock" note="1 room is locked now">
                <button type="button" className={s.btn}>
                  Release every lock
                </button>
              </Row>
            </Panel>
          </div>
          <div className={s.col}>
            <Panel title="Try it" aside="Uses the saved settings">
              <label className={s.stack}>
                Message to {SILAS.name}
                <textarea className={s.in} rows={2} defaultValue="Which lamps are on?" />
              </label>
              <div className={s.actions}>
                <select className={s.in} aria-label="Model for this message" defaultValue="Auto">
                  <option>Auto</option>
                  {MODELS.map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
                <button type="button" className={s.btn}>
                  Ask
                </button>
              </div>
              <div className={s.answer} role="region" aria-label="Answer">
                <p>{SILAS.answer}</p>
                <span className={s.note}>Lamps · 1 tool call · $0.002</span>
              </div>
            </Panel>
            <Panel title="Days">
              {SILAS.days.map((d) => (
                <Row key={d.day} label={d.day}>
                  <span className={s.num}>{d.line}</span>
                </Row>
              ))}
            </Panel>
            <Panel title="Exact prompt" aside="Read only">
              <pre className={s.pre} aria-label="System prompt" tabIndex={0}>
                {SILAS.prompt}
              </pre>
            </Panel>
          </div>
        </div>
      </div>
    </>
  )
}
