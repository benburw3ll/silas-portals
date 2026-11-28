// Reading Amazon's pages through the owner's own browser (ADR-0051, ctx.browser). One gate for
// every page: it asks, tells a sign-in or a robot check from the page it expected, and keeps the
// attention text and the time of the last good read. A sign-in page or a robot check stops the
// read at once and is never got past: the owner signs in in their own browser, and a later read
// clears the text. The page's HTML goes to the caller's parser and is dropped. Logs hold the page
// kind, the status and the size, never a URL (a search holds the owner's words) or the page.
import {
  isBrowserError,
  type BrowserErrorCode,
  type BrowserPage,
  type BrowserState,
  type DrawnOptions,
  type PluginContext,
} from '@silas/sdk'
import { pageKind, wantsOwner, type PageKind } from './pages.ts'
import {
  ATTENTION,
  attentionOf,
  KEYS,
  ordersAtOf,
  readAtOf,
  setState,
  type Attention,
} from './state.ts'

/** The browser link as the portal shows it: the overview's `source`. */
export interface SourceView {
  linked: boolean
  away: boolean
  /** Whether the owner allowed the store's host in the extension; false with no store. */
  allowed: boolean
  /** Whether the owner turned drawn reading on for the store's host (ADR-0052). */
  drawn: boolean
  /** Whether the owner let Silas click and type on the store's host (ADR-0054). */
  acting: boolean
  /** Whether the extension is too old to read a drawn page: the owner presses Reload. */
  extensionOld: boolean
  /** Whether the owner paused the extension: nothing is read until they resume it there. */
  paused: boolean
  readAt: string | null
  /** When the orders list was last read, or null while it never was. */
  ordersAt: string | null
  attention: Attention | null
}

const NO_LINK: BrowserState = {
  linked: false,
  away: false,
  allowed: [],
  drawn: [],
  extensionOld: false,
  acting: [],
  actOld: false,
  paused: false,
  lastSeenAt: null,
}

/**
 * The browser link's state, or "not linked" where this process has no link at all: `cli doctor`
 * with core stopped builds the portals without one, and asking it throws. The portal's state
 * check and every read of the shop start here, so neither fails for want of a link.
 */
export async function linkState(ctx: PluginContext): Promise<BrowserState> {
  try {
    return await ctx.browser.state()
  } catch {
    return NO_LINK
  }
}

export async function sourceView(ctx: PluginContext, store: string | null): Promise<SourceView> {
  const [link, readAt, ordersAt, attention] = await Promise.all([
    linkState(ctx),
    readAtOf(ctx),
    ordersAtOf(ctx),
    attentionOf(ctx),
  ])
  return {
    linked: link.linked,
    away: link.linked && link.away,
    allowed: store !== null && link.allowed.includes(store),
    drawn: store !== null && link.drawn.includes(store),
    acting: store !== null && link.acting.includes(store),
    extensionOld: link.linked && link.extensionOld,
    paused: link.linked && link.paused,
    readAt,
    ordersAt,
    attention,
  }
}

/** Why a page didn't come back: the link's own codes, or Amazon wanting the owner. */
export type ReadStop = BrowserErrorCode | 'sign-in' | 'changed' | 'failed'

/** A page read as its kind, with where the browser ended up (after redirects), or its stop. */
export type PageRead = { ok: true; html: string; url: string } | { ok: false; stop: ReadStop }

/** How a page is read: drawn (ADR-0052), and what a changed page's HTML is handed to. */
export interface ReadHow {
  drawn?: Omit<DrawnOptions, 'signal'>
  /** Gets the HTML of a page of another kind, for its skeleton (skeleton.ts), and nothing else. */
  onChanged?: (html: string) => Promise<void>
  /**
   * A page of another kind doesn't set "Amazon changed its pages" by itself: the caller decides,
   * as the order reader does for one order's details page among several.
   */
  quiet?: boolean
}

/**
 * Fetches one page through the browser, or with `drawn` reads it after the browser drew it
 * (ADR-0052), and checks it is the kind expected. A sign-in or a robot check sets the attention
 * text; a page of another kind sets "Amazon changed its pages".
 */
export async function readPage(
  ctx: PluginContext,
  url: string,
  expect: PageKind,
  how: ReadHow = {},
): Promise<PageRead> {
  const { drawn } = how
  let page: BrowserPage
  try {
    page =
      drawn === undefined
        ? await ctx.browser.get(url, { signal: ctx.signal })
        : await ctx.browser.getDrawn(url, { ...drawn, signal: ctx.signal })
  } catch (err) {
    if (!isBrowserError(err)) throw err
    ctx.log.info({ code: err.code, expect, drawn: drawn !== undefined }, 'page not read')
    return { ok: false, stop: err.code }
  }
  const kind = pageKind(page.html, page.url)
  ctx.log.info(
    { kind, expect, drawn: drawn !== undefined, status: page.status, bytes: page.html.length },
    'page read',
  )
  if (wantsOwner(kind)) {
    await setState(ctx, KEYS.attention, ATTENTION.signIn)
    return { ok: false, stop: 'sign-in' }
  }
  if (page.status >= 400) return { ok: false, stop: 'failed' }
  if (kind !== expect) {
    if (how.quiet !== true) await setState(ctx, KEYS.attention, ATTENTION.changed)
    await how.onChanged?.(page.html)
    return { ok: false, stop: 'changed' }
  }
  return { ok: true, html: page.html, url: page.url }
}

/** After a page the parser read: the time of the last good read, and no attention. */
export async function pageGood(ctx: PluginContext): Promise<void> {
  await setState(ctx, KEYS.readAt, ctx.now().toISOString())
  await setState(ctx, KEYS.attention, null)
}

/** After a page that read as its kind but gave nothing while it wasn't empty. */
export async function pageChanged(ctx: PluginContext): Promise<void> {
  await setState(ctx, KEYS.attention, ATTENTION.changed)
}

/** A plain reason for a stop, for an action's answer and the body. */
export const STOP_TEXT: Record<ReadStop, string> = {
  'not-linked': 'No browser is connected yet: press Connect in the Amazon portal’s Set-up.',
  away: 'The browser is closed: open it and try again.',
  'host-not-declared': 'That page is not one the Amazon portal may read.',
  'host-not-allowed':
    'Allow your Amazon store first: the Amazon portal’s Set-up opens the Silas extension’s page for it.',
  paused: 'The Silas extension is paused: press Resume reading on its page.',
  'too-many': 'Amazon was read enough for now: it reads again later.',
  'too-big': 'Amazon’s page was too big to read.',
  'left-host': 'Amazon sent the page somewhere else.',
  timeout: 'The browser gave no answer in time.',
  'drawn-not-declared': 'That page is not one the Amazon portal may read drawn.',
  'drawn-not-granted':
    'Turn on “Read pages after the browser draws them” for your Amazon store: the Amazon portal’s Set-up opens the Silas extension’s page for it.',
  'extension-too-old':
    'The Silas extension is out of date: press Reload on the browser’s extensions page.',
  'bad-selector': 'The Amazon portal asked for a page in a way the extension refuses.',
  // An act's codes (ADR-0054): a read never gives them, but a checkout says them in these words.
  'act-not-declared': 'That page is not one the Amazon portal may click and type on.',
  'act-not-granted':
    'Turn on “Let Silas click and type on this site” for your Amazon store: the Amazon portal’s Connection tab opens the Silas extension’s page for it.',
  'not-owners': 'Silas clicks and types on Amazon only when you ask.',
  'not-pressed': 'Only your own Buy now press places an order.',
  'bad-step': 'The Amazon portal asked the extension for something it refuses.',
  'needs-sign-in': ATTENTION.signIn,
  'control-not-found': 'A button Silas needed wasn’t on Amazon’s page.',
  'buy-control': 'The extension refused to press a buy, payment or address button.',
  'refused-field': 'The extension refused to type there.',
  'not-held': 'That checkout is no longer ready: confirm the cart again.',
  'place-limit': 'The extension placed its most orders for today.',
  'not-a-place-control': 'Amazon’s place-order button wasn’t where Silas expected it.',
  'not-confirmed': 'Amazon’s page didn’t show that the item went in.',
  'sign-in': ATTENTION.signIn,
  changed: ATTENTION.changed,
  failed: 'Amazon’s page did not load.',
}
