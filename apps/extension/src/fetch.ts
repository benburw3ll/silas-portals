// What the extension does with one of core's asks (ADR-0051, decision 2): GET the page with the
// browser's own cookies, only over https and only on a host the owner allowed in the browser's
// own permission prompt, and answer its status, final URL and text. It never clicks, fills,
// posts or runs anything on the page. No chrome.* here, so the tests run it in Node.

/** The native messaging host core registers when the owner links a browser. */
export const HOST_NAME = 'com.silasportals.browser'
/** The largest page sent on: 5 MB of text, as core takes it. */
export const MAX_PAGE_BYTES = 5 * 1024 * 1024
/** How long one fetch may take, inside core's 30 seconds. */
export const FETCH_TIMEOUT_MS = 25_000

export type Answer =
  | { type: 'page'; id: string; status: number; url: string; html: string }
  | { type: 'refused'; id: string; code: 'host-not-allowed' | 'paused' | 'timeout' | 'too-big' }

export interface AskDeps {
  /** Whether the owner allowed this host (chrome.permissions.contains). */
  allowed: (host: string) => Promise<boolean>
  paused: () => boolean
  fetch: (url: string, init: RequestInit) => Promise<Response>
}

/** The permission pattern of one host. */
export const originOf = (host: string): string => `https://${host}/*`

/** The host of a URL the extension may fetch, or null: https, no user, no port. */
export function hostOf(url: string): string | null {
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' || u.username !== '' || u.password !== '' || u.port !== '') {
      return null
    }
    return u.hostname
  } catch {
    return null
  }
}

const isAsk = (m: unknown): m is { type: 'ask'; id: string; url: string } =>
  typeof m === 'object' &&
  m !== null &&
  (m as { type?: unknown }).type === 'ask' &&
  typeof (m as { id?: unknown }).id === 'string' &&
  typeof (m as { url?: unknown }).url === 'string'

/** The answer to one ask, or null for a message that isn't one. */
export async function answerAsk(message: unknown, deps: AskDeps): Promise<Answer | null> {
  if (!isAsk(message)) return null
  const { id, url } = message
  const host = hostOf(url)
  if (host === null || !(await deps.allowed(host))) {
    return { type: 'refused', id, code: 'host-not-allowed' }
  }
  if (deps.paused()) return { type: 'refused', id, code: 'paused' }
  let res: Response
  try {
    res = await deps.fetch(url, {
      method: 'GET',
      credentials: 'include',
      redirect: 'follow',
      cache: 'no-store',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
  } catch {
    return { type: 'refused', id, code: 'timeout' }
  }
  const final = res.url === '' ? url : res.url
  // Another host's page is never passed on: core hears where it went, and refuses it.
  if (hostOf(final) !== host) return { type: 'page', id, status: res.status, url: final, html: '' }
  const length = Number(res.headers.get('content-length') ?? '0')
  if (length > MAX_PAGE_BYTES) return { type: 'refused', id, code: 'too-big' }
  let html: string
  try {
    html = await res.text()
  } catch {
    return { type: 'refused', id, code: 'timeout' }
  }
  if (new TextEncoder().encode(html).length > MAX_PAGE_BYTES) {
    return { type: 'refused', id, code: 'too-big' }
  }
  return { type: 'page', id, status: res.status, url: final, html }
}
