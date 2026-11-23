// The native messaging host (ADR-0051, #1015): the program the browser starts for the Silas
// extension, through the .cmd and manifest `cli browser link` wrote. It passes messages between
// the extension (native messaging: a 4-byte little-endian length, then UTF-8 JSON, on stdin and
// stdout) and core (/v1/browser/socket on the port in <home>\core.json, with the link's token
// from Credential Manager, sent only once core proved it is the core of that core.json: its
// health answers a fresh challenge under the start's key). It answers only the Silas extension
// (the browser passes the caller's origin as the first argument), holds no state but the
// extension's last hello with its later state folded in (nextHello), logs nothing, and never writes a page anywhere but on to core. A page
// goes to core in pieces under core's socket limit. It ends when the browser closes its end.
// When core refuses it because another browser holds the link (#1033), it passes the refusal on
// to the extension, whose menu says so, and tries again in a minute instead of 5 seconds.
//
// It ends by itself once an install replaces its build (#1124): the browser keeps a host running
// across installs, and the old one kept its build's code and keyring module loaded in a folder
// the install had set aside, which it could then not remove. The browser starts the new build's
// host with its next message.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { AsyncEntry } from '@napi-rs/keyring'
import { healthProof } from '../core-file.ts'
import { KEYRING_SERVICE } from '../secrets/key-provider.ts'
import { EXTENSION_ORIGIN, linkAccount, linkKeyFile } from '../ops/browser-names.ts'
import { readBuild, sameBuild, type BuildInfo } from '../version.ts'

/** How often an idle host checks that its build is still the installed one (#1124). */
export const BUILD_CHECK_MS = 60_000
/** How long a replaced host lets what it just passed on reach core before it ends. */
const LEAVE_MS = 1_000

/**
 * Whether the build in `dir` (the host's own folder) is no longer `mine`, the one it started with
 * (#1124): an install put another there, or is putting one there. A run from source has no stamp
 * and is never replaced.
 */
export function replaced(
  dir: string,
  mine: BuildInfo,
  read: (dir: string) => BuildInfo = readBuild,
): boolean {
  return !sameBuild(read(dir), mine)
}

/** core's end: the socket's path and subprotocol. */
const SOCKET_PATH = '/v1/browser/socket'
const PROTOCOL = 'silas.browser.v1'
/** The largest piece of a page in one socket message (core's PIECE_CHARS). */
export const PIECE_CHARS = 8_192
/** The largest frame taken from the extension: a 5 MB page with room for its JSON. */
export const MAX_FRAME_BYTES = 12 * 1024 * 1024
/** How long to wait before trying core again. */
const RETRY_MS = 5_000
/** How long to wait while another browser holds the link: core refused this one (#1033). */
export const HELD_RETRY_MS = 60_000

/**
 * What core's `link` message says (#1033): true when this browser holds the link, false when
 * another one does (refused, or the link was taken by one that allows more), null for any other
 * message. The last one said sets how long the host waits after the socket closes.
 */
export function linkHolder(m: unknown): boolean | null {
  if (typeof m !== 'object' || m === null || (m as { type?: unknown }).type !== 'link') return null
  return (m as { holder?: unknown }).holder === true
}

/** One native messaging frame. */
export function encodeFrame(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8')
  const head = Buffer.alloc(4)
  head.writeUInt32LE(body.length, 0)
  return Buffer.concat([head, body])
}

/** Reads frames from chunks of stdin. A frame over MAX_FRAME_BYTES is skipped, unread. */
export class FrameReader {
  #buf: Buffer = Buffer.alloc(0)
  #skip = 0

  push(chunk: Buffer): unknown[] {
    let data = Buffer.concat([this.#buf, chunk])
    const out: unknown[] = []
    for (;;) {
      if (this.#skip > 0) {
        const n = Math.min(this.#skip, data.length)
        this.#skip -= n
        data = data.subarray(n)
        if (this.#skip > 0) break
      }
      if (data.length < 4) break
      const len = data.readUInt32LE(0)
      if (len > MAX_FRAME_BYTES) {
        this.#skip = len
        data = data.subarray(4)
        continue
      }
      if (data.length < 4 + len) break
      try {
        out.push(JSON.parse(data.subarray(4, 4 + len).toString('utf8')))
      } catch {
        // Not JSON: dropped, never printed.
      }
      data = data.subarray(4 + len)
    }
    this.#buf = Buffer.from(data)
    return out
  }
}

/** What the extension sends: a page whole; everything else passes on as it is. */
interface PageMessage {
  type: 'page'
  id: string
  status: number
  url: string
  html: string
}

const isPage = (m: unknown): m is PageMessage =>
  typeof m === 'object' &&
  m !== null &&
  (m as { type?: unknown }).type === 'page' &&
  typeof (m as { id?: unknown }).id === 'string' &&
  typeof (m as { status?: unknown }).status === 'number' &&
  typeof (m as { url?: unknown }).url === 'string' &&
  typeof (m as { html?: unknown }).html === 'string'

/** A page as core takes it: pieces, the first with the status and the final URL. */
export function piecesOf(page: PageMessage): object[] {
  const pieces: object[] = []
  const { html } = page
  const count = Math.max(1, Math.ceil(html.length / PIECE_CHARS))
  for (let seq = 0; seq < count; seq++) {
    pieces.push({
      type: 'piece',
      id: page.id,
      seq,
      ...(seq === 0 ? { status: page.status, url: page.url } : {}),
      text: html.slice(seq * PIECE_CHARS, (seq + 1) * PIECE_CHARS),
      done: seq === count - 1,
    })
  }
  return pieces
}

/** The messages core gets for one from the extension. */
export const toCore = (m: unknown): object[] =>
  isPage(m) ? piecesOf(m) : typeof m === 'object' && m !== null ? [m] : []

/**
 * The hello to send core again when the socket reconnects: the extension's last hello, with what
 * its later state messages changed (allowed sites, drawn sites, paused), so a restarted core never
 * hears a grant or a pause the owner already took back (ADR-0052).
 */
export function nextHello(hello: unknown, m: unknown): unknown {
  if (typeof m !== 'object' || m === null) return hello
  const type = (m as { type?: unknown }).type
  if (type === 'hello') return m
  if (type === 'state' && typeof hello === 'object' && hello !== null) {
    return { ...hello, ...m, type: 'hello' }
  }
  return hello
}

async function readToken(home: string, keys: string): Promise<string | null> {
  if (keys === 'file') return (await readFile(linkKeyFile(home), 'utf8').catch(() => '')).trim()
  return new AsyncEntry(KEYRING_SERVICE, linkAccount(home)).getPassword()
}

/** The running core's port and this start's proof key, from core.json. */
async function readCore(home: string): Promise<{ port: number; proofKey: string } | null> {
  try {
    const info = JSON.parse(await readFile(join(home, 'core.json'), 'utf8')) as {
      port?: unknown
      proofKey?: unknown
    }
    return typeof info.port === 'number' && typeof info.proofKey === 'string'
      ? { port: info.port, proofKey: info.proofKey }
      : null
  } catch {
    return null
  }
}

/**
 * Whether the process on the port is the core of core.json: its health answers a fresh challenge
 * with the HMAC under this start's key, which only the owner can read. A stranger on a port left
 * over from a crash can't, so the token is never sent to it.
 */
export async function provesCore(
  port: number,
  proofKey: string,
  get: (url: string) => Promise<Response> = (url) => fetch(url),
): Promise<boolean> {
  const challenge = randomBytes(32).toString('hex')
  try {
    const res = await get(`http://127.0.0.1:${String(port)}/v1/health?challenge=${challenge}`)
    const body = (await res.json()) as { proof?: unknown }
    if (typeof body.proof !== 'string') return false
    const want = Buffer.from(healthProof(proofKey, challenge), 'hex')
    const got = Buffer.from(body.proof, 'hex')
    return got.length === want.length && timingSafeEqual(got, want)
  } catch {
    return false
  }
}

function argOf(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(name)
  return i < 0 ? undefined : args[i + 1]
}

/** The extension's side of a host, as `serveExtension` keeps it. */
export interface ExtensionSide {
  /** The extension's last hello, with its later state folded in; null before one. */
  readonly hello: unknown
  /** Whether the host is ending: the browser closed its end, or its build was replaced. */
  readonly ended: boolean
}

/**
 * The host's side toward the extension: frames from `input` (the browser's stdin) go on to core
 * through `send`, and the last hello is kept for a reconnect. After each chunk, and on a slow
 * timer while idle, it checks that the build stamped in `dir` (the host's own folder) is still
 * the one it started with (#1124). Once an install replaced it, what just came is passed on, the
 * socket is closed and the host exits a moment later; the browser starts the new build's host
 * with its next message. When the browser closes its end, the host exits at once. `main` wires it
 * to stdin, core's socket and process.exit; a test, to a fake install folder.
 */
export function serveExtension(opts: {
  input: Readable
  dir: string
  send: (message: object) => void
  close: (reason: string) => void
  exit: (code: number) => void
  read?: (dir: string) => BuildInfo
}): ExtensionSide {
  const { input, dir, send, close, exit, read = readBuild } = opts
  const mine = read(dir)
  const reader = new FrameReader()
  let hello: unknown = null
  let ended = false
  const stop = (reason: string) => {
    ended = true
    clearInterval(timer)
    close(reason)
  }
  const leaveIfReplaced = () => {
    if (ended || !replaced(dir, mine, read)) return
    stop('replaced by a newer build')
    // What was just passed on gets a moment to reach core; the browser starts the new host.
    setTimeout(() => {
      exit(0)
    }, LEAVE_MS)
  }
  const timer = setInterval(leaveIfReplaced, BUILD_CHECK_MS)
  timer.unref()
  input.on('data', (chunk: Buffer) => {
    if (ended) return
    for (const m of reader.push(chunk)) {
      hello = nextHello(hello, m)
      for (const out of toCore(m)) send(out)
    }
    leaveIfReplaced()
  })
  input.on('end', () => {
    stop('browser closed')
    exit(0)
  })
  return {
    get hello() {
      return hello
    },
    get ended() {
      return ended
    },
  }
}

async function main(args: readonly string[]): Promise<void> {
  const home = argOf(args, '--home')
  const keys = argOf(args, '--keys') ?? 'keyring'
  // The browser names its caller; a stranger's manifest pointing here gets nothing.
  if (home === undefined || !args.includes(EXTENSION_ORIGIN)) process.exit(1)
  let socket: WebSocket | null = null

  const write = (message: unknown) => {
    process.stdout.write(encodeFrame(message))
  }

  // The build this host runs is the one stamped beside its own code (#1124).
  const side = serveExtension({
    input: process.stdin,
    dir: dirname(fileURLToPath(import.meta.url)),
    send: (out) => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(out))
    },
    close: (reason) => {
      socket?.close(1000, reason)
    },
    exit: (code) => process.exit(code),
  })

  const connect = async (): Promise<void> => {
    if (side.ended) return
    const found = await readCore(home)
    const token = found === null ? null : await readToken(home, keys)
    if (
      found === null ||
      token === null ||
      token === '' ||
      !(await provesCore(found.port, found.proofKey))
    ) {
      setTimeout(() => void connect(), RETRY_MS).unref()
      return
    }
    const { port } = found
    const ws = new WebSocket(`ws://127.0.0.1:${String(port)}${SOCKET_PATH}`, [
      PROTOCOL,
      `bearer.${token}`,
    ])
    // Whether core last said another browser holds the link: the next try then waits a minute.
    let refused = false
    ws.addEventListener('open', () => {
      socket = ws
      if (side.hello !== null) ws.send(JSON.stringify(side.hello))
    })
    ws.addEventListener('message', (evt) => {
      if (typeof evt.data === 'string') {
        try {
          const m: unknown = JSON.parse(evt.data)
          const holder = linkHolder(m)
          if (holder !== null) refused = !holder
          write(m)
        } catch {
          // Not JSON: dropped.
        }
      }
    })
    ws.addEventListener('close', () => {
      if (socket === ws) socket = null
      if (!side.ended) setTimeout(() => void connect(), refused ? HELD_RETRY_MS : RETRY_MS).unref()
    })
    ws.addEventListener('error', () => undefined)
  }

  await connect()
}

// Run only as the program (the .cmd passes --home), never when a test imports it.
if (process.argv.includes('--home')) await main(process.argv.slice(2))
