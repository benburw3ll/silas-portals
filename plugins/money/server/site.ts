// The one outside service: the owner's own money site, at the address and with the token stored
// as the secret `money.connection` (ADR-0096). Two calls, both to one fixed path: add an amount
// and take back one that was added. The site can't be read from here: its answer is only checked
// for `ok`. Errors are kinds, never the address, the token or a word of the answer.
import type { PluginContext } from '@silas/sdk'
import { z } from 'zod'

export type Fetch = typeof fetch

/** The secret's short name: stored as "money.connection". */
export const CONNECTION_SECRET = 'connection'
/** The set-up step, its command in backticks: the hub's set-up band shows it in the code face. */
export const SETUP_STEP = 'Store the money site’s connection: `cli secrets set money.connection`'
/** Where the site takes cash in. */
export const PATH = '/api/cash-in'
const CALL_MS = 10_000

/** The stored JSON: the site's address, and a Cloudflare Access service token for it. */
const Connection = z.object({
  url: z.url({ protocol: /^https$/ }),
  clientId: z.string().min(1).max(200),
  clientSecret: z.string().min(1).max(400),
})
export type Connection = z.infer<typeof Connection>

/** The stored connection; null when there is none or it isn't one. */
export async function connection(ctx: PluginContext): Promise<Connection | null> {
  const raw = await ctx.secrets.get(CONNECTION_SECRET)
  if (raw === null) return null
  try {
    return Connection.safeParse(JSON.parse(raw)).data ?? null
  } catch {
    return null
  }
}

/**
 * - `ok`: the site did it, or had already.
 * - `missing`: an undo of an entry the site doesn't have.
 * - `refused`: the site, or the sign-in in front of it, didn't take the token.
 * - `rejected`: it took the token but not the amount.
 * - `unreachable`: no answer in time, or a fault of its own. It may still have done it.
 */
export type Outcome = 'ok' | 'missing' | 'refused' | 'rejected' | 'unreachable'

async function call(
  ctx: PluginContext,
  http: Fetch,
  to: Connection,
  method: 'POST' | 'DELETE',
  body: object,
): Promise<Outcome> {
  let res: Response
  try {
    res = await http(new URL(PATH, to.url), {
      method,
      headers: {
        'content-type': 'application/json',
        'cf-access-client-id': to.clientId,
        'cf-access-client-secret': to.clientSecret,
      },
      body: JSON.stringify(body),
      // A refused token is sent to a sign-in page: never followed, so it goes nowhere else.
      redirect: 'manual',
      signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(CALL_MS)]),
    })
    if (res.ok) {
      const said: unknown = await res.json().catch(() => null)
      // A page instead of the answer is the sign-in in front of the site.
      return z.object({ ok: z.literal(true) }).safeParse(said).success ? 'ok' : 'refused'
    }
    await res.body?.cancel()
  } catch {
    return 'unreachable'
  }
  if (res.status === 404) return method === 'DELETE' ? 'missing' : 'unreachable'
  if (res.status === 400 || res.status === 422) return 'rejected'
  if (res.status < 400 || res.status === 401 || res.status === 403) return 'refused'
  return 'unreachable'
}

/** Adds an amount under its own id; the site takes a repeat of the same id as done. */
export const addOnSite = (
  ctx: PluginContext,
  http: Fetch,
  to: Connection,
  entry: { id: string; amount: number; date: string },
) => call(ctx, http, to, 'POST', entry)

/** Takes back an amount added under this id. */
export const undoOnSite = (ctx: PluginContext, http: Fetch, to: Connection, id: string) =>
  call(ctx, http, to, 'DELETE', { id })
