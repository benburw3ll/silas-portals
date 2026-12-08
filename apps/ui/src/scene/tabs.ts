// One rail row for a portal and its tabs (ADR-0068 decision 7, #1258;
// docs/design/desktop-console.md sections 7 and 8). A portal whose manifest says `tabOf: '<id>'`
// folds into that portal's row while both are on: the row is named after the main portal, and its
// line is a tab's while that tab is red (the Red Light game holding a bulb), else its own. Opened,
// its body has a tab strip, one tab per portal of the row, the main one first, each that portal's
// own body; the strip is drawn by the body's page (widget/focus.ts), which hears its tabs from
// here on the focus channel and asks here to open another. A row opens the tab opened last on
// this screen (localStorage), or while a tab is red that tab. A link to a tab (its tile, the
// chip's list, a body's chip) opens that tab, which is the main row's. A tab whose main portal is
// off is a row of its own. Nothing is written to core.
import { useEffect, useRef } from 'react'
import { FOCUS_CHANNEL } from '../widget/focus.ts'
import type { BodyTab } from '../widget/tabs.tsx'
import type { Portal } from './data.ts'

/** A rail row: a portal, with the portals under it as tabs. */
export interface RailRow extends Portal {
  /** The row's portals as tabs, its own first; none for a portal alone. */
  tabs: Portal[]
  /** The tab whose line the row shows in place of its own, while that tab is red; else none. */
  from?: string | undefined
}

/**
 * The rail's rows from the portals that are on, in rail order: each tab folded into its main
 * portal's row at that row's place, and a tab whose main is not among them a row of its own.
 */
export function railRows(portals: readonly Portal[]): RailRow[] {
  const on = new Set(portals.map((p) => p.id))
  const under = (p: Portal) => p.tabOf !== undefined && p.tabOf !== p.id && on.has(p.tabOf)
  return portals.flatMap((p): RailRow[] => {
    if (under(p)) return []
    const members = portals.filter((t) => under(t) && t.tabOf === p.id)
    if (members.length === 0) return [{ ...p, tabs: [] }]
    const tabs = [p, ...members]
    // A red tab first; else the main's own line, unless only a tab waits on the owner.
    const calm = p.state.tone !== 'bad' && p.state.tone !== 'warn'
    const loud =
      members.find((t) => t.state.tone === 'bad') ??
      (calm ? members.find((t) => t.state.tone === 'warn') : undefined)
    if (loud === undefined) return [{ ...p, tabs }]
    return [{ ...p, state: loud.state, value: loud.value, from: loud.id, tabs }]
  })
}

/** The row a portal's body is shown under: its own, or its main portal's for a tab. */
export function rowOf(rows: readonly RailRow[], id: string | null): RailRow | undefined {
  if (id === null) return undefined
  return rows.find((r) => r.id === id || r.tabs.some((t) => t.id === id))
}

/** The tabs over a portal's body, for its page: none for a portal alone. */
export function bodyTabsOf(rows: readonly RailRow[], id: string): BodyTab[] {
  return (rowOf(rows, id)?.tabs ?? []).map((t) => ({ id: t.id, name: t.name }))
}

/** Where a row's tab opened last on this screen is kept (localStorage, as a body's view). */
export const tabKey = (row: string): string => `silas.${row}.tab`

/** The tab kept for a row, or null with none (or no storage). */
export function keptTab(row: string): string | null {
  try {
    return window.localStorage.getItem(tabKey(row))
  } catch {
    return null
  }
}

/** Keeps the tab opened under a row; with no storage it is only this page's. */
export function keepTab(row: string, tab: string): void {
  try {
    window.localStorage.setItem(tabKey(row), tab)
  } catch {
    // No storage in this window: the row opens its own portal next time.
  }
}

/**
 * The portal a press on a row opens: one alone, its own; one with tabs, the red tab its line is
 * from, else the tab opened last on this screen, else its own.
 */
export function opensTo(row: RailRow): string {
  if (row.tabs.length === 0) return row.id
  if (row.from !== undefined) return row.from
  const kept = keptTab(row.id)
  return kept !== null && row.tabs.some((t) => t.id === kept) ? kept : row.id
}

/**
 * The scene's side of the tabs: it tells the open body its tabs (again whenever they change), it
 * answers a body that asks (one that loaded after it), and it opens what a body asks for (a tab,
 * or a link to another portal) through `onOpen`, the same way a row's press does. The tab opened
 * is kept for its row on this screen.
 */
export function useBodyTabs(
  open: string | null,
  rows: readonly RailRow[],
  onOpen: (id: string) => void,
): void {
  const now = useRef({ rows, onOpen })
  useEffect(() => {
    now.current = { rows, onOpen }
  })
  // What the open body is told, as one string: told again only when it changes.
  const said = open === null ? '' : JSON.stringify(bodyTabsOf(rows, open))
  // The row the open body is a tab of, once the rows are read.
  const row = rowOf(rows, open)
  const under = row !== undefined && row.tabs.length > 0 ? row.id : null
  useEffect(() => {
    if (open !== null && under !== null) keepTab(under, open)
  }, [open, under])
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return
    const channel = new BroadcastChannel(FOCUS_CHANNEL)
    channel.onmessage = (e: MessageEvent) => {
      const m = e.data as { askTabs?: unknown; open?: unknown } | null
      if (typeof m?.askTabs === 'string') {
        channel.postMessage({ tabsOf: m.askTabs, tabs: bodyTabsOf(now.current.rows, m.askTabs) })
      } else if (typeof m?.open === 'string') {
        now.current.onOpen(m.open)
      }
    }
    if (open !== null) {
      channel.postMessage({ tabsOf: open, tabs: bodyTabsOf(now.current.rows, open) })
    }
    return () => {
      channel.close()
    }
  }, [open, said])
}
