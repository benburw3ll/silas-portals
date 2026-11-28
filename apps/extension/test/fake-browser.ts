// A fake browser for the act tests: windows and tabs as Chrome keeps them, each tab a real page
// (jsdom), every tabs and windows call recorded, and a fake clock. A page function runs as the
// browser runs it: its text alone, inside the tab's page, so a function that leaned on anything
// outside itself would fail here. jsdom has one world, so the isolated and the main world share
// it here; what each call asked for (`world`) is recorded. A press is what the page saw: a click
// that reached the page and wasn't cancelled; where it leads loads at the tab's next look, as a
// real navigation comes after the press. Synthetic hosts and invented products only.
import { JSDOM } from 'jsdom'
import { actor, pressMarked, type ActChrome, type ActorOptions } from '../src/act.ts'
import { setSwitch, type Gate } from '../src/draw.ts'
import { originOf } from '../src/fetch.ts'
import { setActSwitch } from '../src/act.ts'

/** The owner's own tab, which no act may touch, in the owner's window. */
export const OWNER_TAB = 7
export const OWNER_WINDOW = 1

export interface Pressed {
  /** The page the press was made on. */
  url: string
  id: string
  name: string | null
  /** Where the pressed control posts: its `formaction`, else its form's action, if any. */
  form: string | null
}

export interface FakeOptions {
  host: string
  /** The page each address serves, or undefined for an empty one. */
  page: (url: string) => string | undefined
  /** Where a press on `pressed` leads, or null when it stays (the page's own server). */
  route?: (pressed: Pressed, target: Element) => string | null
  allowed?: boolean
  /** No browser window is open at the start: no window, no owner's tab. */
  noWindow?: boolean
  /** Timers fire only on whole seconds, as a hidden tab's are throttled. */
  throttle?: boolean
  /** What the page's own script does between the isolated pick and the main-world press. */
  between?: (doc: Document) => void
  /** Markup the page adds to `url` once the clock has passed `at` ms from the start. */
  later?: readonly { url: string; at: number; html: string }[]
}

export interface Tab {
  url: string
  dom: JSDOM
  active: boolean
  windowId: number
  /** Where a press sent the tab: it loads at the next look. */
  pending: string | null
}

export interface Win {
  focused: boolean
  state: string
}

export function fakeBrowser(play: FakeOptions) {
  const store = (m: Map<string, unknown>): ChromeStorageArea => ({
    get: (k) => Promise.resolve(m.has(k) ? { [k]: m.get(k) } : {}),
    set: (items) => {
      for (const [k, v] of Object.entries(items)) m.set(k, v)
      return Promise.resolve()
    },
  })
  const local = new Map<string, unknown>()
  const session = new Map<string, unknown>()
  const origins = new Set(play.allowed === false ? [] : [originOf(play.host)])
  let scripting = true
  const started = Date.parse('2026-01-01T09:00:00.000Z')
  let clock = started
  /** Every tabs and windows call but tabs.get and windows.get, in order. */
  const calls: { api: string; args: unknown[] }[] = []
  const pressed: Pressed[] = []
  const sleeps: number[] = []
  const injected: {
    tabId: number
    frameIds: number[]
    world: string
    func: unknown
    args: unknown[]
  }[] = []
  const windows = new Map<number, Win>()
  const tabs = new Map<number, Tab>()
  const created: number[] = []
  const removed: number[] = []
  let nextTab = 100
  let nextWindow = 2
  const laterDone = new Set<number>()

  const load = (tab: Tab, url: string) => {
    // A whole saved page as it is; a fragment inside a body.
    const html = play.page(url) ?? ''
    const whole = /^\s*(<!doctype|<html)/i.test(html)
    const dom = new JSDOM(whole ? html : `<html><body>${html}</body></html>`, {
      url,
      runScripts: 'outside-only',
    })
    // jsdom has no navigation timing: readPage then answers 200.
    Object.defineProperty(dom.window.performance, 'getEntriesByType', { value: () => [] })
    const doc = dom.window.document
    // The page's own server: a press that reached the page and wasn't cancelled.
    doc.addEventListener('click', (e) => {
      if (e.defaultPrevented || !(e.target instanceof dom.window.Element)) return
      const t = e.target
      const form = (t as HTMLInputElement).form ?? t.closest('form')
      const p: Pressed = {
        url,
        id: t.id,
        name: t.getAttribute('name'),
        form: t.getAttribute('formaction') ?? form?.getAttribute('action') ?? null,
      }
      pressed.push(p)
      const to = play.route?.(p, t) ?? null
      if (to !== null) tab.pending = to
      e.preventDefault()
    })
    doc.addEventListener('submit', (e) => {
      e.preventDefault()
    })
    tab.url = url
    tab.dom = dom
    tab.pending = null
  }
  const newTab = (url: string, windowId: number, active: boolean): number => {
    const id = nextTab++
    const tab = { url, active, windowId, pending: null } as unknown as Tab
    load(tab, url)
    tabs.set(id, tab)
    if (active) for (const [k, t] of tabs) if (k !== id && t.windowId === windowId) t.active = false
    return id
  }
  if (play.noWindow !== true) {
    windows.set(OWNER_WINDOW, { focused: true, state: 'normal' })
    const owner = {
      url: `https://${play.host}/`,
      active: true,
      windowId: OWNER_WINDOW,
      pending: null,
    } as unknown as Tab
    load(owner, `https://${play.host}/`)
    tabs.set(OWNER_TAB, owner)
  }
  const arrive = (tab: Tab) => {
    if (tab.pending !== null) load(tab, tab.pending)
  }
  const shown = (t: Tab) => (origins.has(originOf(new URL(t.url).hostname)) ? t.url : undefined)
  const asTab = (id: number, t: Tab): ChromeTab => {
    const url = shown(t)
    return {
      id,
      windowId: t.windowId,
      status: 'complete',
      active: t.active,
      ...(url === undefined ? {} : { url }),
    }
  }
  const reject = (why: string) => Promise.reject(new Error(why))

  const api: ChromeScripting = {
    executeScript: (inj) => {
      const func = inj.func as (...a: unknown[]) => unknown
      injected.push({ ...inj.target, world: inj.world, func, args: inj.args })
      const tab = tabs.get(inj.target.tabId)
      if (tab === undefined) return reject('No tab with id')
      const doc = tab.dom.window.document
      for (const [i, l] of (play.later ?? []).entries()) {
        if (!laterDone.has(i) && tab.url === l.url && clock - started >= l.at) {
          doc.body.insertAdjacentHTML('beforeend', l.html)
          laterDone.add(i)
        }
      }
      if (func === pressMarked) play.between?.(doc)
      // The browser runs the function's text in the page, not its closure.
      const code = `(${func.toString()})(...${JSON.stringify(inj.args)})`
      const result = JSON.parse(JSON.stringify(tab.dom.window.eval(code))) as unknown
      return Promise.resolve([{ frameId: 0, result }] as never)
    },
  }
  const c: ActChrome = {
    permissions: {
      contains: (p) =>
        Promise.resolve(
          p.permissions !== undefined ? scripting : (p.origins ?? []).every((o) => origins.has(o)),
        ),
      remove: (p) => {
        if (p.permissions?.includes('scripting') === true) scripting = false
        return Promise.resolve(true)
      },
    },
    storage: { local: store(local), session: store(session) },
    tabs: {
      create: (p) => {
        calls.push({ api: 'tabs.create', args: [p] })
        const focused = [...windows].find(([, w]) => w.focused)?.[0] ?? [...windows.keys()][0]
        const windowId = p.windowId ?? focused
        if (windowId === undefined) return reject('No current window')
        if (!windows.has(windowId)) return reject(`No window with id: ${String(windowId)}.`)
        const id = newTab(p.url, windowId, p.active)
        created.push(id)
        const tab = tabs.get(id)
        return tab === undefined ? reject('lost') : Promise.resolve(asTab(id, tab))
      },
      get: (id) => {
        const t = tabs.get(id)
        if (t === undefined) return reject('No tab with id')
        arrive(t)
        return Promise.resolve(asTab(id, t))
      },
      query: (q) => {
        calls.push({ api: 'tabs.query', args: [q] })
        return Promise.resolve(
          [...tabs].filter(([, t]) => t.windowId === q.windowId).map(([id, t]) => asTab(id, t)),
        )
      },
      update: (id, p) => {
        calls.push({ api: 'tabs.update', args: [id, p] })
        const t = tabs.get(id)
        if (t === undefined) return reject('No tab with id')
        if (p.url !== undefined) load(t, p.url)
        if (p.active === true) {
          for (const o of tabs.values()) if (o.windowId === t.windowId) o.active = false
          t.active = true
        }
        return Promise.resolve(asTab(id, t))
      },
      remove: (id) => {
        calls.push({ api: 'tabs.remove', args: [id] })
        const t = tabs.get(id)
        removed.push(id)
        tabs.delete(id)
        // Chrome closes a window with its last tab.
        if (t !== undefined && ![...tabs.values()].some((o) => o.windowId === t.windowId)) {
          windows.delete(t.windowId)
        }
        return Promise.resolve()
      },
    },
    windows: {
      get: (id) => {
        const w = windows.get(id)
        return w === undefined
          ? reject(`No window with id: ${String(id)}.`)
          : Promise.resolve({ id, ...w })
      },
      getAll: (filter) => {
        calls.push({ api: 'windows.getAll', args: [filter] })
        return Promise.resolve([...windows].map(([id, w]) => ({ id, ...w, type: 'normal' })))
      },
      create: (p) => {
        calls.push({ api: 'windows.create', args: [p] })
        const asked = 'focused' in p ? (p.focused as boolean | undefined) : undefined
        // Chrome's own rules (e2e/act.spec.ts saw them on Windows): a minimized window can't be a
        // focused one, and `focused: false` shows it normal, inactive; minimized it is unfocused.
        if (p.state === 'minimized' && asked === true) return reject('Invalid value for state')
        const state = p.state === 'minimized' && asked === undefined ? 'minimized' : 'normal'
        const focused = state === 'minimized' ? false : (asked ?? true)
        const id = nextWindow++
        if (focused) for (const w of windows.values()) w.focused = false
        windows.set(id, { focused, state })
        const holder = newTab(p.url, id, true)
        return Promise.resolve({ id, focused, state, tabs: [{ id: holder, active: true }] })
      },
      update: (id, p) => {
        calls.push({ api: 'windows.update', args: [id, p] })
        const w = windows.get(id)
        if (w === undefined) return reject(`No window with id: ${String(id)}.`)
        if (p.focused) for (const o of windows.values()) o.focused = false
        w.focused = p.focused
        if (p.state !== undefined) w.state = p.state
        return Promise.resolve({})
      },
      remove: (id) => {
        calls.push({ api: 'windows.remove', args: [id] })
        windows.delete(id)
        for (const [k, t] of tabs) if (t.windowId === id) tabs.delete(k)
        return Promise.resolve()
      },
    },
    get scripting() {
      return scripting ? api : undefined
    },
  }
  let paused = false
  const gate: Gate = { busy: false }
  let tickets = 0
  let marks = 0
  const options = (extra: Partial<ActorOptions> = {}): ActorOptions => ({
    declared: [play.host],
    drawn: () => Promise.resolve([play.host]),
    paused: () => paused,
    gate,
    now: () => clock,
    sleep: (ms) => {
      sleeps.push(ms)
      clock = play.throttle === true ? Math.ceil((clock + ms) / 1000) * 1000 : clock + ms
      return Promise.resolve()
    },
    ticket: () => `ticket-${String(++tickets)}`,
    mark: () => `mark-${String(++marks)}`,
    dayOf: () => '2026-01-01',
    ...extra,
  })
  const runner = actor(c, options())
  return {
    c,
    runner,
    options,
    tabs,
    windows,
    created,
    removed,
    calls,
    pressed,
    sleeps,
    injected,
    session,
    local,
    gate,
    started,
    clock: () => clock,
    pause: (on: boolean) => {
      paused = on
    },
    tick: (ms: number) => {
      clock += ms
    },
    /** The switches as the owner turns them on: drawn reading, then acting, for the site. */
    switchOn: async () => {
      await setSwitch(c, [play.host], play.host, true)
      await setActSwitch(c, [play.host], [play.host], play.host, true)
    },
  }
}

/**
 * Whether any recorded call focuses a window or makes a tab active: a tab created or updated with
 * `active: true`, a window created or updated with `focused: true`.
 */
export function focusing(calls: readonly { api: string; args: unknown[] }[]): string[] {
  const bad: string[] = []
  for (const { api, args } of calls) {
    const p = (api === 'tabs.update' || api === 'windows.update' ? args[1] : args[0]) as
      { active?: boolean; focused?: boolean } | undefined
    if (p?.active === true || p?.focused === true) bad.push(`${api} ${JSON.stringify(args)}`)
  }
  return bad
}
