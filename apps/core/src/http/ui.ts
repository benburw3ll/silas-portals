// The built UI (apps/ui): hub.html, widget.html and their assets, served on core's loopback port
// (#204, ADR-0027). The desktop shell's windows load these pages through the app's own protocol,
// which fetches them from the core it started (apps/desktop/src-tauri/src/ui.rs), so a change to
// the UI ships inside core\ and installs without a Rust build.
// - Only files of known types under the UI folder, by GET or HEAD; never a folder, a dotfile or a
//   path that leaves the folder.
// - HTML is never cached; Vite's hashed files under /assets/ are cached as immutable.
// - Every page carries a strict content security policy (cspFor).
// - The shell proves each answer comes from its own core: it sends a fresh nonce, and core signs
//   the answer with the bootstrap token the shell gave it at spawn (uiProof). Another program that
//   took core's port while core was down can't sign, so the shell shows its own fallback page.
// - On the screens listener (#99) the same pages go to paired browsers on other devices, unsigned,
//   under a policy that names only the hub's private name (screensCsp); / opens the hub page and
//   /pair the pair page.
import { createHash, createHmac } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Hono } from 'hono'
import { isLoopbackHost } from './middleware/screens.ts'

/** apps/ui's build. In a bundle this is its copy under assets/ (scripts/bundle-core.ts). */
export const UI_DIR = fileURLToPath(new URL('../../../ui/dist/', import.meta.url))

/** The shell's nonce for one request, and core's proof for that answer. */
export const NONCE_HEADER = 'x-silas-nonce'
export const PROOF_HEADER = 'x-silas-proof'

const NONCE = /^[A-Za-z0-9_-]{16,128}$/

/** The types core serves; any other file is a 404. */
const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
}

/** Where Tauri's IPC fetches go on Windows (`convertFileSrc(cmd, 'ipc')`, no HTTPS scheme). */
export const SHELL_IPC = 'http://ipc.localhost'

/** Vite names these by their content, so they never change under the same name. */
const IMMUTABLE = 'public, max-age=31536000, immutable'

/**
 * The pages' content security policy: scripts, styles, fonts and images from the page's own
 * origin, and connections to it and to this core only. The shell's windows have the app's origin
 * and talk to core at 127.0.0.1:<port>; a browser that loaded the page from core has core's.
 * A page's own <style> blocks are allowed by their hashes and nothing else inline is, as when the
 * shell embedded the UI and Tauri gave those blocks nonces.
 * A page signed for the shell (`shell`) may also reach the shell's IPC (#1288): Tauri sends each
 * call as a fetch to its own protocol, which on Windows, the shell's only platform, is
 * http://ipc.localhost. Without it connect-src refuses the page's first call, Tauri logs the
 * refusal and falls back to postMessage. A browser never gets it: no shell answers there.
 */
export function cspFor(port: number, html = '', shell = false): string {
  const core = `127.0.0.1:${String(port)}`
  const ipc = shell ? ` ${SHELL_IPC}` : ''
  return policy(`connect-src 'self' http://${core} ws://${core}${ipc}`, html)
}

/**
 * The policy for a page on the screens listener (#99): connections to the page's own origin only,
 * and its event socket named outright (wss://, or ws:// for a loopback name in dev), since older
 * browsers don't count a socket to the same host as 'self'. Never 127.0.0.1, never the IPC.
 */
export function screensCsp(host: string, html = ''): string {
  const socket = isLoopbackHost(host) ? `ws://${host}` : `wss://${host}`
  return policy(`connect-src 'self' ${socket}`, html)
}

function policy(connect: string, html: string): string {
  // A browser hashes a block's text as parsed, and the HTML parser turns CRLF and lone CR into LF,
  // so a dist built with Windows line endings must be hashed the same way.
  const styles = [...html.matchAll(/<style(?:\s[^>]*)?>([\s\S]*?)<\/style>/gi)].map(
    (m) =>
      `'sha256-${createHash('sha256')
        .update((m[1] ?? '').replace(/\r\n?/g, '\n'))
        .digest('base64')}'`,
  )
  return [
    "default-src 'self'",
    "script-src 'self'",
    connect,
    // Object URLs are made by the page's own scripts from bytes it fetched under its token: a
    // glance slot's still and the doorbell portal's event clip (#464).
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    ["style-src 'self'", ...styles].join(' '),
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ')
}

/**
 * The file a request path names under `dir`, or null when it names no servable file: a folder,
 * a dotfile, an empty segment, a backslash, a drive or stream colon, or anything that would leave
 * `dir` once decoded.
 */
export function uiFile(dir: string, rawPath: string): string | null {
  let path: string
  try {
    path = decodeURIComponent(rawPath)
  } catch {
    return null
  }
  if (!path.startsWith('/') || /[\\:\0]/.test(path)) return null
  const parts = path.slice(1).split('/')
  if (parts.some((p) => p === '' || p.startsWith('.'))) return null
  if (!(extname(path).toLowerCase() in TYPES)) return null
  const root = resolve(dir)
  const file = resolve(root, ...parts)
  return file.startsWith(root + sep) ? file : null
}

/** What the shell checks an answer against (apps/desktop/src-tauri/src/core_api.rs, ui_file). */
export interface Signed {
  nonce: string
  /** The path as it was asked for, before decoding. */
  path: string
  status: number
  contentType: string
  cacheControl: string
  /** Empty when the answer has none. */
  csp: string
  body: Uint8Array
}

/** HMAC-SHA256 with the bootstrap token over everything the shell passes on, in hex. */
export function uiProof(key: string, s: Signed): string {
  const head = [
    'silas-ui/1',
    s.nonce,
    s.path,
    String(s.status),
    s.contentType,
    s.cacheControl,
    s.csp,
    '',
  ].join('\n')
  return createHmac('sha256', key).update(head).update(s.body).digest('hex')
}

export interface UiOptions {
  /** The built UI; UI_DIR unless a test says otherwise. */
  dir: string
  /** The bound port, for the content security policy. */
  port: () => number
  /** The bootstrap token, which signs answers for the shell; null when no shell started core. */
  key: string | null
  /**
   * The screens listener's private name (#99): pages go to paired browsers, never signed, under
   * screensCsp; / opens the hub page and /pair the pair page.
   */
  screensHost?: string
}

/** The screens listener's short paths (#99). */
const SCREEN_PATHS: Readonly<Record<string, string>> = { '/pair': '/pair.html' }

/** Serves the UI for every GET or HEAD outside /v1. Mount it after the API. */
export function serveUi(app: Hono, opts: UiOptions): void {
  const host = opts.screensHost
  app.on(['GET', 'HEAD'], '*', async (c) => {
    // The raw path, as the shell signs it; c.req.path is decoded.
    let path = new URL(c.req.url).pathname
    if (path === '/v1' || path.startsWith('/v1/')) return c.notFound()
    if (host !== undefined) {
      if (path === '/') return c.redirect('/hub.html', 302)
      path = SCREEN_PATHS[path] ?? path
    }
    const file = uiFile(opts.dir, path)
    const found = file === null ? null : await readUiFile(file)
    const nonce = c.req.header(NONCE_HEADER)
    // Signed answers go to the shell's windows only (core_api.rs, ui_file); never on screens.
    const key = host === undefined ? opts.key : null
    const signed = key !== null && nonce !== undefined && NONCE.test(nonce)
    let status: 200 | 404 = 404
    let body: Uint8Array = new TextEncoder().encode('{"error":"not_found"}')
    let contentType = 'application/json'
    let cacheControl = 'no-cache'
    let csp = ''
    if (found !== null && file !== null) {
      status = 200
      body = found
      const ext = extname(file).toLowerCase()
      contentType = TYPES[ext] ?? 'application/octet-stream'
      if (path.startsWith('/assets/')) cacheControl = IMMUTABLE
      if (ext === '.html') {
        const html = new TextDecoder().decode(found)
        csp = host === undefined ? cspFor(opts.port(), html, signed) : screensCsp(host, html)
      }
    }
    const headers: Record<string, string> = {
      'content-type': contentType,
      'cache-control': cacheControl,
      'x-content-type-options': 'nosniff',
    }
    // On screens, no address goes on to another site (#99).
    if (host !== undefined) headers['referrer-policy'] = 'no-referrer'
    // Only headers the proof covers (or that the shell sets itself, as nosniff): anything else
    // would be dropped by the shell, or passed on unchecked.
    if (csp !== '') headers['content-security-policy'] = csp
    // A HEAD answer has the GET answer's headers and no body; the proof covers what is sent.
    const sent = c.req.method === 'HEAD' ? new Uint8Array() : new Uint8Array(body)
    if (signed) {
      headers[PROOF_HEADER] = uiProof(key, {
        nonce,
        path,
        status,
        contentType,
        cacheControl,
        csp,
        body: sent,
      })
    }
    return c.body(sent, status, headers)
  })
}

async function readUiFile(file: string): Promise<Uint8Array | null> {
  try {
    if (!(await stat(file)).isFile()) return null
    return await readFile(file)
  } catch {
    return null
  }
}
