// The four pages the brief asks no capture of, drawn plainly so the rail leads somewhere and every
// card of today's hub has a place: Automations, Usage, Settings, System. Dev only (#582,
// direction B).
import { AUTOMATIONS, PORTALS, PROPOSALS } from './data.ts'
import { Field, LocalLever, Panel, Row, Select, toneVar } from './parts.tsx'
import s from './wall.module.css'

export function AutomationsPage() {
  const clusters = [...new Set(AUTOMATIONS.map((a) => a.cluster))]
  return (
    <div className={s.page}>
      <header className={s.pageHead}>
        <div>
          <h1>Automations</h1>
          <p>What runs on its own, with no AI: a trigger, its conditions, its actions.</p>
        </div>
        <p className={s.muted}>To add one, ask Silas.</p>
      </header>
      <div className={s.masonry}>
        <Panel
          title="Waiting for your yes"
          aside={<span className={s.stud}>{PROPOSALS.length}</span>}
        >
          {PROPOSALS.map((p) => (
            <div key={p.title} className={s.auto}>
              <Row title={p.title} note={p.summary} />
              <div className={s.actions}>
                <button type="button" className={s.btn}>
                  Not now
                </button>
                <button type="button" className={s.btn}>
                  Dry run
                </button>
                <button type="button" className={s.btn}>
                  Approve
                </button>
              </div>
            </div>
          ))}
        </Panel>
        {clusters.map((c) => (
          <Panel key={c} title={c}>
            {AUTOMATIONS.filter((a) => a.cluster === c).map((a) => (
              <div key={a.title} className={s.auto}>
                <Row title={a.title} note={a.summary}>
                  <LocalLever label={a.title} start={a.on} disabled={a.tone === 'warn'} />
                </Row>
                <p className={s.last}>
                  <i style={{ background: toneVar(a.tone) }} aria-hidden="true" />
                  {a.owner} · {a.last}
                </p>
              </div>
            ))}
          </Panel>
        ))}
      </div>
    </div>
  )
}

function Meter(props: { label: string; spent: string; cap: string; part: number }) {
  return (
    <div className={s.meter}>
      <div>
        <span>{props.label}</span>
        <strong>{props.spent}</strong>
        <span>of {props.cap}</span>
      </div>
      <progress value={props.part} max={1} aria-label={`${props.label} spend`} />
    </div>
  )
}

export function UsagePage() {
  return (
    <div className={s.page}>
      <header className={s.pageHead}>
        <div>
          <h1>Usage</h1>
          <p>What the AI calls cost, and the caps that stop them.</p>
        </div>
      </header>
      <div className={s.masonry}>
        <Panel title="Spend">
          <Meter label="Today" spent="$0.12" cap="$1.00" part={0.12} />
          <Meter label="This month" spent="$3.40" cap="$15.00" part={0.23} />
        </Panel>
        <Panel title="By caller, this month">
          <Row title="Silas, messages" note="41 calls">
            <span className={s.num}>$2.10</span>
          </Row>
          <Row title="Silas, turns it started" note="18 calls">
            <span className={s.num}>$0.95</span>
          </Row>
          <Row title="Meals" note="7 calls">
            <span className={s.num}>$0.35</span>
          </Row>
        </Panel>
        <Panel title="Caps">
          <div className={s.fields}>
            <Field label="A day, $">
              <input className={s.input} type="number" defaultValue={1} step={0.25} />
            </Field>
            <Field label="A month, $">
              <input className={s.input} type="number" defaultValue={15} />
            </Field>
            <Field label="A caller a day, $">
              <input className={s.input} type="number" defaultValue={0.5} step={0.25} />
            </Field>
            <Field label="Warn at, %">
              <input className={s.input} type="number" defaultValue={80} />
            </Field>
          </div>
          <div className={s.actions}>
            <button type="button" className={s.gold}>
              Save caps
            </button>
          </div>
        </Panel>
      </div>
    </div>
  )
}

export function SettingsPage() {
  return (
    <div className={s.page}>
      <header className={s.pageHead}>
        <div>
          <h1>Settings</h1>
          <p>The keys that call Silas, and who it works for.</p>
        </div>
      </header>
      <div className={s.masonry}>
        <Panel title="Hotkeys">
          <Row title="Open the hub">
            <kbd className={s.kbd}>Win + Shift + H</kbd>
          </Row>
          <Row title="Show or hide the desktop">
            <kbd className={s.kbd}>Win + Shift + D</kbd>
          </Row>
          <Row title="Write down a finding">
            <kbd className={s.kbd}>Win + Shift + F</kbd>
          </Row>
        </Panel>
        <Panel title="Profile">
          <div className={s.fields}>
            <Field label="What Silas calls you">
              <input className={s.input} defaultValue="Example Owner" />
            </Field>
            <Field label="The day starts at">
              <input className={s.input} type="time" defaultValue="04:00" />
            </Field>
            <Field label="Units">
              <Select options={['Metric', 'Imperial']} />
            </Field>
          </div>
        </Panel>
      </div>
    </div>
  )
}

export function SystemPage() {
  return (
    <div className={s.page}>
      <header className={s.pageHead}>
        <div>
          <h1>System</h1>
          <p>What is installed and what runs on a clock. Read only.</p>
        </div>
      </header>
      <div className={s.masonry}>
        <Panel title="Plugins" aside={<span className={s.count}>{PORTALS.length} installed</span>}>
          <ul className={s.plainList}>
            {PORTALS.slice(0, 8).map((p) => (
              <li key={p.id}>
                <span>{p.name}</span>
                <span className={s.num}>0.1.0</span>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="Scheduled jobs">
          <ul className={s.plainList}>
            <li>
              <span>Nightly backup</span>
              <span className={s.num}>03:00</span>
            </li>
            <li>
              <span>Journal streak</span>
              <span className={s.num}>00:05</span>
            </li>
            <li>
              <span>Scale, daily line</span>
              <span className={s.num}>06:00</span>
            </li>
          </ul>
        </Panel>
        <Panel title="Findings" aside={<span className={s.count}>2 saved</span>}>
          <Row title="The dock overlaps a slot" note="Yesterday 20:14 · with a capture" />
          <Row title="A tile’s name is cut short" note="Yesterday 19:02" />
          <div className={s.actions}>
            <button type="button" className={s.btn}>
              Open the folder
            </button>
          </div>
        </Panel>
      </div>
    </div>
  )
}
