// One portal's page, master and detail: from 1,100 px the portals stay as a narrow list beside the
// page, so the owner steps from portal to portal; under it the page stands alone with a back
// link. The page is one scroll with a sticky section list. Dev only (#582, direction B).
import {
  CLUSTERS,
  detailOf,
  NEEDS_SETUP,
  PORTALS,
  ROOMS,
  SLOT_CHOICES,
  stateOf,
  type May,
  type WallPortal,
} from './data.ts'
import type { Switches, WallProps } from './HubWall.tsx'
import { Choice, Field, Lever, LocalLever, Orb, Panel, Row, Select, toneVar } from './parts.tsx'
import s from './wall.module.css'

const MAY: Record<May, string> = { auto: 'Auto', ask: 'Ask', never: 'Never' }
const SECTIONS = [
  ['goals', 'Goals'],
  ['nudges', 'Nudges'],
  ['automations', 'Automations'],
  ['may', 'Silas may'],
  ['views', 'Slot views'],
  ['desktop', 'Desktop'],
] as const

interface Props extends WallProps {
  id: string
}

/**
 * One portal as a row: orb, name, state word, lever. The master list's row, and the Portals page's
 * compact rows (which always show the state word; the list shows only the words that need you).
 */
export function PortalRow(props: {
  portal: WallPortal
  more: string
  on: Switches
  flip: WallProps['flip']
  current?: boolean
  everyWord?: boolean
}) {
  const { portal: p, more, on, flip, current = false, everyWord = false } = props
  const isOn = on[p.id] ?? p.on
  const state = stateOf(p, isOn)
  const word = everyWord || (state.word !== 'Ready' && state.word !== 'Off')
  return (
    <li className={s.portalRow} data-off={!isOn || undefined}>
      <a href={`#page=portal&id=${p.id}${more}`} aria-current={current ? 'true' : undefined}>
        <Orb glyph={p.glyph} tone={state.tone} size={30} off={!isOn} />
        <span className={s.listText}>
          <strong>{p.name}</strong>
          {word && <span style={{ color: toneVar(state.tone) }}>{state.word}</span>}
        </span>
      </a>
      <Lever
        label={p.name}
        on={isOn}
        onChange={(next) => {
          flip(p.id, next)
        }}
      />
    </li>
  )
}

function PortalList({ id, portals, more, on, flip }: Props) {
  return (
    <nav className={s.list} aria-label="Portals">
      <a className={s.back} href={`#page=portals${more}`}>
        <span aria-hidden="true">‹</span> All portals
      </a>
      {CLUSTERS.map((c) => (
        <section key={c.id} aria-label={c.title}>
          <h2>{c.title}</h2>
          <ul>
            {portals
              .filter((p) => p.cluster === c.id)
              .map((p) => (
                <PortalRow
                  key={p.id}
                  portal={p}
                  more={more}
                  on={on}
                  flip={flip}
                  current={p.id === id}
                />
              ))}
          </ul>
        </section>
      ))}
    </nav>
  )
}

export function PortalPage(props: Props) {
  const { id, portals, more, on, flip } = props
  const p = portals.find((x) => x.id === id) ?? PORTALS[0]
  if (p === undefined) return null
  const isOn = on[p.id] ?? p.on
  const state = stateOf(p, isOn)
  const d = detailOf(p)
  const cluster = CLUSTERS.find((c) => c.id === p.cluster)?.title ?? 'Home'
  return (
    <div className={s.masterDetail}>
      <PortalList {...props} id={p.id} />
      <article className={s.detail} aria-labelledby="portal-name">
        <a className={`${s.back} ${s.backAlone}`} href={`#page=portals${more}`}>
          <span aria-hidden="true">‹</span> Portals
        </a>
        <header className={s.portalHead}>
          <Orb glyph={p.glyph} tone={state.tone} size={88} off={!isOn} />
          <div>
            <h1 id="portal-name">{p.name}</h1>
            <p>{p.about}</p>
          </div>
          <div className={s.portalState}>
            <span className={s.word} style={{ color: toneVar(state.tone) }}>
              {state.word}
            </span>
            <Lever
              label={`${p.name} portal`}
              on={isOn}
              onChange={(next) => {
                flip(p.id, next)
              }}
            />
          </div>
        </header>
        {isOn && p.id === NEEDS_SETUP && (
          <div className={s.setup} role="group" aria-label="Set up">
            <div>
              <strong>One step left: connect the band</strong>
              <span>
                Sign in with the band’s maker; this portal starts reading when you are back.
              </span>
            </div>
            <button type="button" className={s.gold}>
              Connect
            </button>
          </div>
        )}
        {isOn && p.health === 'failing' && (
          <div className={s.setup} data-tone="bad" role="group" aria-label="Not responding">
            <div>
              <strong>No answer for 5 minutes</strong>
              <span>Its last reading was at 14:05. Silas keeps trying once a minute.</span>
            </div>
            <button type="button" className={s.btn}>
              Try now
            </button>
          </div>
        )}
        <nav className={s.sections} aria-label="On this page">
          {SECTIONS.map(([key, label]) => (
            <a
              key={key}
              href={`#page=portal&id=${p.id}&at=${key}`}
              onClick={(e) => {
                e.preventDefault()
                document.getElementById(key)?.scrollIntoView({ block: 'start' })
              }}
            >
              {label}
            </a>
          ))}
        </nav>
        <div className={s.columns}>
          <Panel title="Goals and times" id="goals">
            <p className={s.lead}>
              What this portal’s master works toward. Nudges start at these times.
            </p>
            <div className={s.fields}>
              {d.goals.map((g) => (
                <Field key={g.label} label={g.label} wide={g.kind === 'text'}>
                  <input className={s.input} type={g.kind} defaultValue={g.value} />
                </Field>
              ))}
            </div>
          </Panel>
          <Panel
            title="Nudges"
            id="nudges"
            aside={<span className={s.count}>{d.nudges.filter((n) => n.on).length} on</span>}
          >
            {d.nudges.length === 0 && <p className={s.muted}>This portal has no nudges.</p>}
            {d.nudges.map((n) => (
              <div key={n.title} className={s.nudge} role="group" aria-label={n.title}>
                <Row title={n.title} note={n.when}>
                  <LocalLever label={n.title} start={n.on} />
                </Row>
                {n.lock !== null && (
                  <div className={s.nudgeLock}>
                    <span>Lock the lights</span>
                    <LocalLever label={`Lock the lights for ${n.title}`} start={n.lock} />
                    <Select label={`Room for ${n.title}`} options={ROOMS} start={n.room} />
                  </div>
                )}
              </div>
            ))}
          </Panel>
          <Panel
            title="Automations"
            id="automations"
            aside={
              <a className={s.textLink} href="#page=automations">
                All automations
              </a>
            }
          >
            {d.automations.length === 0 && (
              <p className={s.muted}>This portal owns no automations.</p>
            )}
            {d.automations.map((a) => (
              <div key={a.title} className={s.auto}>
                <Row title={a.title} note={a.summary}>
                  <LocalLever label={a.title} start={a.on} />
                </Row>
                <p className={s.last}>
                  <i style={{ background: toneVar(a.tone) }} aria-hidden="true" />
                  {a.last}
                </p>
              </div>
            ))}
          </Panel>
          <Panel title="What Silas may do" id="may">
            <p className={s.lead}>
              Auto runs. Ask waits for your OK when Silas starts it. Never is never offered.
            </p>
            {d.may.map((m) => (
              <Row key={m.action} title={m.action}>
                <Choice label={m.action} options={['Auto', 'Ask', 'Never']} start={MAY[m.level]} />
              </Row>
            ))}
          </Panel>
          <Panel title="Slot views" id="views">
            <p className={s.lead}>The glances this portal offers, and the slot that shows each.</p>
            {d.views.length === 0 && <p className={s.muted}>This portal has no glance views.</p>}
            {d.views.map((v) => (
              <Row key={v.name} title={v.name} note={v.shape}>
                <Select label={`Slot for ${v.name}`} options={SLOT_CHOICES} start={v.slot} />
              </Row>
            ))}
          </Panel>
          <Panel title="On the desktop" id="desktop">
            {d.belt === null ? (
              <p className={s.muted}>This portal has no widget: it works in the background.</p>
            ) : (
              <>
                <Row title="Cluster" note="Where Tidy puts its widget">
                  <Select label="Cluster" options={['Home', 'Body', 'Mind']} start={cluster} />
                </Row>
                <Row title="Compact widget" note="Default follows the Desktop page">
                  <Choice
                    label="Compact widget"
                    options={['Default', 'On', 'Off']}
                    start={d.compact}
                  />
                </Row>
                <Row title="On the belt" note={`Socket ${String(d.belt)} of 9`}>
                  <LocalLever label="On the belt" start />
                </Row>
              </>
            )}
          </Panel>
        </div>
      </article>
    </div>
  )
}
