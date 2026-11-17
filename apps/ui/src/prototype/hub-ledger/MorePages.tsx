// The four pages the brief asks no capture of, drawn so the sidebar leads somewhere and every
// card of today's hub has a place to point at: Automations, Usage, Settings and System.
import { useState } from 'react'
import { AUTOMATIONS, CALLERS, CAPS, FINDINGS, HOTKEYS, JOBS, PORTALS, WAITING } from './data.ts'
import { useLedger } from './HubLedger.tsx'
import s from './ledger.module.css'
import { Chip, Field, Panel, Row, StateWord, Switch } from './parts.tsx'

const money = (n: number) => `$${n.toFixed(2)}`

function Local(props: { label: string; start: boolean }) {
  const [on, setOn] = useState(props.start)
  return <Switch checked={on} label={props.label} onChange={setOn} />
}

export function AutomationsPage() {
  const { href } = useLedger()
  const owner = (name: string) => PORTALS.find((p) => p.name === name)?.id
  return (
    <>
      <header className={s.pageHead}>
        <div className={s.pageTitle}>
          <h2>Automations</h2>
          <p className={s.sub}>
            <span className={s.num}>{AUTOMATIONS.length}</span> contraptions ·{' '}
            <span className={s.num}>{WAITING}</span> experiments waiting for your yes
          </p>
        </div>
      </header>
      <div className={s.body}>
        <div className={s.cols} data-cols="2" data-early="">
          <div className={s.col}>
            <Panel title="Running and drafts" aside="Each also shows on its portal’s page">
              {AUTOMATIONS.map((a) => (
                <Row
                  key={a.id}
                  label={
                    <>
                      <b>{a.name}</b>{' '}
                      <Chip tone={a.state === 'Live' ? 'info' : 'neutral'}>{a.state}</Chip>
                    </>
                  }
                  note={
                    <>
                      <a href={href('portals', owner(a.owner))}>{a.owner}</a> · {a.when} · {a.last}
                    </>
                  }
                >
                  <button type="button" className={s.btn}>
                    Dry run
                  </button>
                  <Local label={a.name} start={a.on} />
                </Row>
              ))}
            </Panel>
          </div>
          <div className={s.col}>
            <Panel title="Waiting for your yes" aside={<Chip tone="warn">{WAITING} waiting</Chip>}>
              <Row
                label={<b>All out when away</b>}
                note="Lamps · proposed today · switches 4 lamps"
              >
                <button type="button" className={s.btn}>
                  Decline
                </button>
                <button type="button" className={s.btn} data-primary="">
                  Approve
                </button>
              </Row>
              <Row
                label={<b>Weigh-in at 07:00</b>}
                note="Scale · proposed yesterday · moves a time"
              >
                <button type="button" className={s.btn}>
                  Decline
                </button>
                <button type="button" className={s.btn}>
                  Approve
                </button>
              </Row>
            </Panel>
            <Panel title="History">
              <Row label="Evening scene 15 minutes later" note="Lamps · approved 3 days ago" />
              <Row label="Message at noon" note="Journal · declined 5 days ago" />
            </Panel>
          </div>
        </div>
      </div>
    </>
  )
}

export function UsagePage() {
  return (
    <>
      <header className={s.pageHead}>
        <div className={s.pageTitle}>
          <h2>Usage</h2>
          <p className={s.sub}>What the assistant has spent, and the caps that stop it</p>
        </div>
      </header>
      <div className={s.body}>
        <div className={s.cols} data-cols="3" data-early="">
          <div className={s.col}>
            <Panel title="AI caps">
              {CAPS.map((c) => (
                <div key={c.label} className={s.meter}>
                  <span>
                    {c.label}
                    <span className={s.num}>
                      {money(c.spent)} of {money(c.cap)}
                    </span>
                  </span>
                  <progress value={c.spent} max={c.cap} aria-label={`${c.label} spend`} />
                </div>
              ))}
            </Panel>
          </div>
          <div className={s.col}>
            <Panel title="Today by caller">
              {CALLERS.map((c) => (
                <Row key={c.name} label={c.name}>
                  <span className={s.num}>{money(c.spent)}</span>
                </Row>
              ))}
            </Panel>
          </div>
          <div className={s.col}>
            <Panel title="Change caps" aside="Raising one asks you twice">
              <Field label="A day">
                <span className={s.unit}>$</span>
                <input
                  className={s.in}
                  data-kind="number"
                  inputMode="decimal"
                  defaultValue="1.00"
                />
              </Field>
              <Field label="A month">
                <span className={s.unit}>$</span>
                <input
                  className={s.in}
                  data-kind="number"
                  inputMode="decimal"
                  defaultValue="15.00"
                />
              </Field>
              <Field label="A day per caller">
                <span className={s.unit}>$</span>
                <input
                  className={s.in}
                  data-kind="number"
                  inputMode="decimal"
                  defaultValue="0.50"
                />
              </Field>
              <div className={s.actions}>
                <button type="button" className={s.btn} data-primary="">
                  Save caps
                </button>
              </div>
            </Panel>
          </div>
        </div>
      </div>
    </>
  )
}

export function SettingsPage() {
  return (
    <>
      <header className={s.pageHead}>
        <div className={s.pageTitle}>
          <h2>Settings</h2>
          <p className={s.sub}>The hotkeys and the owner’s profile</p>
        </div>
      </header>
      <div className={s.body}>
        <div className={s.cols} data-cols="2" data-early="">
          <div className={s.col}>
            <Panel title="Hotkeys">
              {HOTKEYS.map((h) => (
                <Field key={h.label} label={h.label}>
                  <input className={s.in} defaultValue={h.keys} />
                </Field>
              ))}
              <div className={s.actions}>
                <button type="button" className={s.btn}>
                  Save hotkeys
                </button>
              </div>
            </Panel>
          </div>
          <div className={s.col}>
            <Panel title="Owner profile">
              <Field label="Name">
                <input className={s.in} defaultValue="Example Owner" />
              </Field>
              <Field label="Time zone">
                <input className={s.in} defaultValue="Etc/UTC" />
              </Field>
              <Field label="Weight unit">
                <select className={s.in} defaultValue="kg">
                  <option>kg</option>
                  <option>lb</option>
                </select>
              </Field>
              <Field label="Day starts at">
                <input className={s.in} data-kind="time" defaultValue="04:00" />
              </Field>
              <div className={s.actions}>
                <button type="button" className={s.btn} data-primary="">
                  Save profile
                </button>
              </div>
            </Panel>
          </div>
        </div>
      </div>
    </>
  )
}

export function SystemPage() {
  const { href, isOn } = useLedger()
  return (
    <>
      <header className={s.pageHead}>
        <div className={s.pageTitle}>
          <h2>System</h2>
          <p className={s.sub}>Read only: what core has loaded, what it runs, and your findings</p>
        </div>
      </header>
      <div className={s.body}>
        <div className={s.cols} data-cols="3" data-early="">
          <div className={s.col}>
            <Panel title="Plugins" aside={`${String(PORTALS.length)} loaded`}>
              {PORTALS.map((p) => (
                <Row key={p.id} label={<a href={href('portals', p.id)}>{p.name}</a>}>
                  <StateWord
                    word={isOn(p.id) ? 'Loaded' : 'Off'}
                    tone={isOn(p.id) ? 'good' : 'neutral'}
                  />
                </Row>
              ))}
            </Panel>
          </div>
          <div className={s.col}>
            <Panel title="Scheduled jobs">
              {JOBS.map((j) => (
                <Row key={j.name} label={<code>{j.name}</code>} note={`${j.every} · ${j.last}`}>
                  <StateWord word={j.ok ? 'Ran' : 'Failed'} tone={j.ok ? 'good' : 'bad'} />
                </Row>
              ))}
            </Panel>
            <Panel title="Connections">
              <Row label="Core" note="This machine · API 1">
                <StateWord word="Running" tone="good" />
              </Row>
              <Row label="Telegram" note="Polling">
                <StateWord word="Running" tone="good" />
              </Row>
            </Panel>
          </div>
          <div className={s.col}>
            <Panel title="Findings" aside="Saved with the finding hotkey">
              {FINDINGS.map((f) => (
                <Row key={f.name} label={f.note} note={`${f.name} · ${f.when}`}>
                  <button type="button" className={s.btn}>
                    Open
                  </button>
                  <button type="button" className={s.btn} aria-label={`Delete ${f.name}`}>
                    Delete
                  </button>
                </Row>
              ))}
            </Panel>
          </div>
        </div>
      </div>
    </>
  )
}
