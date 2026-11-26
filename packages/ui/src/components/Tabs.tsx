// A body's tabs (#1041, #1246): one tab chosen, violet-underlined, with the keyboard's focus on it;
// the arrow keys, Home and End move the choice, as in the hue portal's studio. A tab's count is
// quiet; an amber mark says something under it waits on the owner. useRememberedTab keeps the
// last tab per key in localStorage (read and written in try and catch: a window may have none),
// and follows another window's change to that key, as the console's rail key makes one.
import {
  useCallback,
  useEffect,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react'

/** One part of a tab's words: the word, its count (shown above 0), and the amber mark. */
export interface TabPart {
  word: ReactNode
  count?: number
  mark?: boolean
}

/** One tab: its parts (a page's "Shop · Orders" has two) and its name for a screen reader. */
export interface TabItem<Id extends string = string> {
  id: Id
  parts: readonly TabPart[]
  label: string
  /** A key that picks it, shown before its words in the number face, such as "1". */
  hint?: string
}

export interface TabsProps<Id extends string> {
  items: readonly TabItem<Id>[]
  tab: Id
  onTab: (tab: Id) => void
  /** The list's name for a screen reader, such as "Amazon". */
  label: string
  /** The prefix of the tabs' and panels' element ids: one `useId()` per list. */
  ids: string
  /** The hairline under the list; off where the list sits in a header. */
  edge?: boolean
  /** A test id for the amber mark. */
  markTestId?: string
}

export const tabId = (ids: string, tab: string) => `${ids}-tab-${tab}`
export const panelId = (ids: string, tab: string) => `${ids}-panel-${tab}`

/** The value kept under `key`, or null with none (or no storage). */
function readKept(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

/** Keeps `value` under `key`; with no storage it is only this view's. */
function keep(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // No storage in this window: the tab is still chosen, only not kept.
  }
}

/**
 * The tab last chosen under `key`, when it is one of `ids`, else `fallback`; and the way to choose
 * one, which keeps it. A value kept for an id not offered yet (a list still loading) stays kept and
 * is chosen once it is offered. Another window's change to the key is followed at once.
 */
export function useRememberedTab<Id extends string>(
  key: string,
  ids: readonly Id[],
  fallback: Id,
): [Id, (tab: Id) => void] {
  const [kept, setKept] = useState(() => ({ key, value: readKept(key) }))
  const value = kept.key === key ? kept.value : readKept(key)
  useEffect(() => {
    const follow = (e: StorageEvent) => {
      // A null key is storage cleared.
      if (e.key === key || e.key === null) setKept({ key, value: readKept(key) })
    }
    window.addEventListener('storage', follow)
    return () => {
      window.removeEventListener('storage', follow)
    }
  }, [key])
  const choose = useCallback(
    (tab: Id) => {
      setKept({ key, value: tab })
      keep(key, tab)
    },
    [key],
  )
  const tab =
    value !== null && (ids as readonly string[]).includes(value) ? (value as Id) : fallback
  return [tab, choose]
}

const plain: CSSProperties = { all: 'unset', cursor: 'pointer', boxSizing: 'border-box' }
const countStyle: CSSProperties = {
  fontFamily: 'var(--wb-font-number)',
  fontSize: 11,
  fontWeight: 400,
  marginLeft: 5,
}
const hintStyle: CSSProperties = {
  fontFamily: 'var(--wb-font-number)',
  fontSize: 11,
  fontWeight: 400,
  color: 'var(--wb-text-muted)',
  marginRight: 6,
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

function TabButton<Id extends string>(props: {
  item: TabItem<Id>
  selected: boolean
  ids: string
  markTestId: string | undefined
  onSelect: () => void
}) {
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
      aria-keyshortcuts={item.hint}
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
      {item.hint !== undefined && <span style={hintStyle}>{item.hint}</span>}
      {item.parts.map((p, i) => (
        <span key={i}>
          {i > 0 && <span aria-hidden> · </span>}
          {p.word}
          {p.count !== undefined && p.count > 0 && <span style={countStyle}>{p.count}</span>}
          {p.mark === true && <span style={dot} data-tab-mark="" data-testid={props.markTestId} />}
        </span>
      ))}
    </button>
  )
}

/** The tab list: one tab chosen, the keyboard's focus on it; the arrows move the choice. */
export function Tabs<Id extends string>(props: TabsProps<Id>) {
  const { items, tab, ids } = props
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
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
      aria-label={props.label}
      onKeyDown={keys}
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        columnGap: 16,
        rowGap: 4,
        minWidth: 0,
        ...(props.edge === false ? {} : { borderBottom: '1px solid var(--wb-control-border)' }),
      }}
    >
      {items.map((t) => (
        <TabButton
          key={t.id}
          item={t}
          selected={t.id === tab}
          ids={ids}
          markTestId={props.markTestId}
          onSelect={() => {
            props.onTab(t.id)
          }}
        />
      ))}
    </div>
  )
}
