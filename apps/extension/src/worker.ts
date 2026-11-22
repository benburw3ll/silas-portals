// The Silas extension's service worker (ADR-0051, #1015). It connects to the native messaging
// host core registered when the owner linked this browser, says hello with its version, its
// protocol, the hosts the owner allowed, the sites drawn reading is on for and whether it is
// paused, then answers core's asks one at a time: a fetch (fetch.ts) or a drawn read (draw.ts,
// ADR-0052). A dropped connection is tried again every minute (alarms). It keeps no page and logs
// nothing. Its popup is the only page that may change a switch.
import { BROWSER_HOSTS, DRAWN_HOSTS } from './hosts.gen.ts'
import { drawer, drawnSites, prune, PROTOCOL, setSwitch, type DrawChrome } from './draw.ts'
import { answerAsk, HOST_NAME, originOf } from './fetch.ts'
import { load, save } from './store.ts'

let port: ChromePort | null = null
let paused = false
let lastFetched: Record<string, string> = {}
const browser: DrawChrome = chrome
const drawn = drawer(browser, { declared: DRAWN_HOSTS, paused: () => paused })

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
    paused,
  }
  port.postMessage(message)
}

function connect(): void {
  if (port !== null) return
  const p = chrome.runtime.connectNative(HOST_NAME)
  port = p
  p.onDisconnect.addListener(() => {
    if (port === p) port = null
  })
  p.onMessage.addListener((message) => {
    void onCoreMessage(p, message)
  })
  void tellState('hello')
}

async function onCoreMessage(p: ChromePort, message: unknown): Promise<void> {
  const type = (message as { type?: unknown } | null)?.type
  if (type === 'reload') {
    // Not in the middle of a drawn read: a reload clears the ids of the tabs it must close.
    await drawn.whenIdle()
    chrome.runtime.reload()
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

/** What the popup shows: each declared host, allowed or not, and its drawn switch. */
async function view() {
  const allowed = await allowedHosts()
  const on = await drawnSites(browser, DRAWN_HOSTS)
  return {
    connected: port !== null,
    paused,
    hosts: BROWSER_HOSTS.map((host) => ({
      host,
      allowed: allowed.includes(host),
      lastFetchedAt: lastFetched[host] ?? null,
      drawnDeclared: DRAWN_HOSTS.includes(host),
      drawnOn: on.includes(host),
    })),
  }
}

/** What the popup asks for and changes. A message from a tab (a page's script) is ignored. */
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if ((sender as { tab?: unknown } | null)?.tab !== undefined) return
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
      await tellState('state')
    }
    reply(await view())
  })()
  return true
})

chrome.permissions.onAdded.addListener(() => void tellState('state'))
chrome.permissions.onRemoved.addListener(() => {
  void prune(browser, DRAWN_HOSTS).then(() => tellState('state'))
})
chrome.alarms.onAlarm.addListener(() => {
  connect()
})
chrome.runtime.onStartup.addListener(() => {
  connect()
})
chrome.runtime.onInstalled.addListener(() => {
  connect()
})
chrome.alarms.create('reconnect', { periodInMinutes: 1 })

void (async () => {
  // A worker that died mid-read left its tab open: close it before anything else.
  await drawn.sweep()
  paused = await load('paused', false)
  lastFetched = await load('lastFetched', {})
  connect()
})()
