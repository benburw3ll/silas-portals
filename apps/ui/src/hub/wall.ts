// The Portals page's pure rules (docs/design/v1-screens.md, section 7, "The Portals page"): the
// clusters' order, a portal's state word and tone, and when the search shows. Pure, so the page
// and a portal's page (#616) share them.
import { COMPACT_STATE_TEXT, COMPACT_STATE_TONE, type GlanceTone } from '@silas/sdk'
import type { Cluster, PortalStatus } from './api.ts'

/** A shelf: one of the desktop's clusters, or the portals with no widget. */
export type Shelf = Cluster | 'none'

/** The shelves in the design's order, with their names. */
export const SHELVES: readonly { id: Shelf; title: string }[] = [
  { id: 'home', title: 'Home' },
  { id: 'body', title: 'Body' },
  { id: 'mind', title: 'Mind & tools' },
  { id: 'none', title: 'Not on the desktop' },
]

/** What a row and a portal's head say of a portal: its word and the word's tone. */
export interface PortalState {
  word: string
  tone: GlanceTone
  /** Switched on, so its row and its glyph are lit. */
  lit: boolean
  /** On and needing the owner: set up, or failing. */
  needsYou: boolean
}

/**
 * A portal's state word, as the compact line's (section 2): Off while it is switched off; "on
 * after the restart" or "off after the restart" while its switch and the running core differ;
 * then from its status: Set up in the hub, Not responding, or Ready. With no status read (a slow
 * or failed read), "On" in a neutral tone, so the page never claims Ready unseen.
 */
export function portalState(
  p: { on: boolean; running: boolean },
  status: PortalStatus | undefined,
): PortalState {
  if (p.on !== p.running) {
    return {
      word: p.on ? 'on after the restart' : 'off after the restart',
      tone: 'neutral',
      lit: p.on,
      needsYou: false,
    }
  }
  if (!p.on) return { word: 'Off', tone: 'neutral', lit: false, needsYou: false }
  if (status?.state === 'needs-setup') {
    return {
      word: COMPACT_STATE_TEXT.needsSetup,
      tone: COMPACT_STATE_TONE.needsSetup,
      lit: true,
      needsYou: true,
    }
  }
  if (status?.state === 'failing') {
    return {
      word: COMPACT_STATE_TEXT.failing,
      tone: COMPACT_STATE_TONE.failing,
      lit: true,
      needsYou: true,
    }
  }
  if (status?.state === 'ready') return { word: 'Ready', tone: 'good', lit: true, needsYou: false }
  return { word: 'On', tone: 'neutral', lit: true, needsYou: false }
}

/** The search field appears from this many portals up. */
export const SEARCH_FROM = 12
