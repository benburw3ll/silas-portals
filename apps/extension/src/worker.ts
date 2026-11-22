// The Silas extension's service worker (ADR-0051, #1015). It connects to the native messaging
// host core registered when the owner linked this browser, says hello with its version, the hosts
// the owner allowed and whether it is paused, then answers core's asks one at a time (fetch.ts).
// A dropped connection is tried again every minute (alarms). It keeps no page and logs nothing.
import { BROWSER_HOSTS } from './hosts.gen.ts'
import { answerAsk, HOST_NAME, originOf } from './fetch.ts'
import { load, save } from './store.ts'

let port: ChromePort | null = null
let paused = false
let lastFetched: Record<string, string> = {}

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
    ...(type === 'hello' ? { version: chrome.runtime.getManifest().version } : {}),
    allowed: await allowedHosts(),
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
  if ((message as { type?: unknown } | null)?.type === 'reload') {
    chrome.runtime.reload()
    return
  }
  const answer = await answerAsk(message, {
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

/** What the popup asks for and changes. */
chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  const m = message as { type?: unknown; paused?: unknown }
  if (m.type === 'pause' && typeof m.paused === 'boolean') {
    paused = m.paused
    void save('paused', paused).then(() => tellState('state'))
  }
  void allowedHosts().then((allowed) => {
    reply({
      connected: port !== null,
      paused,
      hosts: BROWSER_HOSTS.map((host) => ({
        host,
        allowed: allowed.includes(host),
        lastFetchedAt: lastFetched[host] ?? null,
      })),
    })
  })
  return true
})

chrome.permissions.onAdded.addListener(() => void tellState('state'))
chrome.permissions.onRemoved.addListener(() => void tellState('state'))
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
  paused = await load('paused', false)
  lastFetched = await load('lastFetched', {})
  connect()
})()
