// Where the extension opens a tab of its own (ADR-0079 point 2), for an act or a drawn read, with
// nobody at the PC: never in front, never taking the focus. Its own window, when it opened one, is
// used first; else the browser's own windows, in the background; and with no window open at all
// it opens one of its own, unfocused and minimized, on a blank page (the holder) that keeps it open
// between acts. That window's id and its holder tab's id live in `chrome.storage.session` until a
// worker that starts closes it (the act's sweep), or a tab in it is handed to the owner, who then
// has the window. No call here focuses a window or makes a tab active, and nothing asks for a
// permission: windows and tabs the extension made need none, and `tabs.query` gives tab ids
// without the `tabs` permission. It never opens a `chrome://` or `edge://` page.
//
// The window is the extension's only while every tab in it is the extension's: its holder, or a tab
// an act or a drawn read opened. The owner may restore it and browse in it, and session storage
// outlives a worker's restart, so before the window is closed or reused its tabs are looked at:
// one the extension didn't open makes the window the owner's. Then only the extension's own tabs in
// it are closed, the window is forgotten for good, and the next act that needs a window of its own
// makes a new one: the extension never closes or acts in a window the owner is using.

/** `chrome.storage.session`: the window the extension opened for its own tabs, and its holder. */
export const OWN_WINDOW_KEY = 'ownWindow'
/** `chrome.storage.session`: windows that were the extension's and became the owner's. */
export const FORMER_WINDOWS_KEY = 'formerOwnWindows'
/** `chrome.storage.session`: the ids of the tabs an act opened and hasn't closed or handed over. */
export const ACT_TABS_KEY = 'actTabs'
/** `chrome.storage.session`: the ids of the tabs a drawn read opened and hasn't closed yet. */
export const DRAWN_TABS_KEY = 'drawnTabs'

/** The page that keeps the extension's own window open while no act runs in it. */
export const HOLDER_URL = 'about:blank'

/** The part of chrome.* this uses: the worker passes `chrome`, the tests a fake. */
export interface WindowChrome {
  storage: { session: ChromeStorageArea }
  tabs: {
    create(p: ChromeTabCreate): Promise<ChromeTab>
    remove(tabId: number): Promise<void>
    /** Optional in a fake that has no windows. */
    query?: ((q: { windowId: number }) => Promise<ChromeTab[]>) | undefined
  }
  /** Absent in a fake that has no windows: then a tab opens where the browser puts it. */
  windows?: ChromeWindows | undefined
}

/** The extension's own window, as kept. */
export interface OwnWindow {
  windowId: number
  holderId: number
}

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)

const idsIn = (value: unknown): number[] => (Array.isArray(value) ? value.filter(isId) : [])

/** The window as kept, or null (none, or an older build's id with no holder: never trusted). */
export async function keptOwnWindow(c: WindowChrome): Promise<OwnWindow | null> {
  const v = (await c.storage.session.get(OWN_WINDOW_KEY))[OWN_WINDOW_KEY]
  if (typeof v !== 'object' || v === null) return null
  const { windowId, holderId } = v as Record<string, unknown>
  return isId(windowId) && isId(holderId) ? { windowId, holderId } : null
}

/** The tabs the extension opened itself: an act's (held ones too) and a drawn read's. */
async function extensionTabs(c: WindowChrome): Promise<number[]> {
  const acts = (await c.storage.session.get(ACT_TABS_KEY))[ACT_TABS_KEY]
  const drawn = (await c.storage.session.get(DRAWN_TABS_KEY))[DRAWN_TABS_KEY]
  return [...idsIn(acts), ...idsIn(drawn)]
}

/** The windows that became the owner's: never the extension's again, nor where it opens a tab. */
async function formerWindows(c: WindowChrome): Promise<number[]> {
  return idsIn((await c.storage.session.get(FORMER_WINDOWS_KEY))[FORMER_WINDOWS_KEY])
}

/**
 * Whose the kept window is now: `gone` when it closed, `ours` while every tab in it is the holder or
 * one the extension opened, `owners` once it holds any other (the owner opened it there).
 */
async function whose(c: WindowChrome, own: OwnWindow): Promise<'gone' | 'ours' | 'owners'> {
  if (c.windows === undefined || c.tabs.query === undefined) return 'gone'
  if ((await c.windows.get(own.windowId).catch(() => null)) === null) return 'gone'
  const tabs = await c.tabs.query({ windowId: own.windowId }).catch(() => null)
  if (tabs === null) return 'gone'
  const mine = new Set([own.holderId, ...(await extensionTabs(c))])
  return tabs.every((t) => t.id !== undefined && mine.has(t.id)) ? 'ours' : 'owners'
}

/** The window is the owner's: it is forgotten for good, so nothing closes or reuses it again. */
async function giveUp(c: WindowChrome, windowId: number): Promise<void> {
  const former = await formerWindows(c)
  await c.storage.session.set({
    [OWN_WINDOW_KEY]: null,
    [FORMER_WINDOWS_KEY]: former.includes(windowId) ? former : [...former, windowId],
  })
}

/**
 * The extension's own window, while it is still there and holds nothing but the extension's own
 * tabs; else null. One the owner opened a tab in is the owner's now: its holder is closed (it is
 * the extension's own tab), the window is forgotten, and the act opens its tab elsewhere.
 */
export async function ownWindow(c: WindowChrome): Promise<number | null> {
  const own = await keptOwnWindow(c)
  if (own === null) {
    await c.storage.session.set({ [OWN_WINDOW_KEY]: null })
    return null
  }
  const now = await whose(c, own)
  if (now === 'ours') return own.windowId
  if (now === 'owners') {
    await c.tabs.remove(own.holderId).catch(() => undefined)
    await giveUp(c, own.windowId)
  } else {
    await c.storage.session.set({ [OWN_WINDOW_KEY]: null })
  }
  return null
}

/**
 * A tab in the extension's own window went to the owner (a hand-over): the window is the owner's
 * from now on, its holder is closed and nothing closes or reuses the window again.
 */
export async function forgetOwnWindow(
  c: WindowChrome,
  windowId: number | undefined,
): Promise<void> {
  const own = await keptOwnWindow(c)
  if (windowId === undefined || own?.windowId !== windowId) return
  await c.tabs.remove(own.holderId).catch(() => undefined)
  await giveUp(c, windowId)
}

/**
 * At a worker's start: closes the window an earlier worker opened for itself, but only while every
 * tab in it is the extension's own. When the owner opened a tab there, only the extension's own
 * tabs in it are closed (its holder, an act's or a drawn read's left over), and the window, with
 * the owner's tabs, stays and is forgotten.
 */
export async function sweepOwnWindow(c: WindowChrome): Promise<void> {
  const own = await keptOwnWindow(c)
  if (own === null || c.windows === undefined) {
    await c.storage.session.set({ [OWN_WINDOW_KEY]: null })
    return
  }
  const now = await whose(c, own)
  if (now === 'ours') {
    await c.windows.remove(own.windowId).catch(() => undefined)
  } else if (now === 'owners') {
    const mine = new Set([own.holderId, ...(await extensionTabs(c))])
    const there = (await c.tabs.query?.({ windowId: own.windowId }).catch(() => [])) ?? []
    for (const t of there) {
      if (t.id !== undefined && mine.has(t.id)) await c.tabs.remove(t.id).catch(() => undefined)
    }
    await giveUp(c, own.windowId)
    return
  }
  await c.storage.session.set({ [OWN_WINDOW_KEY]: null })
}

/**
 * Opens `url` in a new background tab of the extension's own: in its own window when it has one
 * that is still only its own, else in a window of the browser's (behind the owner's tab there),
 * else in a new window of its own, unfocused and minimized. A window that was the extension's and
 * became the owner's is never where it opens a tab: the owner is using it. Rejects when no tab
 * could be opened.
 */
export async function openOwnTab(c: WindowChrome, url: string): Promise<ChromeTab> {
  const windows = c.windows
  if (windows === undefined) return await c.tabs.create({ url, active: false })
  const own = await ownWindow(c)
  if (own !== null) {
    const tab = await c.tabs.create({ url, active: false, windowId: own }).catch(() => null)
    if (tab !== null) return tab
  }
  const former = await formerWindows(c)
  const open = (await windows.getAll({ windowTypes: ['normal'] }).catch(() => [])).filter(
    (w) => w.id !== undefined && !former.includes(w.id),
  )
  const into = open.find((w) => w.focused === true) ?? open[0]
  if (into?.id !== undefined) {
    const tab = await c.tabs.create({ url, active: false, windowId: into.id }).catch(() => null)
    if (tab !== null) return tab
  }
  // No window of the browser's to use (none open, or only ones the owner took over from the
  // extension): one of its own, which never takes the focus. Chrome refuses `minimized` with
  // `focused: true`, and on Windows opens a normal, inactive window for `minimized` with
  // `focused: false`; `minimized` alone opens it minimized, and a minimized window is never the
  // focused one (e2e/act.spec.ts proves it in a real Chromium).
  const made = await windows.create({ url: HOLDER_URL, state: 'minimized' })
  if (made?.id === undefined) throw new Error('no window')
  const holderId =
    made.tabs?.[0]?.id ??
    (await c.tabs.query?.({ windowId: made.id }).catch(() => []))?.[0]?.id ??
    undefined
  // A window whose holder isn't known can't be told from the owner's later: never kept.
  if (holderId !== undefined) {
    await c.storage.session.set({ [OWN_WINDOW_KEY]: { windowId: made.id, holderId } })
  }
  return await c.tabs.create({ url, active: false, windowId: made.id })
}
