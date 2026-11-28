// An act with nobody at the PC, in a real Chromium (#1337, rung 4): Playwright's own Chromium loads
// the extension's TEST build (build.ts --test-grants: the store switched on, no fixed id, no native
// host) and shops at a local fake Amazon (store.ts), which www.amazon.com maps to; every other
// host maps to nowhere, so nothing reaches a real store. The act is the Amazon portal's own
// (plugins/amazon/fixtures/acts/local-fill.json: 3 units of 2 products, its never list and pace),
// handed to the extension's worker through Playwright's serviceWorker.evaluate, so no core and no
// native host are needed. Each case is unattended: the act's tab behind the owner's, the only
// window minimized, no window at all; no act focuses a window or makes its tab active; a sign-in
// stops it; the buy box's main row is never pressed; any host but the mapped one fails the run.
import { chromium, expect, test, type BrowserContext, type Worker } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startStore, STORE_HOST, type FakeStore } from './store.ts'

const EXTENSION = fileURLToPath(new URL('./dist', import.meta.url))
const FILL = JSON.parse(
  readFileSync(
    new URL('../../../plugins/amazon/fixtures/acts/local-fill.json', import.meta.url),
    'utf8',
  ),
) as { steps: unknown[]; never: string[]; pace: number; units: string[] }

/** The few chrome.* calls the spec reads the browser's state with, in the worker. */
interface Seen {
  windows: {
    id: number
    type: string
    focused: boolean
    state: string
    tabs: { id: number; active: boolean }[]
  }[]
  /** Tabs made active, and windows focused, since the spec started listening. */
  activated: number[]
  focused: number[]
  /** The tabs created on the store since then. */
  storeTabs: number[]
}

interface Acted {
  type: string
  ran: number
  end: string
  code: string | null
}

/** Locally, `SILAS_E2E_HEADED=1` shows the browser: real windows, focus and minimizing. */
const HEADED = process.env.SILAS_E2E_HEADED !== undefined

let context: BrowserContext
let worker: Worker
let store: FakeStore
let profile = ''
/** Every page request's host, from the browser's side. */
const requested = new Set<string>()

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  store = await startStore()
  profile = await mkdtemp(join(tmpdir(), 'silas-act-e2e-'))
  context = await chromium.launchPersistentContext(profile, {
    // Playwright's own Chromium in its new headless mode, which loads extensions.
    channel: 'chromium',
    // Playwright's own viewport would resize, and so restore, a minimized window: none here.
    viewport: null,
    headless: !HEADED,
    args: [
      `--disable-extensions-except=${EXTENSION}`,
      `--load-extension=${EXTENSION}`,
      `--host-resolver-rules=MAP ${STORE_HOST} 127.0.0.1:${String(store.port)}, MAP * ~NOTFOUND`,
      '--ignore-certificate-errors',
      // With no window open the browser keeps running, as the owner's does in the background.
      '--keep-alive-for-test',
    ],
  })
  context.on('request', (r) => {
    const u = new URL(r.url())
    if (u.protocol === 'http:' || u.protocol === 'https:') requested.add(u.host)
  })
  worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
  // The test build switches the store on by itself, then offers the spec its act.
  await expect
    .poll(() => worker.evaluate(() => typeof (globalThis as { silasTest?: unknown }).silasTest))
    .toBe('object')
})

test.afterAll(async () => {
  await context.close()
  await store.close()
  await rm(profile, { recursive: true, force: true })
})

test.beforeEach(async () => {
  store.reset()
  await listen()
})

test.afterEach(() => {
  // Nothing but the mapped store was asked for, by a page or at the store's door.
  expect([...requested].filter((h) => h !== STORE_HOST)).toEqual([])
  expect([...store.hosts].filter((h) => h !== STORE_HOST)).toEqual([])
  // The buy box's main row is never pressed.
  expect(store.mainRow).toBe(0)
})

/** From now on, the worker notes every tab made active, window focused and store tab created. */
async function listen(): Promise<void> {
  await worker.evaluate(() => {
    interface Ev<T extends unknown[]> {
      addListener(cb: (...a: T) => void): void
    }
    const g = globalThis as unknown as {
      seen?: { activated: number[]; focused: number[]; storeTabs: number[] }
      chrome: {
        tabs: {
          onActivated: Ev<[{ tabId: number }]>
          onCreated: Ev<[{ id?: number; pendingUrl?: string; url?: string }]>
        }
        windows: { onFocusChanged: Ev<[number]> }
      }
    }
    if (g.seen === undefined) {
      const seen = { activated: [] as number[], focused: [] as number[], storeTabs: [] as number[] }
      g.seen = seen
      g.chrome.tabs.onActivated.addListener((i) => g.seen?.activated.push(i.tabId))
      g.chrome.windows.onFocusChanged.addListener((id) => g.seen?.focused.push(id))
      g.chrome.tabs.onCreated.addListener((t) => {
        if ((t.pendingUrl ?? t.url ?? '').includes('www.amazon.com') && t.id !== undefined) {
          g.seen?.storeTabs.push(t.id)
        }
      })
    }
    g.seen.activated.length = 0
    g.seen.focused.length = 0
    g.seen.storeTabs.length = 0
  })
}

/** The windows and their tabs now, and what the listeners heard. */
function seen(): Promise<Seen> {
  return worker.evaluate(async () => {
    const g = globalThis as unknown as {
      seen: { activated: number[]; focused: number[]; storeTabs: number[] }
      chrome: { windows: { getAll(o: { populate: boolean }): Promise<Seen['windows']> } }
    }
    const windows = await g.chrome.windows.getAll({ populate: true })
    return {
      windows: windows.map((w) => ({
        id: w.id,
        type: w.type,
        focused: w.focused,
        state: w.state,
        tabs: w.tabs.map((t) => ({ id: t.id, active: t.active })),
      })),
      activated: [...g.seen.activated],
      focused: [...g.seen.focused],
      storeTabs: [...g.seen.storeTabs],
    }
  })
}

/** The Amazon portal's fill, as it sends it, handed to the extension's worker. */
async function fill(): Promise<Acted> {
  const message = {
    type: 'act',
    id: 'e2e',
    steps: FILL.steps,
    never: FILL.never,
    pace: FILL.pace,
    end: 'close',
    onStop: 'close',
  }
  const out = await worker.evaluate(
    (m) =>
      (
        globalThis as unknown as { silasTest: { act(m: unknown): Promise<Acted[] | null> } }
      ).silasTest.act(m),
    message,
  )
  const acted = out?.find((o) => o.type === 'acted')
  if (acted === undefined) throw new Error('no answer from the act')
  return acted
}

/** No act made a store tab active, and no window was focused by it. */
function noFocus(s: Seen): void {
  expect(s.storeTabs.length).toBeGreaterThan(0)
  expect(s.activated.filter((id) => s.storeTabs.includes(id))).toEqual([])
  // -1 is "no window has the focus", which the browser says on its own.
  expect(s.focused.filter((id) => id !== -1)).toEqual([])
}

const FILLED = { B0EXFRESH1: 2, B0EXFRESH2: 1 }

/** The browser's normal windows: the ones an act looks for. */
const normal = (s: Seen) => s.windows.filter((w) => w.type === 'normal')

test('fills the fake Fresh cart with 3 units of 2 products from a tab that isn’t the active one', async () => {
  const owner = context.pages()[0] ?? (await context.newPage())
  await owner.goto('about:blank')
  const before = await seen()
  const front = before.windows.flatMap((w) => w.tabs.filter((t) => t.active).map((t) => t.id))
  const acted = await fill()
  expect(acted).toMatchObject({ code: null, ran: FILL.steps.length, end: 'closed' })
  expect(Object.fromEntries(store.cart)).toEqual(FILLED)
  // The browser's side sees the act's pages, so the host check after each case has teeth.
  expect([...requested]).toContain(STORE_HOST)
  const after = await seen()
  noFocus(after)
  // The owner's tab is still the one in front, and the act's tab is gone.
  expect(after.windows.flatMap((w) => w.tabs.filter((t) => t.active).map((t) => t.id))).toEqual(
    front,
  )
  expect(after.windows.flatMap((w) => w.tabs.map((t) => t.id))).not.toContain(after.storeTabs[0])
})

test('fills it again with the browser’s only window minimized, which stays minimized', async () => {
  const [only] = (await seen()).windows
  expect(only).toBeDefined()
  await worker.evaluate(async (id) => {
    await (
      globalThis as unknown as {
        chrome: { windows: { update(id: number, p: { state: string }): Promise<unknown> } }
      }
    ).chrome.windows.update(id, { state: 'minimized' })
  }, only?.id ?? -1)
  await expect.poll(async () => (await seen()).windows[0]?.state).toBe('minimized')
  await listen()
  const acted = await fill()
  expect(acted).toMatchObject({ code: null, ran: FILL.steps.length })
  expect(Object.fromEntries(store.cart)).toEqual(FILLED)
  const after = await seen()
  noFocus(after)
  expect(after.windows).toHaveLength(1)
  expect(after.windows[0]).toMatchObject({ state: 'minimized', focused: false })
})

test('with no window open, opens its own, unfocused and minimized, and fills', async () => {
  if (HEADED) {
    // A headed Chromium quits with its last window, as Chrome does unless something of its own
    // keeps it running (Edge's startup boost, Chrome's background apps), which Playwright's
    // Chromium has none of. A popup window of the extension's own page keeps it here: no normal
    // window is open, which is what the act looks for. Headless, the browser runs with none at all.
    await worker.evaluate(async () => {
      const c = (
        globalThis as unknown as {
          chrome: {
            runtime: { getURL(p: string): string }
            windows: { create(o: object): Promise<unknown> }
          }
        }
      ).chrome
      await c.windows.create({ url: c.runtime.getURL('popup.html'), type: 'popup', focused: false })
    })
    await expect.poll(() => context.pages().some((p) => p.url().includes('popup.html'))).toBe(true)
  }
  for (const page of context.pages()) if (!page.url().includes('popup.html')) await page.close()
  await expect.poll(async () => normal(await seen()).length).toBe(0)
  await listen()
  const acted = await fill()
  expect(acted).toMatchObject({ code: null, ran: FILL.steps.length })
  expect(Object.fromEntries(store.cart)).toEqual(FILLED)
  const after = await seen()
  noFocus(after)
  const own = normal(after)
  expect(own).toHaveLength(1)
  expect(own[0]).toMatchObject({ state: 'minimized', focused: false })
  // Its own window is kept for the next act, with only its blank page left in it.
  expect(own[0]?.tabs).toHaveLength(1)
})

test('a sign-in page stops the act, and nothing goes in the cart', async () => {
  store.mode = 'sign-in'
  const acted = await fill()
  expect(acted).toMatchObject({ code: 'needs-sign-in', ran: 0, end: 'closed' })
  expect(store.cart.size).toBe(0)
  expect(store.paths).toContain('GET /ap/signin')
})

test('reaches a dev core through a native host in the test profile', () => {
  test.skip(
    process.platform === 'win32',
    'On Windows a native host is a registry key under the current user (HKCU), which would be the owner’s own: the spec never registers one.',
  )
  test.fixme(
    true,
    'Not built yet: a dev core and its host program registered in this profile’s NativeMessagingHosts folder.',
  )
})
