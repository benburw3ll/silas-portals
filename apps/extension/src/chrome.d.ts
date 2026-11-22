// The few chrome.* APIs the extension uses, typed by hand so it needs no @types/chrome. Only
// these: native messaging, optional host permissions, alarms and the runtime's own calls. The
// extension asks for no other permission (ADR-0051, decision 2).

interface ChromePort {
  postMessage(message: unknown): void
  disconnect(): void
  onMessage: { addListener(cb: (message: unknown) => void): void }
  onDisconnect: { addListener(cb: () => void): void }
}

interface ChromePermissions {
  origins?: string[]
}

interface ChromeEvent<T extends unknown[]> {
  addListener(cb: (...args: T) => void): void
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
}
