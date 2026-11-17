// The Portals page: every portal as a compact tile, grouped by cluster, with its glyph, its state
// word and its switch. A tile is a link to the portal's own page; the switch sits beside the
// link, never inside it. Off portals are dim but stay where they were.
import { useEffect, useRef, useState } from 'react'
import {
  counts,
  grouped,
  PORTALS,
  SEARCH_FROM,
  stateWord,
  type LedgerPortal,
  type Show,
} from './data.ts'
import { useLedger } from './HubLedger.tsx'
import s from './ledger.module.css'
import { Ring, Seg, StateWord, Switch } from './parts.tsx'

function Tile({ portal }: { portal: LedgerPortal }) {
  const { href, isOn, setOn } = useLedger()
  const on = isOn(portal.id)
  const state = stateWord(portal, on)
  return (
    <li className={s.tile} data-off={on ? undefined : ''}>
      <a href={href('portals', portal.id)} className={s.tileLink}>
        <Ring glyph={portal.glyph} tone={state.tone} off={!on} />
        <span className={s.tileName} title={portal.name}>
          {portal.name}
        </span>
        <StateWord {...state} />
        {/* What it says now: shown only where the window is tall enough for a third line. */}
        {on && (
          <span className={s.tileDetail} title={portal.detail}>
            {portal.detail}
          </span>
        )}
      </a>
      <Switch
        checked={on}
        label={`${portal.name} on`}
        onChange={(next) => {
          setOn(portal.id, next)
        }}
      />
    </li>
  )
}

export function PortalsPage() {
  const { isOn } = useLedger()
  const [query, setQuery] = useState('')
  const [show, setShow] = useState<Show>('all')
  const search = useRef<HTMLInputElement>(null)
  // "/" jumps to the search field, as it does in most lists.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target
      const typing = t instanceof HTMLElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)
      if (e.key === '/' && !typing) {
        e.preventDefault()
        search.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [])
  const n = counts(PORTALS, isOn)
  const clusters = grouped(PORTALS, isOn, query, show)
  // Each choice carries its count, so the head needs no summary line.
  const choice = (value: Show, label: string) => ({
    value,
    label: (
      <>
        {label} <span className={s.segCount}>{n[value]}</span>
      </>
    ),
  })
  return (
    <>
      <header className={s.pageHead}>
        <div className={s.pageTitle}>
          <h2>Portals</h2>
        </div>
        <div className={s.tools}>
          {PORTALS.length >= SEARCH_FROM && (
            <input
              ref={search}
              type="search"
              className={s.search}
              placeholder="Find a portal"
              aria-label="Find a portal"
              aria-keyshortcuts="/"
              value={query}
              onChange={(e) => {
                setQuery(e.currentTarget.value)
              }}
            />
          )}
          <Seg
            label="Show"
            value={show}
            onChange={setShow}
            choices={[
              choice('all', 'All'),
              choice('on', 'On'),
              choice('off', 'Off'),
              choice('needs', 'Needs you'),
            ]}
          />
        </div>
      </header>
      <div className={s.body}>
        {clusters.map((c) => (
          <section key={c.id} aria-label={c.title}>
            <h3 className={s.cluster}>
              {c.title} <span>· {c.portals.length}</span>
            </h3>
            <ul className={s.tiles}>
              {c.portals.map((p) => (
                <Tile key={p.id} portal={p} />
              ))}
            </ul>
          </section>
        ))}
        {clusters.length === 0 && (
          <p className={s.empty} role="status">
            No portal matches. Clear the search, or show all.
          </p>
        )}
      </div>
    </>
  )
}
