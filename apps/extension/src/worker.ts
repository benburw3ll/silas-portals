// The Silas extension's service worker (ADR-0051, #1015). It connects to the native messaging
// host core registered when the owner linked this browser, says hello with its version, its
// protocol, the hosts the owner allowed, the sites drawn reading is on for and whether it is
// paused, then answers core's asks one at a time: a fetch (fetch.ts) or a drawn read (draw.ts,
// ADR-0052). Core's `open` shows the extension's own page for one declared site (open.ts,
// ADR-0053). A dropped connection is tried again every minute (alarms). It keeps no page and logs
// nothing. Its own pages (the popup, or that page in a tab) are the only ones that may change a
// switch (sender.ts). Core's `link` says whether this browser holds the link: while another one
// does (#1033), the menu says so and the host tries core again each minute. An `act`, `place` or
// `release` (act.ts, ADR-0054) clicks and types in a tab of its own on a site the owner turned
// "Let Silas click and type on this site" on for; one act, place or drawn read at a time. An act
// works with nobody at the PC (ADR-0079): in the background, or in a minimized window of its own
// when none is open (window.ts), never focusing one.
import { actingSites, actor, pruneActs, setActSwitch } from './act.ts'
import { ACT_HOSTS, BROWSER_HOSTS, DRAWN_HOSTS } from './hosts.gen.ts'
import { drawer, drawnSites, prune, PROTOCOL, setSwitch, type Gate } from './draw.ts'
import { answerAsk, HOST_NAME, originOf } from './fetch.ts'
import { TEST_GRANTS } from './grants.ts'
import { opener } from './open.ts'
import { fromOwnPage } from './sender.ts'
import { load, save } from './store.ts'

let port: ChromePort | null = null
/** Whether core said another browser holds the link (#1033), until it says this one does. */
let elsewhere = false
let paused = false
let lastFetched: Record<string, string> = {}
const browser = chrome
const gate: Gate = { busy: false }
const drawn = drawer(browser, { declared: DRAWN_HOSTS, paused: () => paused, gate })
const acts = actor(browser, {
  declared: ACT_HOSTS,
  drawn: () => drawnSites(browser, DRAWN_HOSTS),
  paused: () => paused,
  gate,
})

/** The sites acting is on for now. */
const actingNow = async () =>
  actingSites(browser, ACT_HOSTS, await drawnSites(browser, DRAWN_HOSTS))
const open = opener(chrome, { declared: BROWSER_HOSTS })

/** The declared hosts the owner allowed in the browser's own prompt. */
async function allowedHosts(): Promise<string[]> {
  const out: string[] = []
  for (const host of BROWSER_HOSTS) {
    if (await chrome.permissions.contains({ origins: [originOf(host)] })) out.push(host)
  }
  return out
}

async function tellState(type: 'hello' | 'state'): Promise<void> {
  if (port === null) return
  const message = {
    type,
    ...(type === 'hello'
      ? { version: chrome.runtime.getManifest().version, protocol: PROTOCOL }
      : {}),
    allowed: await allowedHosts(),
    drawn: await drawnSites(browser, DRAWN_HOSTS),
    acting: await actingNow(),
    paused,
  }
  port.postMessage(message)
}

function connect(): void {
  // A test build never reaches a native host, so never a core (grants.ts).
  if (port !== null || TEST_GRANTS.length > 0) return
  const p = chrome.runtime.connectNative(HOST_NAME)
  port = p
  p.onDisconnect.addListener(() => {
    if (port !== p) return
    port = null
    elsewhere = false
  })
  p.onMessage.addListener((message) => {
    void onCoreMessage(p, message)
  })
  void tellState('hello')
}

async function onCoreMessage(p: ChromePort, message: unknown): Promise<void> {
  const type = (message as { type?: unknown } | null)?.type
  if (type === 'link') {
    // Whether this browser holds the link; a refused one's host tries again in a minute.
    elsewhere = (message as { holder?: unknown }).holder === false
    return
  }
  if (type === 'reload') {
    // Not in the middle of a drawn read or an act: a reload clears the ids of the tabs it must close.
    await drawn.whenIdle()
    chrome.runtime.reload()
    return
  }
  if (type === 'open') {
    // Its own page for one declared site; it answers nothing and grants nothing.
    await open(message)
    return
  }
  if (type === 'act' || type === 'place' || type === 'release') {
    // The act's answer, then the page it read, if it read one: the host sends it in pieces.
    for (const out of (await acts.answer(message)) ?? []) p.postMessage(out)
    return
  }
  const answer =
    type === 'draw'
      ? await drawn.answer(message)
      : await answerAsk(message, {
          allowed: (host) => chrome.permissions.contains({ origins: [originOf(host)] }),
          paused: () => paused,
          fetch: (url, init) => fetch(url, init),
        })
  if (answer === null) return
  if (answer.type === 'page') {
    const host = new URL(answer.url).hostname
    lastFetched = { ...lastFetched, [host]: new Date().toISOString() }
    await save('lastFetched', lastFetched)
  }
  p.postMessage(answer)
}

/** What the popup shows: each declared host, allowed or not, its drawn and its act switch. */
async function view() {
  const allowed = await allowedHosts()
  const on = await drawnSites(browser, DRAWN_HOSTS)
  const acting = await actingSites(browser, ACT_HOSTS, on)
  return {
    connected: port !== null,
    elsewhere: port !== null && elsewhere,
    paused,
    hosts: BROWSER_HOSTS.map((host) => ({
      host,
      allowed: allowed.includes(host),
      lastFetchedAt: lastFetched[host] ?? null,
      drawnDeclared: DRAWN_HOSTS.includes(host),
      drawnOn: on.includes(host),
      actDeclared: ACT_HOSTS.includes(host),
      actOn: acting.includes(host),
    })),
  }
}

/**
 * What the extension's own pages ask for and change: the popup, and its page in a tab (ADR-0053).
 * Anything else is ignored, a script the extension ran in a site's tab included (sender.ts).
 */
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!fromOwnPage(sender, chrome.runtime)) return
  const m = message as { type?: unknown; paused?: unknown; host?: unknown; on?: unknown }
  void (async () => {
    if (m.type === 'pause' && typeof m.paused === 'boolean') {
      paused = m.paused
      await save('paused', paused)
      await tellState('state')
    }
    // The popup asked the browser for `scripting` in the owner's click before turning one on.
    if (m.type === 'drawn' && typeof m.host === 'string' && typeof m.on === 'boolean') {
      await setSwitch(browser, DRAWN_HOSTS, m.host, m.on)
      // Acting is on only while drawn reading is: it goes with it, and so does a held checkout.
      await pruneActs(browser, await drawnSites(browser, DRAWN_HOSTS))
      await acts.expire()
      await tellState('state')
    }
    // The third switch (ADR-0054): on only while drawn reading is on for the site.
    if (m.type === 'acting' && typeof m.host === 'string' && typeof m.on === 'boolean') {
      await setActSwitch(browser, ACT_HOSTS, await drawnSites(browser, DRAWN_HOSTS), m.host, m.on)
      await acts.expire()
      await tellState('state')
    }
    reply(await view())
  })()
  return true
})

chrome.permissions.onAdded.addListener(() => void tellState('state'))
chrome.permissions.onRemoved.addListener(() => {
  void (async () => {
    await prune(browser, DRAWN_HOSTS)
    await pruneActs(browser, await drawnSites(browser, DRAWN_HOSTS))
    await acts.expire()
    await tellState('state')
  })()
})
chrome.alarms.onAlarm.addListener(() => {
  connect()
  // A held checkout past its 15 minutes is closed.
  void acts.expire()
})
chrome.runtime.onStartup.addListener(() => {
  connect()
})
chrome.runtime.onInstalled.addListener(() => {
  connect()
})
chrome.alarms.create('reconnect', { periodInMinutes: 1 })

/**
 * A test build only (`build.ts --test-grants`, grants.ts; empty in every real build): its store
 * switched on as the owner's presses would, and the spec's one way to hand it an act, from the
 * worker's own context (Playwright's serviceWorker.evaluate), with no native host.
 */
async function testBuild(): Promise<void> {
  for (const host of TEST_GRANTS) {
    await setSwitch(browser, DRAWN_HOSTS, host, true)
    await setActSwitch(browser, ACT_HOSTS, await drawnSites(browser, DRAWN_HOSTS), host, true)
  }
  Object.assign(globalThis, { silasTest: { act: (m: unknown) => acts.answer(m) } })
}

void (async () => {
  // A worker that died mid-read or mid-act left its tab open: close it before anything else.
  await drawn.sweep()
  await acts.sweep()
  paused = await load('paused', false)
  lastFetched = await load('lastFetched', {})
  if (TEST_GRANTS.length > 0) await testBuild()
  connect()
})()
