// A one-time OAuth callback on a fixed loopback port (ADR-0016), for sign-ins whose redirect
// URI has to be registered with the provider, like WHOOP's http://localhost:8767/callback.
// Core listens on 127.0.0.1 and ::1 only while one sign-in waits, makes the OAuth `state` and
// checks it, opens the sign-in page in the owner's browser, and shows a "you can close this
// tab" page when the provider sends the browser back.

/** Ports no plugin may declare: v0.1's Ring server (8765) and hub (8766). */
export const RESERVED_PORTS: ReadonlySet<number> = new Set([8765, 8766])

/** How long a sign-in waits at most, and by default: 10 minutes. */
export const MAX_LOOPBACK_WAIT_MS = 10 * 60_000

export interface LoopbackRequest {
  /** One of the ports the plugin's manifest declares in `callbackPorts`. */
  port: number
  /** The callback's path, such as "/callback". Requests for any other path get a 404. */
  path: string
  /** The provider's sign-in page (https only), given the `state` core made for this wait. */
  url: (state: string) => string
  /** At most MAX_LOOPBACK_WAIT_MS, which is also the default. */
  timeoutMs?: number
  /**
   * Runs once, on the first callback whose `state` matches, with its query (an `error` from
   * the provider included). What it returns is shown on the page and resolves `receive`.
   */
  handle: (query: URLSearchParams) => Promise<LoopbackResult>
}

export interface LoopbackResult {
  ok: boolean
  /** Shown on the page, as text: "WHOOP is connected", or what went wrong. */
  message: string
}

export interface PluginLoopback {
  /**
   * Opens the sign-in page and waits for its callback. Rejects with an ActionError when the
   * port is taken or another sign-in already waits on it (409), when nobody signs in in time
   * (409 "timeout"), and in shadow mode (409 "read_only"); and with the plugin's own error if
   * `handle` throws.
   */
  receive(request: LoopbackRequest): Promise<LoopbackResult>
}
