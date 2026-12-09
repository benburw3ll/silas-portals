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
  // The Mac app's web view on the hub's pages says it is a screen (#99); the Windows shell never
  // sends it.
  screen: z.boolean().optional(),
})

export interface Boot {
  coreUrl: string
  /** Null on a paired browser: the device cookie stands in for it (#99). */
  token: string | null
  apiVersion: number
  /**
   * The page is a screen's, not the hub machine's (#99): a paired browser (no token), or a window
   * whose injected boot says `screen: true` (the Mac app, with a child of its device's token). A
   * screen never holds admin, so it shows the portals and leaves settings to the hub.
   */
  screen: boolean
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
  const { coreUrl, token, apiVersion } = boot.data
  return { coreUrl, token, apiVersion, screen: boot.data.screen === true }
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
  return { coreUrl: location.origin, token: null, apiVersion: who.data.apiVersion, screen: true }
}

/** Whether core no longer knows this screen (#99): its device was revoked or ended. */
export async function unpaired(boot: Boot): Promise<boolean> {
  try {
    const res = await fetch(`${boot.coreUrl}/v1/auth/whoami`, {
      credentials: 'same-origin',
      headers: authHeaders(boot),
    })
    return res.status === 401
  } catch {
    // The hub is out of reach, which isn't being unpaired: the socket keeps trying.
    return false
  }
}

export const clientFor = (boot: Boot, plugin: string | null): CoreClient =>
  new CoreClient({ baseUrl: boot.coreUrl, token: boot.token, plugin })

/** The headers a plain fetch to core needs: the window's token, or none on a paired browser. */
export const authHeaders = (boot: Boot): Record<string, string> =>
  boot.token === null ? {} : { authorization: `Bearer ${boot.token}` }
