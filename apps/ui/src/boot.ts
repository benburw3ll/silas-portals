// How a window finds core. The shell injects window.__WB__ with an init script before any page
// script runs, so the token is never in a URL or the HTML (ADR-0005); in dev, the Vite server
// answers /__wb/boot?page=<path and hash> instead. Each window's token covers only what that
// window may do.
import { CoreClient } from '@silas/sdk/client'
import { z } from 'zod'

/** The core API this UI was built for; core.json and /v1/health report core's. */
export const UI_API_VERSION = 1

const Boot = z.object({
  coreUrl: z.url(),
  token: z.string().min(1),
  apiVersion: z.int(),
})
export type Boot = z.infer<typeof Boot>

export class BootError extends Error {
  override name = 'BootError'
}

declare global {
  interface Window {
    __WB__?: unknown
  }
}

export async function readBoot(): Promise<Boot> {
  let raw = window.__WB__
  if (raw === undefined && import.meta.env.DEV) {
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
  if (raw === undefined) throw new BootError('Open this page from the Silas Portals app.')
  const boot = Boot.safeParse(raw)
  if (!boot.success) throw new BootError('The app gave this window an unreadable configuration.')
  if (boot.data.apiVersion !== UI_API_VERSION) {
    throw new BootError(
      `Core speaks API version ${String(boot.data.apiVersion)}, but this window needs ${String(UI_API_VERSION)}. Update Silas Portals.`,
    )
  }
  return boot.data
}

export const clientFor = (boot: Boot, plugin: string | null): CoreClient =>
  new CoreClient({ baseUrl: boot.coreUrl, token: boot.token, plugin })
