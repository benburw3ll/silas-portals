// Gmail, read-only (ADR-0047): the owner's own Google OAuth client and its tokens are the
// portal's secrets (ADR-0016), the sign-in comes back on a fixed loopback port, and the tokens
// rotate through ctx.secrets.rotate(), as WHOOP's do. The scope is gmail.readonly: the portal can
// read mail, never send, change or delete it, and it only ever searches for Amazon's senders.
// Errors carry an HTTP status and a short message, never a token, a body or an email's words.
import { createHash, randomBytes } from 'node:crypto'
import type { PluginContext } from '@silas/sdk'
import { z } from 'zod'

export const API = 'https://gmail.googleapis.com/gmail/v1/users/me'
export const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
export const TOKEN_URL = 'https://oauth2.googleapis.com/token'
export const CALLBACK_PORT = 8768
/** A desktop client's loopback redirect: Google takes any port on 127.0.0.1 unregistered. */
export const REDIRECT_URI = `http://127.0.0.1:${String(CALLBACK_PORT)}/`
export const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly'
/** Each request's time limit. */
const REQUEST_MS = 30_000
/** Refresh when the access token has less than this left. */
const EARLY_MS = 5 * 60_000

/** The portal's secrets (stored as "amazon.gmail-client", "amazon.gmail-tokens"). */
export const CLIENT_SECRET = 'gmail-client'
export const TOKENS_SECRET = 'gmail-tokens'

const ClientFields = z.object({ client_id: z.string().min(1), client_secret: z.string().min(1) })
/** The client, as Google's downloaded JSON ({ "installed": {...} }) or just its two fields. */
export const Client = z.union([
  z.object({ installed: ClientFields }).transform((c) => c.installed),
  ClientFields,
])
export type Client = z.output<typeof Client>

export const Tokens = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().nullish(),
  expires_at: z.string(),
  saved_at: z.string().nullish(),
})
export type Tokens = z.infer<typeof Tokens>

const TokenReply = z.looseObject({
  access_token: z.string().min(1),
  refresh_token: z.string().nullish(),
  expires_in: z.coerce.number(),
})

/**
 * A Gmail request that failed. `reauth` means only a new sign-in will fix it: no refresh token,
 * or Google answering invalid_grant (a revoked grant, or a client still in Testing, whose grants
 * end after 7 days).
 */
export class GmailError extends Error {
  override name = 'GmailError'
  readonly status: number
  readonly reauth: boolean
  constructor(message: string, opts: { status?: number; reauth?: boolean } = {}) {
    super(message)
    this.status = opts.status ?? 0
    this.reauth = opts.reauth ?? false
  }
}

export type Fetch = typeof fetch

const parseJson = <T extends z.ZodType>(schema: T, raw: string | null): z.output<T> | null => {
  if (raw === null) return null
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  const r = schema.safeParse(value)
  return r.success ? r.data : null
}

export const readClient = async (ctx: PluginContext): Promise<Client | null> =>
  parseJson(Client, await ctx.secrets.get(CLIENT_SECRET))

export const readTokens = async (ctx: PluginContext): Promise<Tokens | null> =>
  parseJson(Tokens, await ctx.secrets.get(TOKENS_SECRET))

/** A PKCE pair for one sign-in: the verifier stays in core, the challenge goes to Google. */
export const pkce = (): { verifier: string; challenge: string } => {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

/** Google's sign-in page for read-only Gmail, asking for a refresh token every time. */
export const signInUrl = (client: Client, state: string, challenge: string): string => {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: client.client_id,
    redirect_uri: REDIRECT_URI,
    scope: SCOPE,
    state,
    access_type: 'offline',
    prompt: 'consent',
    code_challenge: challenge,
    code_challenge_method: 'S256',
  })
  return `${AUTH_URL}?${q.toString()}`
}

const saved = (reply: z.infer<typeof TokenReply>, old: Tokens | null, now: Date): Tokens => ({
  access_token: reply.access_token,
  refresh_token: reply.refresh_token ?? old?.refresh_token ?? null,
  expires_at: new Date(now.getTime() + reply.expires_in * 1000).toISOString(),
  saved_at: now.toISOString(),
})

const signalFor = (ctx: PluginContext) =>
  AbortSignal.any([ctx.signal, AbortSignal.timeout(REQUEST_MS)])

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
    throw new GmailError(
      `Google refused the token request (${String(res.status)}${grant ? ', invalid_grant' : ''})`,
      { status: res.status, reauth: grant },
    )
  }
  const reply = parseJson(TokenReply, body)
  if (reply === null) throw new GmailError('Google sent a token reply without an access token')
  return reply
}

/** The code from a sign-in, exchanged for tokens and stored. */
export async function exchangeCode(
  ctx: PluginContext,
  http: Fetch,
  client: Client,
  code: string,
  verifier: string,
): Promise<void> {
  const reply = await tokenRequest(ctx, http, {
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    redirect_uri: REDIRECT_URI,
    client_id: client.client_id,
    client_secret: client.client_secret,
  })
  if (reply.refresh_token == null) {
    throw new GmailError('Google sent no refresh token. Sign in again.', { reauth: true })
  }
  await ctx.secrets.set(TOKENS_SECRET, JSON.stringify(saved(reply, null, ctx.now())))
  ctx.log.info({}, 'Gmail sign-in stored')
}

/** Refreshes through ctx.secrets.rotate; unless `force`, a token with time left is kept. */
async function refreshTokens(ctx: PluginContext, http: Fetch, force: boolean): Promise<Tokens> {
  const raw = await ctx.secrets.rotate(TOKENS_SECRET, async (current) => {
    const old = parseJson(Tokens, current)
    if (old?.refresh_token == null || old.refresh_token === '') {
      throw new GmailError('no refresh token', { reauth: true })
    }
    if (!force && Date.parse(old.expires_at) - ctx.now().getTime() >= EARLY_MS) {
      return JSON.stringify(old)
    }
    const client = await readClient(ctx)
    if (client === null) {
      throw new GmailError("The Gmail client isn't stored (cli secrets set amazon.gmail-client)")
    }
    const reply = await tokenRequest(ctx, http, {
      grant_type: 'refresh_token',
      refresh_token: old.refresh_token,
      client_id: client.client_id,
      client_secret: client.client_secret,
    })
    return JSON.stringify(saved(reply, old, ctx.now()))
  })
  return Tokens.parse(JSON.parse(raw))
}

// --- Messages -----------------------------------------------------------------------------------

const Header = z.object({ name: z.string(), value: z.string() })

interface Part {
  mimeType?: string | undefined
  headers?: z.infer<typeof Header>[] | undefined
  body?: { data?: string | undefined } | undefined
  parts?: Part[] | undefined
}

const PartSchema: z.ZodType<Part> = z.lazy(() =>
  z.looseObject({
    mimeType: z.string().optional(),
    headers: z.array(Header).optional(),
    body: z.looseObject({ data: z.string().optional() }).optional(),
    parts: z.array(PartSchema).optional(),
  }),
)

const ListReply = z.looseObject({
  messages: z.array(z.looseObject({ id: z.string() })).optional(),
  nextPageToken: z.string().optional(),
})

const MessageReply = z.looseObject({
  id: z.string(),
  internalDate: z.coerce.number(),
  payload: PartSchema,
})

/** One message, as the parser and the sender check need it. */
export interface GmailMessage {
  id: string
  receivedAt: Date
  from: string
  subject: string
  /** Every Authentication-Results header, topmost first. */
  authResults: string[]
  html: string | null
}

const headerValues = (part: Part, name: string): string[] =>
  (part.headers ?? []).filter((h) => h.name.toLowerCase() === name).map((h) => h.value)

/** The first text/html part's text, decoded from base64url in its own charset. */
const htmlOf = (part: Part): string | null => {
  if (part.mimeType?.toLowerCase() === 'text/html' && part.body?.data !== undefined) {
    const type = headerValues(part, 'content-type')[0] ?? ''
    const charset = /charset="?([\w-]+)/i.exec(type)?.[1] ?? 'utf-8'
    const bytes = Buffer.from(part.body.data, 'base64url')
    try {
      return new TextDecoder(charset).decode(bytes)
    } catch {
      return new TextDecoder('utf-8').decode(bytes)
    }
  }
  for (const p of part.parts ?? []) {
    const html = htmlOf(p)
    if (html !== null) return html
  }
  return null
}

/** Reads Gmail with a token refreshed when it's about to expire, and once more after a 401. */
export function gmail(ctx: PluginContext, http: Fetch, tokens: Tokens) {
  let current = tokens
  let refreshed = false
  const call = (path: string) =>
    http(`${API}${path}`, {
      headers: { authorization: `Bearer ${current.access_token}` },
      signal: signalFor(ctx),
    })
  const get = async (path: string): Promise<unknown> => {
    if (!refreshed && Date.parse(current.expires_at) - ctx.now().getTime() < EARLY_MS) {
      current = await refreshTokens(ctx, http, false)
      refreshed = true
    }
    let res = await call(path)
    if (res.status === 401 && !refreshed) {
      current = await refreshTokens(ctx, http, true)
      refreshed = true
      res = await call(path)
    }
    if (!res.ok) {
      const where = path.split('?')[0] ?? path
      throw new GmailError(`Gmail answered ${String(res.status)} for ${where}`, {
        status: res.status,
      })
    }
    return await res.json()
  }
  return {
    /** The ids of the messages matching a Gmail search, newest first, at most `max`. */
    async search(q: string, max: number): Promise<string[]> {
      const ids: string[] = []
      let page: string | undefined
      do {
        const params = new URLSearchParams({ q, maxResults: String(Math.min(500, max)) })
        if (page !== undefined) params.set('pageToken', page)
        const reply = ListReply.parse(await get(`/messages?${params.toString()}`))
        ids.push(...(reply.messages ?? []).map((m) => m.id))
        page = reply.nextPageToken
      } while (page !== undefined && ids.length < max)
      return ids.slice(0, max)
    },
    async message(id: string): Promise<GmailMessage> {
      const reply = MessageReply.parse(await get(`/messages/${encodeURIComponent(id)}?format=full`))
      const p = reply.payload
      return {
        id: reply.id,
        receivedAt: new Date(reply.internalDate),
        from: headerValues(p, 'from')[0] ?? '',
        subject: headerValues(p, 'subject')[0] ?? '',
        authResults: headerValues(p, 'authentication-results'),
        html: htmlOf(p),
      }
    },
  }
}
