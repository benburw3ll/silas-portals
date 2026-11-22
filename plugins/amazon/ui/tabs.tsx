// The body's tabs (#1041): Shop, Orders, Buy again and Connection across the top once Set-up is
// done, one panel at a time, so the body fits the console's pane at its own width. A tab's count
// is quiet (what is in the cart, what is on the way); a wish waiting for a pick marks Shop amber,
// as it waits on the owner. The chosen tab is violet-underlined and kept for the window in
// localStorage (read and written in try and catch: a window may have none). The arrow keys, Home
// and End move between tabs, as in the hue portal's studio.
import { useState, type CSSProperties, type KeyboardEvent } from 'react'

export const TABS = ['shop', 'orders', 'buy', 'connection'] as const
export type Tab = (typeof TABS)[number]

export const TAB_WORDS: Record<Tab, string> = {
  shop: 'Shop',
  orders: 'Orders',
  buy: 'Buy again',
  connection: 'Connection',
}

/** Where the tab last chosen is kept. */
export const TAB_KEY = 'silas.amazon.tab'

/** The tab last chosen in this window, or null with none (or no storage). */
export function readTab(): Tab | null {
  try {
    const kept = window.localStorage.getItem(TAB_KEY)
    return (TABS as readonly (string | null)[]).includes(kept) ? (kept as Tab) : null
  } catch {
    return null
  }
}

/** Keeps the chosen tab for the window; with no storage it is only this view's. */
export function keepTab(tab: Tab): void {
  try {
    window.localStorage.setItem(TAB_KEY, tab)
  } catch {
    // No storage in this window: the tab is still chosen, only not kept.
  }
}

/** One part of a tab's words: the word, its count (shown above 0), and the amber mark. */
export interface TabPart {
  word: string
  count?: number
  mark?: boolean
}

/** One tab: its parts (the page's "Shop · Orders" has two) and its name for a screen reader. */
export interface TabItem {
  id: Tab
  parts: TabPart[]
  label: string
}

const plain: CSSProperties = { all: 'unset', cursor: 'pointer', boxSizing: 'border-box' }
const countStyle: CSSProperties = {
  fontFamily: 'var(--wb-font-number)',
  fontSize: 11,
  fontWeight: 400,
  marginLeft: 5,
}
const dot: CSSProperties = {
  display: 'inline-block',
  width: 6,
  height: 6,
  borderRadius: '50%',
  background: 'var(--wb-tone-warn)',
  marginLeft: 5,
  verticalAlign: 'middle',
}

export const tabId = (ids: string, tab: Tab) => `${ids}-tab-${tab}`
export const panelId = (ids: string, tab: Tab) => `${ids}-panel-${tab}`

function TabButton(props: { item: TabItem; selected: boolean; ids: string; onSelect: () => void }) {
  // An inline style can't say :focus-visible: the ring is state, on for keyboard focus only.
  const [ring, setRing] = useState(false)
  const { item, selected } = props
  return (
    <button
      type="button"
      role="tab"
      id={tabId(props.ids, item.id)}
      aria-selected={selected}
      aria-controls={panelId(props.ids, item.id)}
      aria-label={item.label}
      tabIndex={selected ? 0 : -1}
      onClick={props.onSelect}
      onFocus={(e) => {
        let keyboard = true
        try {
          keyboard = e.currentTarget.matches(':focus-visible')
        } catch {
          // A DOM that doesn't know :focus-visible: show the ring.
        }
        setRing(keyboard)
      }}
      onBlur={() => {
        setRing(false)
      }}
      style={{
        ...plain,
        padding: '4px 2px 6px',
        marginBottom: -1,
        fontSize: 13,
        fontWeight: 600,
        whiteSpace: 'nowrap',
        color: selected ? 'var(--wb-text)' : 'var(--wb-text-muted)',
        borderBottom: `2px solid ${selected ? 'var(--wb-tone-info)' : 'transparent'}`,
        borderRadius: 2,
        ...(ring ? { boxShadow: 'var(--wb-focus)' } : {}),
      }}
    >
      {item.parts.map((p, i) => (
        <span key={p.word}>
          {i > 0 && <span aria-hidden> · </span>}
          {p.word}
          {p.count !== undefined && p.count > 0 && <span style={countStyle}>{p.count}</span>}
          {p.mark === true && <span style={dot} data-testid="amazon-tab-mark" />}
        </span>
      ))}
    </button>
  )
}

/** The tab list: one tab chosen, the keyboard's focus on it; the arrows move the choice. */
export function TabList(props: {
  items: TabItem[]
  tab: Tab
  ids: string
  onTab: (tab: Tab) => void
}) {
  const { items, tab, ids } = props
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = items.findIndex((t) => t.id === tab)
    const next =
      e.key === 'ArrowRight'
        ? (at + 1) % items.length
        : e.key === 'ArrowLeft'
          ? (at - 1 + items.length) % items.length
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? items.length - 1
              : null
    if (next === null) return
    e.preventDefault()
    const to = items[next]?.id ?? tab
    props.onTab(to)
    document.getElementById(tabId(ids, to))?.focus()
  }
  return (
    <div
      role="tablist"
      aria-label="Amazon"
      onKeyDown={keys}
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        columnGap: 16,
        rowGap: 4,
        borderBottom: '1px solid var(--wb-control-border)',
      }}
    >
      {items.map((t) => (
        <TabButton
          key={t.id}
          item={t}
          selected={t.id === tab}
          ids={ids}
          onSelect={() => {
            props.onTab(t.id)
          }}
        />
      ))}
    </div>
  )
}
