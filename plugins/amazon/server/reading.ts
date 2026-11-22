// Reading Amazon's pages through the owner's own browser (ADR-0051, ctx.browser). One gate for
// every page: it asks, tells a sign-in or a robot check from the page it expected, and keeps the
// attention text and the time of the last good read. A sign-in page or a robot check stops the
// read at once and is never got past: the owner signs in in their own browser, and a later read
// clears the text. The page's HTML goes to the caller's parser and is dropped. Logs hold the page
// kind, the status and the size, never a URL (a search holds the owner's words) or the page.
import { isBrowserError, type BrowserErrorCode, type PluginContext } from '@silas/sdk'
import { pageKind, wantsOwner, type PageKind } from './pages.ts'
import { ATTENTION, attentionOf, KEYS, readAtOf, setState, type Attention } from './state.ts'

/** The browser link as the portal shows it: the overview's `source`. */
export interface SourceView {
  linked: boolean
  away: boolean
  /** Whether the owner allowed the store's host in the extension; false with no store. */
  allowed: boolean
  readAt: string | null
  attention: Attention | null
}

export async function sourceView(ctx: PluginContext, store: string | null): Promise<SourceView> {
  const [link, readAt, attention] = await Promise.all([
    ctx.browser.state(),
    readAtOf(ctx),
    attentionOf(ctx),
  ])
  return {
    linked: link.linked,
    away: link.linked && link.away,
    allowed: store !== null && link.allowed.includes(store),
    readAt,
    attention,
  }
}

/** Why a page didn't come back: the link's own codes, or Amazon wanting the owner. */
export type ReadStop = BrowserErrorCode | 'sign-in' | 'changed' | 'failed'

export type PageRead = { ok: true; html: string } | { ok: false; stop: ReadStop }

/**
 * Fetches one page through the browser and checks it is the kind expected. A sign-in or a robot
 * check sets the attention text; a page of another kind sets "Amazon changed its pages".
 */
export async function readPage(
  ctx: PluginContext,
  url: string,
  expect: PageKind,
): Promise<PageRead> {
  let page
  try {
    page = await ctx.browser.get(url, { signal: ctx.signal })
  } catch (err) {
    if (!isBrowserError(err)) throw err
    ctx.log.info({ code: err.code, expect }, 'page not read')
    return { ok: false, stop: err.code }
  }
  const kind = pageKind(page.html, page.url)
  ctx.log.info({ kind, expect, status: page.status, bytes: page.html.length }, 'page read')
  if (wantsOwner(kind)) {
    await setState(ctx, KEYS.attention, ATTENTION.signIn)
    return { ok: false, stop: 'sign-in' }
  }
  if (page.status >= 400) return { ok: false, stop: 'failed' }
  if (kind !== expect) {
    await setState(ctx, KEYS.attention, ATTENTION.changed)
    return { ok: false, stop: 'changed' }
  }
  return { ok: true, html: page.html }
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
  'not-linked': 'No browser is linked: link one on the hub’s Settings page.',
  away: 'The browser is closed: open it and try again.',
  'host-not-declared': 'That page is not one the Amazon portal may read.',
  'host-not-allowed': 'Allow your Amazon store in the Silas extension first.',
  paused: 'The Silas extension is paused.',
  'too-many': 'Amazon was read enough for now: it reads again later.',
  'too-big': 'Amazon’s page was too big to read.',
  'left-host': 'Amazon sent the page somewhere else.',
  timeout: 'The browser gave no answer in time.',
  'drawn-not-declared': 'That page is not one the Amazon portal may read drawn.',
  'drawn-not-granted':
    'Turn on “Read pages after the browser draws them” for your Amazon store in the Silas extension.',
  'extension-too-old':
    'The Silas extension is out of date: press Reload on the browser’s extensions page.',
  'bad-selector': 'The Amazon portal asked for a page in a way the extension refuses.',
  'sign-in': ATTENTION.signIn,
  changed: ATTENTION.changed,
  failed: 'Amazon’s page did not load.',
}
