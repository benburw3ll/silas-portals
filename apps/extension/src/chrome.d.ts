// The few chrome.* APIs the extension uses, typed by hand so it needs no @types/chrome. Only
// these: native messaging, optional permissions, alarms, storage and the runtime's own calls, and
// for a drawn read (ADR-0052) the tabs the extension opens itself and `scripting`, which exists
// only once the owner granted it; for its own page (ADR-0053) opening or focusing that tab and
// its window, which needs no permission; for an act with no window open (ADR-0079) a window of
// its own, unfocused and minimized, which needs none either. The extension asks for no other
// permission.

interface ChromePort {
  postMessage(message: unknown): void
  disconnect(): void
  onMessage: { addListener(cb: (message: unknown) => void): void }
  onDisconnect: { addListener(cb: () => void): void }
}

interface ChromePermissions {
  origins?: string[]
  permissions?: string[]
}

interface ChromeEvent<T extends unknown[]> {
  addListener(cb: (...args: T) => void): void
}

interface ChromeStorageArea {
  get(key: string): Promise<Record<string, unknown>>
  set(items: Record<string, unknown>): Promise<void>
}

/** A tab as the extension sees it without the `tabs` permission: its url only on allowed hosts. */
interface ChromeTab {
  id?: number
  windowId?: number
  status?: string
  url?: string
  active?: boolean
}

/** What `tabs.create` takes: a tab in the background stays there (`active: false`). */
interface ChromeTabCreate {
  url: string
  active: boolean
  windowId?: number
}

/** A window as the extension sees it without the `tabs` permission. */
interface ChromeWindow {
  id?: number
  focused?: boolean
  state?: string
  type?: string
  tabs?: ChromeTab[]
}

interface ChromeWindows {
  get(windowId: number): Promise<ChromeWindow>
  getAll(filter: { windowTypes: string[] }): Promise<ChromeWindow[]>
  /**
   * `minimized` with no `focused`: Chrome refuses it with `focused: true`, and on Windows shows a
   * normal window for it with `focused: false`.
   */
  create(
    p: { url: string; focused: boolean; state?: 'normal' } | { url: string; state: 'minimized' },
  ): Promise<ChromeWindow | undefined>
  update(windowId: number, p: { focused: boolean; state?: 'normal' }): Promise<unknown>
  remove(windowId: number): Promise<void>
}

/** Who sent a runtime message: the extension's own pages have its id and its own URL. */
interface ChromeSender {
  id?: string
  url?: string
  origin?: string
  tab?: ChromeTab
}

/** One of the extension's own open pages (runtime.getContexts, Chrome 116). */
interface ChromeContext {
  contextType: string
  documentUrl?: string
  tabId: number
  windowId: number
}

interface ChromeInjection<A extends unknown[], R> {
  target: { tabId: number; frameIds: number[] }
  /** The isolated world, but for an act's one press, which runs in the page's own (ADR-0079). */
  world: 'ISOLATED' | 'MAIN'
  func: (...args: A) => R
  args: A
}

interface ChromeScripting {
  executeScript<A extends unknown[], R>(
    injection: ChromeInjection<A, R>,
  ): Promise<{ frameId: number; result?: R }[]>
}

declare const chrome: {
  runtime: {
    /** The extension's own id. */
    id: string
    connectNative(application: string): ChromePort
    getManifest(): { version: string }
    getURL(path: string): string
    getContexts(filter: { contextTypes: string[] }): Promise<ChromeContext[]>
    reload(): void
    sendMessage(message: unknown): Promise<unknown>
    onMessage: ChromeEvent<
      [message: unknown, sender: ChromeSender, reply: (answer: unknown) => void]
    >
    onStartup: ChromeEvent<[]>
    onInstalled: ChromeEvent<[]>
  }
  permissions: {
    contains(p: ChromePermissions): Promise<boolean>
    request(p: ChromePermissions): Promise<boolean>
    remove(p: ChromePermissions): Promise<boolean>
    onAdded: ChromeEvent<[p: ChromePermissions]>
    onRemoved: ChromeEvent<[p: ChromePermissions]>
  }
  alarms: {
    create(name: string, info: { periodInMinutes: number }): void
    onAlarm: ChromeEvent<[alarm: { name: string }]>
  }
  storage: {
    local: ChromeStorageArea
    session: ChromeStorageArea
  }
  tabs: {
    create(p: ChromeTabCreate): Promise<ChromeTab>
    get(tabId: number): Promise<ChromeTab>
    remove(tabId: number): Promise<void>
    update(tabId: number, p: { active?: boolean; url?: string }): Promise<ChromeTab | undefined>
    /** The tabs of one window: their ids and states, never their addresses without a grant. */
    query(q: { windowId: number }): Promise<ChromeTab[]>
  }
  windows: ChromeWindows
  /** Undefined until the owner grants the optional `scripting` permission. */
  scripting?: ChromeScripting
}
