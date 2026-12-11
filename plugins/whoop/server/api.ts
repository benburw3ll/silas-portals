// Talking to WHOOP: its OAuth token endpoint and the developer API v2, as v0.1's whoop-lib.ps1
// does (WRefresh, WSaveTokens, WhoopGet). The tokens and the client settings are the plugin's
// own secrets (ADR-0016): `tokens` rotates on every refresh, so it goes through
// ctx.secrets.rotate().
// Errors carry an HTTP status and a short message, never a token or a response body.
import type { PluginContext } from '@silas/sdk'
import { z } from 'zod'

export const API = 'https://api.prod.whoop.com/developer'
export const TOKEN_URL = 'https://api.prod.whoop.com/oauth/oauth2/token'
export const AUTH_URL = 'https://api.prod.whoop.com/oauth/oauth2/auth'
export const CALLBACK_PORT = 8767
export const REDIRECT_URI = `http://localhost:${String(CALLBACK_PORT)}/callback`
/** v0.1's scopes, so a sign-in here grants what v0.1's did. */
export const SCOPE =
  'read:recovery read:cycles read:sleep read:workout read:profile read:body_measurement offline'
/** Each request's time limit, as v0.1's -TimeoutSec 30. */
const REQUEST_MS = 30_000
/** Refresh when the access token has less than this left, as v0.1 does. */
const EARLY_MS = 5 * 60_000

/** The plugin's secrets: names within the plugin (stored as "whoop.client", "whoop.tokens"). */
export const CLIENT_SECRET = 'client'
export const TOKENS_SECRET = 'tokens'

/** v0.1's secrets\whoop-config.json, without its redirect URI (always REDIRECT_URI here). */
export const Client = z.object({ client_id: z.string().min(1), client_secret: z.string().min(1) })
export type Client = z.infer<typeof Client>

/** The tokens, in v0.1's secrets\whoop-tokens.json shape, field for field. */
export const Tokens = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().nullish(),
  expires_at: z.string(),
  scope: z.string().nullish(),
  saved_at: z.string().nullish(),
})
export type Tokens = z.infer<typeof Tokens>

const TokenReply = z.looseObject({
  access_token: z.string().min(1),
  refresh_token: z.string().nullish(),
  expires_in: z.coerce.number(),
  scope: z.string().nullish(),
})

/**
 * A WHOOP request that failed. `reauth` means only a new sign-in will fix it: no refresh token,
 * or the token endpoint answering invalid_grant or a 400 (as v0.1 does). A data request that
 * fails, a 400 included, isn't one (#206): the sign-in still holds.
 */
export class WhoopError extends Error {
  override name = 'WhoopError'
  readonly status: number
  readonly reauth: boolean
  constructor(message: string, opts: { status?: number; reauth?: boolean } = {}) {
    super(message)
    this.status = opts.status ?? 0
    this.reauth = opts.reauth ?? false
  }
}

export type Fetch = typeof fetch

/**
 * A stored secret, or null when there's none or it can't be read: a corrupt one is "not set up",
 * never a SyntaxError, whose message would carry the secret's first characters.
 */
const parseJson = <T extends z.ZodType>(schema: T, raw: string | null): z.infer<T> | null => {
  if (raw === null) return null
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return null
  }
  const r = schema.safeParse(json)
  return r.success ? r.data : null
}

export async function readClient(ctx: PluginContext): Promise<Client | null> {
  return parseJson(Client, await ctx.secrets.get(CLIENT_SECRET))
}

export async function readTokens(ctx: PluginContext): Promise<Tokens | null> {
  return parseJson(Tokens, await ctx.secrets.get(TOKENS_SECRET))
}

/** WSaveTokens: keeps the old refresh token when WHOOP sends none. */
function saved(reply: z.infer<typeof TokenReply>, old: Tokens | null, now: Date): Tokens {
  return {
    access_token: reply.access_token,
    refresh_token: reply.refresh_token ?? old?.refresh_token ?? null,
    expires_at: new Date(now.getTime() + reply.expires_in * 1000).toISOString(),
    scope: reply.scope ?? null,
    saved_at: now.toISOString(),
  }
}

const signalFor = (ctx: PluginContext) =>
  AbortSignal.any([ctx.signal, AbortSignal.timeout(REQUEST_MS)])

/** POSTs to the token endpoint; invalid_grant and 400s mean a new sign-in is needed. */
async function tokenRequest(
  ctx: PluginContext,
  http: Fetch,
  form: Record<string, string>,
): Promise<z.infer<typeof TokenReply>> {
  const res = await http(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
    signal: signalFor(ctx),
  })
  const body = await res.text()
  if (!res.ok) {
    const grant = body.includes('invalid_grant')
    throw new WhoopError(
      `WHOOP refused the token request (${String(res.status)}${grant ? ', invalid_grant' : ''})`,
      { status: res.status, reauth: grant || res.status === 400 },
    )
  }
  // A 200 that isn't JSON (a proxy's page, say) is a reply without a token, never a SyntaxError
  // that carries the body.
  let json: unknown = null
  try {
    json = JSON.parse(body)
  } catch {
    // Read as no reply below.
  }
  const reply = TokenReply.safeParse(json)
  if (!reply.success) throw new WhoopError('WHOOP sent a token reply without an access token')
  return reply.data
}

/** The code from a sign-in, exchanged for tokens and stored. */
export async function exchangeCode(
  ctx: PluginContext,
  http: Fetch,
  client: Client,
  code: string,
): Promise<void> {
  const reply = await tokenRequest(ctx, http, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT_URI,
    client_id: client.client_id,
    client_secret: client.client_secret,
  })
  // Without a refresh token the sign-in can't last past the hour (the `offline` scope wasn't
  // granted): say so, and keep whatever was stored, instead of "connected" and the connect step.
  if (reply.refresh_token == null || reply.refresh_token === '') {
    throw new WhoopError('WHOOP sent no refresh token. Try again.')
  }
  // Through rotate, in turn with refreshes: a refresh of the old tokens that was out when the
  // sign-in came would otherwise write them over the new ones when it lands.
  const tokens = JSON.stringify(saved(reply, null, ctx.now()))
  await ctx.secrets.rotate(TOKENS_SECRET, () => Promise.resolve(tokens))
  ctx.log.info({}, 'WHOOP sign-in stored')
}

/**
 * WRefresh, through ctx.secrets.rotate so no two refreshes overlap. Unless `force` (after a 401),
 * a token another refresh has just renewed is kept as it is.
 */
async function refreshTokens(ctx: PluginContext, http: Fetch, force: boolean): Promise<Tokens> {
  const raw = await ctx.secrets.rotate(TOKENS_SECRET, async (current) => {
    const old = parseJson(Tokens, current)
    if (old?.refresh_token === null || old?.refresh_token === undefined || old.refresh_token === '')
      throw new WhoopError('no refresh token', { reauth: true })
    if (!force && Date.parse(old.expires_at) - ctx.now().getTime() >= EARLY_MS) {
      return JSON.stringify(old)
    }
    const client = await readClient(ctx)
    if (client === null) {
      throw new WhoopError(
        "WHOOP's client ID and secret aren't stored (cli secrets set whoop.client)",
      )
    }
    const reply = await tokenRequest(ctx, http, {
      grant_type: 'refresh_token',
      refresh_token: old.refresh_token,
      client_id: client.client_id,
      client_secret: client.client_secret,
      scope: 'offline',
    })
    ctx.log.info({ newRefreshToken: reply.refresh_token != null }, 'WHOOP token refreshed')
    return JSON.stringify(saved(reply, old, ctx.now()))
  })
  return Tokens.parse(JSON.parse(raw))
}

/**
 * A GET on the API with a token that is refreshed when it's about to expire, and once more after
 * a 401 (WhoopGet). Returns the parsed JSON.
 */
export function apiGetter(ctx: PluginContext, http: Fetch, tokens: Tokens) {
  let current = tokens
  let refreshed = false
  const call = (path: string) =>
    http(`${API}${path}`, {
      headers: { authorization: `Bearer ${current.access_token}` },
      signal: signalFor(ctx),
    })
  return {
    /** Refreshes first if the token expires within 5 minutes (WFetch). */
    async ready(): Promise<void> {
      if (Date.parse(current.expires_at) - ctx.now().getTime() < EARLY_MS) {
        current = await refreshTokens(ctx, http, false)
        refreshed = true
      }
    },
    async get(path: string): Promise<unknown> {
      let res = await call(path)
      if (res.status === 401 && !refreshed) {
        current = await refreshTokens(ctx, http, true)
        refreshed = true
        res = await call(path)
      }
      if (!res.ok) {
        const where = path.split('?')[0] ?? path
        throw new WhoopError(`WHOOP answered ${String(res.status)} for ${where}`, {
          status: res.status,
          reauth: false,
        })
      }
      return await res.json()
    },
  }
}
