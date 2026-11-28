// Where the extension opens a tab of its own (ADR-0079 point 2), for an act or a drawn read, with
// nobody at the PC: never in front, never taking the focus. Its own window, when it opened one, is
// used first; else the browser's own windows, in the background; and with no window open at all
// it opens one of its own, unfocused and minimized, on a blank page that keeps it open between
// acts. That window's id lives in `chrome.storage.session` until a worker that starts closes it
// (the act's sweep), or a tab in it is handed to the owner, who then has the window. No call here
// focuses a window or makes a tab active, and nothing asks for a permission: windows and tabs the
// extension made need none. It never opens a `chrome://` or `edge://` page.

/** `chrome.storage.session`: the id of the window the extension opened for its own tabs. */
export const OWN_WINDOW_KEY = 'ownWindow'

/** The page that keeps the extension's own window open while no act runs in it. */
export const HOLDER_URL = 'about:blank'

/** The part of chrome.* this uses: the worker passes `chrome`, the tests a fake. */
export interface WindowChrome {
  storage: { session: ChromeStorageArea }
  tabs: { create(p: ChromeTabCreate): Promise<ChromeTab> }
  /** Absent in a fake that has no windows: then a tab opens where the browser puts it. */
  windows?: ChromeWindows | undefined
}

/** The window the extension opened for itself, while it is still there; else null. */
export async function ownWindow(c: WindowChrome): Promise<number | null> {
  const id = (await c.storage.session.get(OWN_WINDOW_KEY))[OWN_WINDOW_KEY]
  if (typeof id !== 'number' || !Number.isInteger(id) || c.windows === undefined) return null
  const there = await c.windows.get(id).catch(() => null)
  if (there !== null) return id
  await c.storage.session.set({ [OWN_WINDOW_KEY]: null })
  return null
}

/** Forgets the extension's own window, so nothing closes it: a tab in it went to the owner. */
export async function forgetOwnWindow(
  c: WindowChrome,
  windowId: number | undefined,
): Promise<void> {
  const id = (await c.storage.session.get(OWN_WINDOW_KEY))[OWN_WINDOW_KEY]
  if (windowId !== undefined && id === windowId) {
    await c.storage.session.set({ [OWN_WINDOW_KEY]: null })
  }
}

/** Closes the window an earlier worker opened for itself, if it is still there. */
export async function sweepOwnWindow(c: WindowChrome): Promise<void> {
  const id = (await c.storage.session.get(OWN_WINDOW_KEY))[OWN_WINDOW_KEY]
  if (typeof id === 'number' && c.windows !== undefined) {
    await c.windows.remove(id).catch(() => undefined)
  }
  await c.storage.session.set({ [OWN_WINDOW_KEY]: null })
}

/**
 * Opens `url` in a new background tab of the extension's own: in its own window when it has one,
 * else in the browser's (it stays behind the owner's tab), else in a new window of its own,
 * unfocused and minimized. Rejects when no tab could be opened.
 */
export async function openOwnTab(c: WindowChrome, url: string): Promise<ChromeTab> {
  const windows = c.windows
  if (windows === undefined) return await c.tabs.create({ url, active: false })
  const own = await ownWindow(c)
  if (own !== null) {
    const tab = await c.tabs.create({ url, active: false, windowId: own }).catch(() => null)
    if (tab !== null) return tab
  }
  const open = await windows.getAll({ windowTypes: ['normal'] }).catch(() => [])
  if (open.length > 0) {
    const tab = await c.tabs.create({ url, active: false }).catch(() => null)
    if (tab !== null) return tab
  }
  // No window open (the browser runs with none): one of its own, which never takes the focus.
  // Chrome refuses `minimized` with `focused: true`, and on Windows opens a normal, inactive
  // window for `minimized` with `focused: false`; `minimized` alone opens it minimized, and a
  // minimized window is never the focused one (e2e/act.spec.ts proves it in a real Chromium).
  const made = await windows.create({ url: HOLDER_URL, state: 'minimized' })
  if (made?.id === undefined) throw new Error('no window')
  await c.storage.session.set({ [OWN_WINDOW_KEY]: made.id })
  return await c.tabs.create({ url, active: false, windowId: made.id })
}
