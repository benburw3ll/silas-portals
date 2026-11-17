// The Silas page: who Silas is and what holds for every portal (name, rules, limits, Telegram,
// alerts, days, the nudges' shared settings, the prompt, "Try it"). What Silas may do with one
// portal, and that portal's nudges, are on the portal's own page. Dev only (#582, direction B).
import { Choice, Field, LocalLever, Panel, Row, Select } from './parts.tsx'
import s from './wall.module.css'

const RULES = ['Keep answers to three sentences.', 'Never message between 22:00 and 07:00.']
const CORE_RULES = [
  'Asks before anything that costs money.',
  'Never raises its own limits.',
  'Says so when it does not know.',
]

export function SilasPage() {
  return (
    <div className={s.page}>
      <header className={s.pageHead}>
        <div>
          <h1>Silas</h1>
          <p>
            Who Silas is, everywhere. What it may do with one portal is on{' '}
            <a className={s.textLink} href="#page=portals">
              that portal’s page
            </a>
            .
          </p>
        </div>
      </header>
      <div className={s.masonry}>
        <Panel title="Name, tone and voice">
          <div className={s.fields}>
            <Field label="Name">
              <input className={s.input} defaultValue="Silas" />
            </Field>
            <Field label="Tone">
              <Select options={['Dry', 'Warm', 'Plain']} />
            </Field>
            <Field label="Voice">
              <Select options={['Example voice 1', 'Example voice 2', 'No voice']} />
            </Field>
          </div>
        </Panel>
        <Panel title="Your rules" aside={<span className={s.count}>{RULES.length} rules</span>}>
          <ol className={s.rules}>
            {RULES.map((r, i) => (
              <li key={r}>
                <input className={s.input} defaultValue={r} aria-label={`Rule ${String(i + 1)}`} />
                <button
                  type="button"
                  className={s.icon}
                  aria-label={`Delete rule ${String(i + 1)}`}
                >
                  ×
                </button>
              </li>
            ))}
            <li>
              <input className={s.input} placeholder="A new rule" aria-label="New rule" />
              <button type="button" className={s.btn}>
                Add
              </button>
            </li>
          </ol>
        </Panel>
        <Panel title="Always follows">
          <ul className={s.plainList}>
            {CORE_RULES.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </Panel>
        <Panel title="Limits and model">
          <div className={s.fields}>
            <Field label="Turns a day" hint="Silas stops starting turns after this many.">
              <input className={s.input} type="number" defaultValue={20} />
            </Field>
            <Field label="Everyday model">
              <Select options={['Example small', 'Example large']} />
            </Field>
            <Field label="Hard questions">
              <Select options={['Example large', 'Example small']} />
            </Field>
          </div>
          <p className={s.lead}>
            Spend and its caps are on the{' '}
            <a className={s.textLink} href="#page=usage">
              Usage page
            </a>
            .
          </p>
        </Panel>
        <Panel
          title="Telegram"
          aside={
            <span className={s.word} style={{ color: 'var(--wb-tone-good)' }}>
              Connected
            </span>
          }
        >
          <Row title="Messages from Telegram" note="The bot answers the one chat it is paired with">
            <LocalLever label="Messages from Telegram" start />
          </Row>
          <Row title="Pairing" note="Paired 12 days ago">
            <button type="button" className={s.btn}>
              Pair again
            </button>
          </Row>
        </Panel>
        <Panel title="Alerts">
          <Row title="Quiet hours" note="Alerts wait until they end">
            <span className={s.pair}>
              <input className={s.input} type="time" defaultValue="22:00" aria-label="Quiet from" />
              <input
                className={s.input}
                type="time"
                defaultValue="07:00"
                aria-label="Quiet until"
              />
            </span>
          </Row>
          <Row title="At most an hour">
            <input className={s.input} type="number" defaultValue={4} aria-label="Alerts an hour" />
          </Row>
          <Row title="Deliver to">
            <Choice
              label="Deliver alerts to"
              options={['Telegram', 'Desktop', 'Both']}
              start="Both"
            />
          </Row>
        </Panel>
        <Panel title="Days">
          <Row title="Workdays" note="Monday to Friday">
            <span className={s.pair}>
              <input
                className={s.input}
                type="time"
                defaultValue="07:00"
                aria-label="Workdays start"
              />
              <input
                className={s.input}
                type="time"
                defaultValue="22:00"
                aria-label="Workdays end"
              />
            </span>
          </Row>
          <Row title="Rest days" note="Saturday and Sunday">
            <span className={s.pair}>
              <input
                className={s.input}
                type="time"
                defaultValue="08:30"
                aria-label="Rest days start"
              />
              <input
                className={s.input}
                type="time"
                defaultValue="23:00"
                aria-label="Rest days end"
              />
            </span>
          </Row>
        </Panel>
        <Panel title="Nudges, for every portal">
          <Row title="Lock action">
            <Select label="Lock action" options={['Dim to a colour', 'Switch off']} />
          </Row>
          <Row title="Lock colour">
            <Select label="Lock colour" options={['Red', 'Amber', 'Violet']} />
          </Row>
          <Row title="Release every lock" note="Every locked room goes back to how it was">
            <button type="button" className={s.btn}>
              Release
            </button>
          </Row>
          <p className={s.lead}>Each nudge’s switch, lock and room are on its portal’s page.</p>
        </Panel>
        <Panel
          title="Exact prompt"
          aside={
            <button type="button" className={s.btn} aria-expanded="false">
              Show all
            </button>
          }
        >
          <pre className={s.pre} aria-label="System prompt">
            {'You are Silas, a dry and brief coach.\nRules: keep answers to three sentences. …'}
          </pre>
        </Panel>
        <Panel title="Try it">
          <p className={s.lead}>Asks Silas as a Telegram message would. These are real AI calls.</p>
          <textarea
            className={s.input}
            rows={2}
            aria-label="Message to Silas"
            placeholder="Ask something"
          />
          <div className={s.actions}>
            <Select
              label="Model for this message"
              options={['Auto', 'Example small', 'Example large']}
            />
            <button type="button" className={s.btn}>
              Ask
            </button>
          </div>
        </Panel>
      </div>
      <div className={s.savebar} role="region" aria-label="Unsaved changes">
        <span>2 unsaved changes: Tone, Rule 2</span>
        <button type="button" className={s.btn}>
          Discard
        </button>
        <button type="button" className={s.gold}>
          Save
        </button>
      </div>
    </div>
  )
}
