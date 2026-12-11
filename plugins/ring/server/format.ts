// Wording and scrubbing shared by the actions, the alerts and the /ring command.

/** v0.1's widget labels (ring-widget.ps1's Label). */
export function label(kind: string, detection: string | null): string {
  if (kind === 'ding') return 'Doorbell ring'
  if (kind === 'on_demand') return 'Live view'
  if (isPerson(detection)) return 'Person detected'
  if (detection !== null && detection !== '') return `Motion (${detection})`
  return 'Motion'
}

/** v0.1's hub counts "human" and "person" as a person (watchRing). */
export const isPerson = (detection: string | null): boolean =>
  detection === 'human' || detection === 'person'

/** v0.1's fmt: "Nov 4, 3:05 PM" in the owner's time zone. */
export function localShort(at: string | Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(typeof at === 'string' ? new Date(at) : at)
}

/** v0.1's /ring snapshot caption time: toLocaleString in the owner's time zone. */
export function localFull(at: string | Date, timeZone: string): string {
  return (typeof at === 'string' ? new Date(at) : at).toLocaleString('en-US', { timeZone })
}

const EMAIL = /[^\s@"'<>()]+@[^\s@"'<>()]+\.[A-Za-z]{2,}/g
const URL_RE = /\bhttps?:\/\/[^\s"'<>()]+/g
/** A run of token-like characters with letters and digits: tokens, signatures, uuids. */
const TOKENISH = /(?=[A-Za-z0-9+=_-]*\d)(?=[A-Za-z0-9+=_-]*[A-Za-z])[A-Za-z0-9+=_-]{24,}/g

/**
 * Text that may reach a log or an error message, without secrets or names: the exact values
 * given (tokens, an email, a code) and camera names go first, then emails, URLs (only the site
 * and path are kept: recording URLs are signed) and anything that looks like a token.
 */
export function scrub(
  text: string,
  opts: { secrets?: Iterable<string>; names?: Iterable<string> } = {},
): string {
  let out = text
  for (const s of opts.secrets ?? []) {
    if (s.length >= 4) out = out.split(s).join('***')
  }
  for (const n of opts.names ?? []) {
    if (n.trim().length >= 2) out = out.split(n).join('<camera>')
  }
  out = out.replace(EMAIL, '<email>')
  out = out.replace(URL_RE, (u) => {
    try {
      const url = new URL(u)
      return `${url.origin}${url.pathname}`
    } catch {
      return '<url>'
    }
  })
  return out.replace(TOKENISH, '***')
}

/** A short reason for a message: one line, at most `max` characters. */
export function short(text: string, max = 160): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`
}

/**
 * `bytes` as base64 through Node's own Buffer, server side only: a clip of up to 25 MB goes
 * without the binary string that @silas/sdk's `toBase64` (for widgets too) builds first.
 */
export const bufferBase64 = (bytes: Uint8Array): string =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
