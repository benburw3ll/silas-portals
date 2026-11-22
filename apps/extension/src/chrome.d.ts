// The few chrome.* APIs the extension uses, typed by hand so it needs no @types/chrome. Only
// these: native messaging, optional permissions, alarms, storage and the runtime's own calls, and
// for a drawn read (ADR-0052) the tabs the extension opens itself and `scripting`, which exists
// only once the owner granted it; for its own page (ADR-0053) opening or focusing that tab and
// its window, which needs no permission. The extension asks for no other permission.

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
  world: 'ISOLATED'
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
    create(p: { url: string; active: boolean }): Promise<ChromeTab>
    get(tabId: number): Promise<ChromeTab>
    remove(tabId: number): Promise<void>
    update(tabId: number, p: { active?: boolean; url?: string }): Promise<ChromeTab | undefined>
  }
  windows: {
    update(windowId: number, p: { focused: boolean }): Promise<unknown>
    create(p: { url: string; focused: boolean }): Promise<unknown>
  }
  /** Undefined until the owner grants the optional `scripting` permission. */
  scripting?: ChromeScripting
}
