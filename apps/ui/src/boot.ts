// How a window finds core. Three ways:
// - The shell injects window.__WB__ with an init script before any page script runs, so the token
//   is never in a URL or the HTML (ADR-0005). Each window's token covers only what it may do.
// - In dev, the Vite server answers /__wb/boot?page=<path and hash> instead.
// - Anywhere else the page was served by core's screens listener to a paired browser (#99): core
//   is the page's own origin, and the browser's device cookie, HttpOnly, goes with every request
//   on its own, so the page holds no token at all. GET /v1/auth/whoami checks it; a browser that
//   isn't paired goes to the pair page.
import { CoreClient } from '@silas/sdk/client'
import { z } from 'zod'

/** The core API this UI was built for; core.json and /v1/health report core's. */
export const UI_API_VERSION = 1

const Injected = z.object({
  coreUrl: z.url(),
  token: z.string().min(1),
  apiVersion: z.int(),
})

export interface Boot {
  coreUrl: string
  /** Null on a paired browser: the device cookie stands in for it (#99). */
  token: string | null
  apiVersion: number
}

const WhoAmI = z.object({ scopes: z.array(z.string()), apiVersion: z.int() })

export class BootError extends Error {
  override name = 'BootError'
}

declare global {
  interface Window {
    __WB__?: unknown
  }
}

export interface BootOptions {
  /** Vite's dev server answers the boot; import.meta.env.DEV unless a test says. */
  dev?: boolean
  /** Where an unpaired browser goes; location.replace unless a test says. */
  go?: (path: string) => void
}

export async function readBoot(opts: BootOptions = {}): Promise<Boot> {
  let raw = window.__WB__
  if (raw === undefined && (opts.dev ?? import.meta.env.DEV)) {
    // The page, so a widget page gets its portal's token as the shell gives it (#851).
    const res = await fetch(
      `/__wb/boot?page=${encodeURIComponent(location.pathname + location.hash)}`,
    )
    // An error page may not be JSON (a proxy's or Vite's own), and a body that isn't is an
    // unreadable configuration, never a SyntaxError.
    const body: unknown = await res.json().catch(() => null)
    if (!res.ok) {
      const why = (body as { error?: unknown } | null)?.error
      throw new BootError(typeof why === 'string' ? why : 'The dev server has no core to offer.')
    }
    raw = body
  }
  if (raw === undefined) {
    return screenBoot(
      opts.go ??
        ((path) => {
          location.replace(path)
        }),
    )
  }
  const boot = Injected.safeParse(raw)
  if (!boot.success) throw new BootError('The app gave this window an unreadable configuration.')
  checkVersion(boot.data.apiVersion)
  return boot.data
}

function checkVersion(apiVersion: number): void {
  if (apiVersion !== UI_API_VERSION) {
    throw new BootError(
      `Core speaks API version ${String(apiVersion)}, but this window needs ${String(UI_API_VERSION)}. Update Silas Portals.`,
    )
  }
}

/** A paired browser on core's screens listener (#99): its own origin, and its cookie. */
async function screenBoot(go: (path: string) => void): Promise<Boot> {
  let res: Response
  try {
    res = await fetch('/v1/auth/whoami', { credentials: 'same-origin' })
  } catch {
    throw new BootError("The hub isn't reachable. Is the private network on?")
  }
  if (res.status === 401) {
    go('/pair')
    // The page is on its way to the pair page: nothing more to show here.
    return new Promise<never>(() => undefined)
  }
  if (!res.ok) throw new BootError(`The hub refused this browser (${String(res.status)}).`)
  const who = WhoAmI.safeParse(await res.json().catch(() => null))
  if (!who.success) throw new BootError('The hub answered in a way this page can’t read.')
  checkVersion(who.data.apiVersion)
  return { coreUrl: location.origin, token: null, apiVersion: who.data.apiVersion }
}

export const clientFor = (boot: Boot, plugin: string | null): CoreClient =>
  new CoreClient({ baseUrl: boot.coreUrl, token: boot.token, plugin })

/** The headers a plain fetch to core needs: the window's token, or none on a paired browser. */
export const authHeaders = (boot: Boot): Record<string, string> =>
  boot.token === null ? {} : { authorization: `Bearer ${boot.token}` }
