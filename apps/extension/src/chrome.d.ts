// The few chrome.* APIs the extension uses, typed by hand so it needs no @types/chrome. Only
// these: native messaging, optional permissions, alarms, storage and the runtime's own calls, and
// for a drawn read (ADR-0052) the tabs the extension opens itself and `scripting`, which exists
// only once the owner granted it. The extension asks for no other permission.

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
  status?: string
  url?: string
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
    connectNative(application: string): ChromePort
    getManifest(): { version: string }
    reload(): void
    sendMessage(message: unknown): Promise<unknown>
    onMessage: ChromeEvent<[message: unknown, sender: unknown, reply: (answer: unknown) => void]>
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
  }
  /** Undefined until the owner grants the optional `scripting` permission. */
  scripting?: ChromeScripting
}
