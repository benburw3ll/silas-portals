// A drawn read (ADR-0052): what the extension does with core's `draw` asks. Some sites fill their
// pages in with their own scripts after the page loads, so a fetch gets empty placeholders. For a
// site a portal declared drawn, the owner allowed, and turned "Read pages after the browser draws
// them" on for (it ships off; turning it on asks the browser for `scripting`), the extension:
//   1. checks the ask again (https, a declared drawn host, the host permission, the switch,
//      `scripting`) and refuses without opening anything;
//   2. opens the URL in a NEW background tab of its own (`active: false`). It never navigates,
//      queries or reads a tab the owner opened: it only ever touches the id `tabs.create` gave;
//   3. waits for the load, then for the ready condition (the `ready` and `gone` selectors, else a
//      quiet period), under a hard timeout;
//   4. reads the page with `scripting.executeScript`, on that tab id, main frame only, in the
//      ISOLATED world, passing one of this file's constant functions (probePage, readPage). No
//      string from core is ever run as code: the selectors go to `querySelector` as arguments;
//   5. closes the tab in `finally`, on a timeout or a refusal too. The ids of the tabs it opened
//      are kept in `chrome.storage.session`, so a worker that died mid-read closes them when it
//      starts again (sweep). One drawn read at a time.
// A drawn read never clicks, types or posts (an act does, act.ts, ADR-0054). A final URL off the asked host gives the page with no
// text (core refuses it, `left-host`); the size cap is the fetch's.
import { hostOf, MAX_PAGE_BYTES, originOf, type Answer } from './fetch.ts'
import { DRAWN_TABS_KEY, openOwnTab } from './window.ts'

/**
 * The hello's protocol: 2 draws pages as well as fetching them (core's DRAWN_PROTOCOL); 3 also
 * opens its own page for a site when core asks (core's OPEN_PROTOCOL, ADR-0053, open.ts); 4 also acts
 * on a site the owner switched acting on for: act, place and release (core's ACT_PROTOCOL, act.ts);
 * 5 acts with nobody at the PC (ADR-0079): a click's `or` and `expect`, `unseen`, the act's
 * `pace`, the `not-confirmed` stop, its own minimized window, and `open` at the acting switch.
 */
export const PROTOCOL = 5
/** The whole drawn read, from opening the tab to reading it, inside core's 30 seconds. */
export const DRAW_TIMEOUT_MS = 25_000
/** How often the tab is looked at while it loads and draws. */
export const POLL_MS = 250
/** With no selectors: how long the page's element count must stay the same. */
export const QUIET_MS = 1_500
/** The longest selector taken (core's MAX_DRAWN_SELECTOR_CHARS). */
export const MAX_SELECTOR_CHARS = 200
/** `chrome.storage.local`: the sites the owner turned drawn reading on for. */
export const SWITCHES_KEY = 'drawnSites'
/** `chrome.storage.session`: the ids of the tabs a drawn read opened and hasn't closed yet. */
export const OPENED_KEY = DRAWN_TABS_KEY
const SCRIPTING: ChromePermissions = { permissions: ['scripting'] }

/** The part of chrome.* a drawn read uses: the worker passes `chrome`, the tests a fake. */
export interface DrawChrome {
  permissions: {
    contains(p: ChromePermissions): Promise<boolean>
    remove(p: ChromePermissions): Promise<boolean>
  }
  storage: { local: ChromeStorageArea; session: ChromeStorageArea }
  tabs: {
    create(p: ChromeTabCreate): Promise<ChromeTab>
    get(tabId: number): Promise<ChromeTab>
    remove(tabId: number): Promise<void>
  }
  /** Where a tab of its own opens with no window open (window.ts); absent in a fake with none. */
  windows?: ChromeWindows | undefined
  scripting?: ChromeScripting | undefined
}

/** What probePage answers. */
export interface Probe {
  href: string
  matched: boolean
  count: number
}

/** What readPage answers: `html` is null past the size cap. */
export interface Readout {
  href: string
  status: number
  html: string | null
}

/**
 * Runs in the extension's own tab, in the isolated world (a constant: never built from core's
 * words). Whether `ready` matches and `gone` doesn't, and how many elements the page has, for the
 * quiet period. The selectors are only handed to querySelector; one the page can't parse never
 * matches. Self-contained: the browser runs this function's text, not its closure.
 */
export function probePage(ready: string | null, gone: string | null): Probe {
  const has = (selector: string): boolean | null => {
    try {
      return document.querySelector(selector) !== null
    } catch {
      return null
    }
  }
  const isReady = ready === null ? true : has(ready)
  const isGone = gone === null ? true : has(gone) === false
  return {
    href: location.href,
    matched: isReady === true && isGone,
    count: document.getElementsByTagName('*').length,
  }
}

/**
 * Runs in the extension's own tab, in the isolated world (a constant): the page's address, its
 * navigation's status when the browser says it (else 200), and its HTML, or null past `maxChars`.
 */
export function readPage(maxChars: number): Readout {
  const nav = performance.getEntriesByType('navigation')[0] as
    { responseStatus?: unknown } | undefined
  const code = nav?.responseStatus
  const status = typeof code === 'number' && code >= 100 && code <= 599 ? code : 200
  const html = document.documentElement.outerHTML
  return { href: location.href, status, html: html.length > maxChars ? null : html }
}

const isProbe = (v: unknown): v is Probe =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as Probe).href === 'string' &&
  typeof (v as Probe).matched === 'boolean' &&
  typeof (v as Probe).count === 'number'

const isReadout = (v: unknown): v is Readout =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as Readout).href === 'string' &&
  typeof (v as Readout).status === 'number' &&
  (typeof (v as Readout).html === 'string' || (v as Readout).html === null)

/** Whether a selector from core may be used (null is none): core's own rule, checked again here. */
export function selectorOk(selector: unknown): boolean {
  if (selector === null) return true
  if (typeof selector !== 'string' || selector.trim() === '') return false
  if (selector.length > MAX_SELECTOR_CHARS) return false
  for (const ch of selector) {
    const code = ch.charCodeAt(0)
    if (code < 0x20 || code === 0x7f) return false
  }
  return true
}

interface DrawAsk {
  type: 'draw'
  id: string
  url: string
  ready: string | null
  gone: string | null
}

const isDraw = (m: unknown): m is DrawAsk =>
  typeof m === 'object' &&
  m !== null &&
  (m as { type?: unknown }).type === 'draw' &&
  typeof (m as { id?: unknown }).id === 'string' &&
  typeof (m as { url?: unknown }).url === 'string'

const hostsIn = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((h): h is string => typeof h === 'string') : []

/** Whether the owner granted `scripting`: the API exists, and the browser says so. */
export async function hasScripting(c: DrawChrome): Promise<boolean> {
  return c.scripting !== undefined && (await c.permissions.contains(SCRIPTING))
}

/** The sites whose switch is on, as kept (off for every site until the owner turns one on). */
export async function switchesOn(c: DrawChrome): Promise<string[]> {
  return hostsIn((await c.storage.local.get(SWITCHES_KEY))[SWITCHES_KEY])
}

/**
 * Turns a site's switch on or off. On only for a declared drawn host (the popup asked the browser
 * for `scripting` first, in the owner's click). Off for the last site gives `scripting` back.
 */
export async function setSwitch(
  c: DrawChrome,
  declared: readonly string[],
  host: string,
  on: boolean,
): Promise<void> {
  const sites = new Set(await switchesOn(c))
  if (on && declared.includes(host)) sites.add(host)
  else sites.delete(host)
  const kept = [...sites].filter((h) => declared.includes(h)).sort()
  await c.storage.local.set({ [SWITCHES_KEY]: kept })
  if (kept.length === 0) await c.permissions.remove(SCRIPTING).catch(() => false)
}

/**
 * After a permission was taken back: a site no longer allowed loses its switch, every switch goes
 * off without `scripting`, and `scripting` goes when no switch is left.
 */
export async function prune(c: DrawChrome, declared: readonly string[]): Promise<void> {
  const scripting = await hasScripting(c)
  const kept: string[] = []
  if (scripting) {
    for (const h of await switchesOn(c)) {
      if (declared.includes(h) && (await c.permissions.contains({ origins: [originOf(h)] }))) {
        kept.push(h)
      }
    }
  }
  await c.storage.local.set({ [SWITCHES_KEY]: kept })
  if (scripting && kept.length === 0) await c.permissions.remove(SCRIPTING).catch(() => false)
}

/** The sites a drawn read may run on now: declared, allowed, switched on, `scripting` granted. */
export async function drawnSites(c: DrawChrome, declared: readonly string[]): Promise<string[]> {
  if (!(await hasScripting(c))) return []
  const out: string[] = []
  for (const h of await switchesOn(c)) {
    if (declared.includes(h) && (await c.permissions.contains({ origins: [originOf(h)] }))) {
      out.push(h)
    }
  }
  return out
}

/** One drawn read, act or place at a time: the drawer and the actor share one. */
export interface Gate {
  busy: boolean
}

export interface DrawerOptions {
  /** The hosts the portals declare drawn (DRAWN_HOSTS). */
  declared: readonly string[]
  paused: () => boolean
  /** Shared with act.ts; a drawer of its own when not given. */
  gate?: Gate
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

const TIMED_OUT = Symbol('timed out')

/** The worker's drawn reader: `answer` takes core's `draw` asks, `sweep` closes leftover tabs. */
export function drawer(c: DrawChrome, opts: DrawerOptions) {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = opts.now ?? (() => Date.now())
  const gate: Gate = opts.gate ?? { busy: false }

  const opened = async (): Promise<number[]> => {
    const value = (await c.storage.session.get(OPENED_KEY))[OPENED_KEY]
    return Array.isArray(value) ? value.filter((v): v is number => Number.isInteger(v)) : []
  }
  const keep = async (tabId: number) => {
    await c.storage.session.set({ [OPENED_KEY]: [...(await opened()), tabId] })
  }
  const drop = async (tabId: number) => {
    await c.storage.session.set({ [OPENED_KEY]: (await opened()).filter((t) => t !== tabId) })
  }

  /** Closes the tabs an earlier worker opened and didn't close (it died mid-read). */
  const sweep = async (): Promise<void> => {
    for (const tabId of await opened()) await c.tabs.remove(tabId).catch(() => undefined)
    await c.storage.session.set({ [OPENED_KEY]: [] })
  }
  let swept: Promise<void> | null = null

  /** `p`, or TIMED_OUT once the deadline passed. */
  const before = <T>(deadline: number, p: Promise<T>): Promise<T | typeof TIMED_OUT> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(
        () => {
          resolve(TIMED_OUT)
        },
        Math.max(0, deadline - now()),
      )
    })
    return Promise.race([p, late]).finally(() => {
      clearTimeout(timer)
    })
  }

  /**
   * Runs one of this file's constants in the tab's main frame, isolated: what it answered (unknown
   * until checked), null when it can't run, or TIMED_OUT.
   */
  async function run<A extends unknown[]>(
    tabId: number,
    func: (...args: A) => unknown,
    args: A,
    deadline: number,
  ): Promise<unknown> {
    const scripting = c.scripting
    if (scripting === undefined) return null
    try {
      const results = await before(
        deadline,
        scripting.executeScript({
          target: { tabId, frameIds: [0] },
          world: 'ISOLATED',
          func,
          args,
        }),
      )
      if (results === TIMED_OUT) return TIMED_OUT
      // What crossed back from the page's tab is checked by its caller, never trusted.
      return results[0]?.result ?? null
    } catch {
      return null
    }
  }

  const refused = (id: string, code: Extract<Answer, { type: 'refused' }>['code']): Answer => ({
    type: 'refused',
    id,
    code,
  })
  const offHostPage = (id: string, url: string): Answer => ({
    type: 'page',
    id,
    status: 200,
    url,
    html: '',
  })

  /** A script couldn't run in the tab: it left the host (a page off it), or it is gone or broken. */
  async function cannotRun(id: string, tabId: number, host: string): Promise<Answer> {
    const tab = await c.tabs.get(tabId).catch(() => null)
    if (tab === null) return refused(id, 'timeout')
    if (tab.url !== undefined && hostOf(tab.url) === host) return refused(id, 'timeout')
    return offHostPage(id, tab.url ?? 'about:blank')
  }

  async function readIn(ask: DrawAsk, host: string): Promise<Answer> {
    const { id, ready, gone } = ask
    const deadline = now() + DRAW_TIMEOUT_MS
    // In the background, in a window of its own when none is open (window.ts).
    const creating = openOwnTab(c, ask.url)
    const tab = await before(deadline, creating).catch(() => null)
    if (tab === TIMED_OUT) {
      // It may still open: closed as soon as it does.
      creating
        .then((late) => (late.id === undefined ? undefined : c.tabs.remove(late.id)))
        .catch(() => undefined)
      return refused(id, 'timeout')
    }
    if (tab?.id === undefined) return refused(id, 'timeout')
    const tabId = tab.id
    try {
      await keep(tabId)
      // The load.
      for (;;) {
        if (now() >= deadline) return refused(id, 'timeout')
        const t = await before(deadline, c.tabs.get(tabId)).catch(() => null)
        if (t === null) return refused(id, 'timeout')
        if (t === TIMED_OUT) return refused(id, 'timeout')
        if (t.status === 'complete') break
        await sleep(POLL_MS)
      }
      // The ready condition: the selectors, else a quiet period.
      const selectors = ready !== null || gone !== null
      let count = -1
      let quietFrom = now()
      for (;;) {
        if (now() >= deadline) return refused(id, 'timeout')
        const probe = await run(tabId, probePage, [ready, gone], deadline)
        if (probe === TIMED_OUT) return refused(id, 'timeout')
        if (!isProbe(probe)) return await cannotRun(id, tabId, host)
        if (hostOf(probe.href) !== host) return offHostPage(id, probe.href)
        if (selectors) {
          if (probe.matched) break
        } else if (probe.count !== count) {
          count = probe.count
          quietFrom = now()
        } else if (now() - quietFrom >= QUIET_MS) break
        await sleep(POLL_MS)
      }
      // The read: once.
      const out = await run(tabId, readPage, [MAX_PAGE_BYTES], deadline)
      if (out === TIMED_OUT) return refused(id, 'timeout')
      if (!isReadout(out)) return await cannotRun(id, tabId, host)
      if (hostOf(out.href) !== host) return offHostPage(id, out.href)
      const status =
        Number.isInteger(out.status) && out.status >= 100 && out.status <= 599 ? out.status : 200
      if (out.html === null) return refused(id, 'too-big')
      if (new TextEncoder().encode(out.html).byteLength > MAX_PAGE_BYTES) {
        return refused(id, 'too-big')
      }
      return { type: 'page', id, status, url: out.href, html: out.html }
    } finally {
      await c.tabs.remove(tabId).catch(() => undefined)
      await drop(tabId).catch(() => undefined)
    }
  }

  /** The answer to one `draw` ask, or null for a message that isn't one. */
  async function answer(message: unknown): Promise<Answer | null> {
    if (!isDraw(message)) return null
    const { id, url } = message
    const ready = message.ready ?? null
    const gone = message.gone ?? null
    if (!selectorOk(ready) || !selectorOk(gone)) return refused(id, 'bad-selector')
    const host = hostOf(url)
    if (
      host === null ||
      !opts.declared.includes(host) ||
      !(await c.permissions.contains({ origins: [originOf(host)] }))
    ) {
      return refused(id, 'host-not-allowed')
    }
    if (opts.paused()) return refused(id, 'paused')
    if (!(await switchesOn(c)).includes(host) || !(await hasScripting(c))) {
      return refused(id, 'drawn-not-granted')
    }
    if (gate.busy) return refused(id, 'too-many')
    gate.busy = true
    try {
      swept ??= sweep().catch(() => undefined)
      await swept
      return await readIn({ ...message, ready, gone }, host)
    } finally {
      gate.busy = false
    }
  }

  return {
    answer,
    sweep: () => (swept ??= sweep().catch(() => undefined)),
    /**
     * Resolves once no drawn read is under way. A reload clears session storage, so the worker
     * waits for this before it reloads: a tab open at that moment would never be swept.
     */
    whenIdle: async (): Promise<void> => {
      while (gate.busy) await sleep(POLL_MS)
    },
  }
}
