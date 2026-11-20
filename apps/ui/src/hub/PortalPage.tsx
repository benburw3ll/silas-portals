// A portal's own page (#616; docs/design/v1-screens.md, section 7, "A portal's page"):
// `#/portals/<id>`. From 1,100 px the list of every portal beside it, by cluster, the current one
// framed; under it a "Portals" back link. The head has the glyph, the name, the description and
// notes, the state word and the switch, and a band with the setup step or the failure; then the
// section list and the five sections, each reading its own list.
import { Toggle } from '@silas/ui'
import { useEffect } from 'react'
import { Layout, PortalStates, type PortalStatus, PortalSwitches, useCoreGet } from './api.ts'
import styles from './Hub.module.css'
import { PortalMark, PortalRow, stateWord, wordColour } from './PortalParts.tsx'
import own from './PortalPage.module.css'
import {
  AutomationsSection,
  DesktopSection,
  GoalsSection,
  MaySection,
  NudgesSection,
  SECTIONS,
  type SectionProps,
} from './PortalSections.tsx'
import { PortalsPage, SWITCHES, SwitchLines, usePortalSwitch } from './PortalsPage.tsx'
import { portalHref } from './route.ts'
import { portalState, type Shelf, SHELVES } from './wall.ts'

type Switch = PortalSwitches['plugins'][number]

/** `?scene=1` while the hub is on the hub screen, so every link stays there. */
const sceneQuery = (hash: string) => (/[?&]scene=1(&|$)/.test(hash) ? '?scene=1' : '')

export function PortalPage({ id }: { id: string }) {
  const switches = useCoreGet(SWITCHES, PortalSwitches)
  const layout = useCoreGet('/v1/layout', Layout)
  const status = useCoreGet('/v1/portals/status', PortalStates, { refetchMs: 30_000 })
  const save = usePortalSwitch()
  const portals = switches.data?.plugins ?? []
  const p = portals.find((x) => x.id === id)
  const query = sceneQuery(location.hash)
  const unknown = switches.data !== undefined && p === undefined
  // An unknown id lands on Portals, and the address says so.
  useEffect(() => {
    if (unknown) history.replaceState(history.state, '', `#/portals${query}`)
  }, [unknown, query])
  if (unknown) return <PortalsPage />
  const saved = new Map((layout.data?.widgets ?? []).map((w) => [w.widget, w.cluster]))
  const shelfOf = (x: Switch): Shelf =>
    x.widget ? (saved.get(x.id) ?? layout.data?.defaultClusters[x.id] ?? 'body') : 'none'
  const statuses = new Map((status.data?.portals ?? []).map((s) => [s.id, s.status]))
  const flip = (x: string, on: boolean) => {
    save.mutate({ id: x, on })
  }
  return (
    <div className={own.masterDetail}>
      <nav className={own.list} aria-label="All portals">
        <a className={own.back} href={`#/portals${query}`}>
          <span aria-hidden="true">‹</span> All portals
        </a>
        {SHELVES.map((s) => {
          const list = portals.filter((x) => shelfOf(x) === s.id)
          if (list.length === 0) return null
          return (
            <section key={s.id} aria-label={s.title}>
              <h2>{s.title}</h2>
              <ul>
                {list.map((x) => (
                  <PortalRow
                    key={x.id}
                    portal={x}
                    state={portalState(x, statuses.get(x.id))}
                    href={portalHref(x.id, location.hash)}
                    disabled={save.isPending}
                    onSwitch={(on) => {
                      flip(x.id, on)
                    }}
                    current={x.id === id}
                  />
                ))}
              </ul>
            </section>
          )
        })}
      </nav>
      <article className={own.detail} aria-labelledby="portal-name">
        <a className={`${own.back} ${own.backAlone}`} href={`#/portals${query}`}>
          <span aria-hidden="true">‹</span> Portals
        </a>
        {switches.error !== null && <p className={styles.error}>{switches.error.message}</p>}
        {switches.isPending && <p className={styles.muted}>Loading…</p>}
        {p !== undefined && (
          <Detail
            p={p}
            status={statuses.get(p.id)}
            query={query}
            saving={save.isPending}
            onSwitch={(on) => {
              flip(p.id, on)
            }}
          />
        )}
        <SwitchLines restarting={switches.data?.restarting === true} error={save.error} />
      </article>
    </div>
  )
}

/** A plugin's step or cause with its `backticked` parts in the code face, without the backticks. */
function Backticked({ text }: { text: string }) {
  const parts = text.split('`')
  // An unmatched backtick stays a backtick: the text after it is not code.
  if (parts.length % 2 === 0) parts.splice(-2, 2, `${parts.at(-2) ?? ''}\`${parts.at(-1) ?? ''}`)
  return parts.map((part, i) => (i % 2 === 1 ? <code key={i}>{part}</code> : part))
}

function Detail(props: {
  p: Switch
  status: PortalStatus | undefined
  query: string
  saving: boolean
  onSwitch: (on: boolean) => void
}) {
  const { p, status } = props
  const state = portalState(p, status)
  const section: SectionProps = {
    id: p.id,
    name: p.name,
    running: p.running,
    on: p.on,
    widget: p.widget,
    query: props.query,
  }
  return (
    <>
      <header className={own.head}>
        <PortalMark glyph={p.glyph} state={state} large />
        <div className={own.about}>
          <h1 id="portal-name">{p.name}</h1>
          <p>{p.description}</p>
          {p.devOnly && <p className={styles.muted}>Dev only: a dev core runs it.</p>}
          {p.experimental !== undefined && (
            <p className={styles.experimental}>Experimental: {p.experimental}</p>
          )}
        </div>
        <div className={own.state}>
          <span className={own.word} style={{ color: wordColour(state) }}>
            {stateWord(state.word)}
          </span>
          <Toggle
            label={`${p.name} portal`}
            checked={p.on}
            disabled={props.saving}
            onChange={props.onSwitch}
          />
        </div>
      </header>
      {p.on && p.running && status?.state === 'needs-setup' && (
        <div className={own.band} role="group" aria-label="Set up">
          <strong>One step left</strong>
          <span>
            <Backticked text={status.step} />
          </span>
        </div>
      )}
      {p.on && p.running && status?.state === 'failing' && (
        <div className={own.band} data-tone="bad" role="group" aria-label="Not responding">
          <strong>Not responding</strong>
          <span>
            <Backticked text={status.cause} />
          </span>
        </div>
      )}
      <nav className={own.sections} aria-label="On this page">
        {SECTIONS.map(([key, label]) => (
          <a
            key={key}
            href={`#${key}`}
            onClick={(e) => {
              e.preventDefault()
              document.getElementById(key)?.scrollIntoView({ block: 'start' })
            }}
          >
            {label}
          </a>
        ))}
      </nav>
      <div className={own.columns}>
        <GoalsSection {...section} />
        <NudgesSection {...section} />
        <AutomationsSection {...section} />
        <MaySection {...section} />
        <DesktopSection {...section} />
      </div>
    </>
  )
}
