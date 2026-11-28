// Core's `open` (ADR-0053): a portal's Set-up asks the extension to show its own page for one
// site, where the owner presses Allow in the browser's own prompt. Only for a site a portal
// declares (BROWSER_HOSTS); only the extension's own page (popup.html?host=<site>), never a site's
// page; in a foreground tab whose window comes to the front, the one already open reused; and a
// second `open` within 5 seconds is ignored. It grants nothing: Allow is the owner's click there.
// With `switch: 'act'` (ADR-0079 point 10) the page opens at the switch "Let Silas click and type
// on this site", marked for the owner, and changes nothing: the switch stays the owner's press.
// No permission is needed: the extension finds its own open page with runtime.getContexts.
import { pageUrl, type PageSwitch } from './page.ts'

/** A second `open` this soon after one is ignored. */
export const OPEN_GAP_MS = 5_000

/** The part of chrome.* opening the page uses: the worker passes `chrome`, the tests a fake. */
export interface OpenChrome {
  runtime: {
    getURL(path: string): string
    getContexts(filter: { contextTypes: string[] }): Promise<ChromeContext[]>
  }
  tabs: {
    create(p: { url: string; active: boolean }): Promise<ChromeTab>
    update(tabId: number, p: { active?: boolean; url?: string }): Promise<ChromeTab | undefined>
  }
  windows: {
    update(windowId: number, p: { focused: boolean }): Promise<unknown>
    create(p: { url: string; focused: boolean }): Promise<unknown>
  }
}

const isOpen = (m: unknown): m is { type: 'open'; host: string; switch?: unknown } =>
  typeof m === 'object' &&
  m !== null &&
  (m as { type?: unknown }).type === 'open' &&
  typeof (m as { host?: unknown }).host === 'string'

/** The worker's opener: `open(message)` answers whether it showed the page. */
export function opener(c: OpenChrome, opts: { declared: readonly string[]; now?: () => number }) {
  const now = opts.now ?? (() => Date.now())
  let last = Number.NEGATIVE_INFINITY

  return async function open(message: unknown): Promise<boolean> {
    if (!isOpen(message) || !opts.declared.includes(message.host)) return false
    const at = now()
    if (at - last < OPEN_GAP_MS) return false
    last = at
    // Only the one switch core may point at; any other word opens the page as it always did.
    const asked: PageSwitch | null = message.switch === 'act' ? 'act' : null
    const url = pageUrl((path) => c.runtime.getURL(path), message.host, asked)
    const own = c.runtime.getURL(`popup.html?host=`)
    const contexts = await c.runtime.getContexts({ contextTypes: ['TAB'] }).catch(() => [])
    const shown = contexts.find((x) => x.documentUrl?.startsWith(own) === true && x.tabId >= 0)
    try {
      if (shown !== undefined) {
        await c.tabs.update(shown.tabId, { active: true, url })
        await c.windows.update(shown.windowId, { focused: true })
        return true
      }
      const tab = await c.tabs.create({ url, active: true })
      if (tab.windowId !== undefined) await c.windows.update(tab.windowId, { focused: true })
      return true
    } catch {
      // No window to put a tab in (the browser runs with none open): a window of its own.
      await c.windows.create({ url, focused: true }).catch(() => undefined)
      return true
    }
  }
}
