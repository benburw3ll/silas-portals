import { Hono, type Context } from 'hono'
import { getCookie } from 'hono/cookie'
import { z } from 'zod'
import {
  ADMIN,
  deviceMayHold,
  hasScope,
  HUB_ONLY_SCOPES,
  RETIRED_SCOPES,
  Scope,
} from '../../auth/scopes.ts'
import { TokenError, type TokenInfo, type TokenRegistry } from '../../auth/tokens.ts'
import { API_VERSION } from '../../version.ts'
import type { AuthVariables } from '../middleware/auth.ts'
import { CLEARED_DEVICE_COOKIE, DEVICE_COOKIE, deviceCookie } from '../middleware/screens.ts'

const CreateToken = z.object({
  name: z.string().trim().min(1).max(64),
  scopes: z.array(Scope).min(1).max(32),
  /** Kept in memory only, so it ends with this core process: the shell's window tokens. */
  ephemeral: z.boolean().default(false),
})

/** What a device asks for a child (#75): stored, never ephemeral. */
const CreateChild = z.strictObject({
  name: z.string().trim().min(1).max(64),
  scopes: z.array(Scope).min(1).max(32),
})

type Ctx = Context<{ Variables: AuthVariables }>

/**
 * A child's scopes: each one the device's own scopes cover and a device may hold, never a hub-only
 * or retired one, nor `plugin:<core's or Silas's id>`.
 */
export const childMayHold = (device: readonly string[], scope: string): boolean =>
  !HUB_ONLY_SCOPES.includes(scope) &&
  !RETIRED_SCOPES.includes(scope) &&
  deviceMayHold(scope) &&
  hasScope(device, scope)

/**
 * /v1/auth: who am I; an admin creates, lists and revokes any token; a paired device (#75) mints,
 * lists and revokes its own children. A child mints nothing. A paired browser asks whoami as each
 * page opens, and its cookie's end moves along with the token's there (ADR-0100).
 */
export function authRoutes(
  registry: TokenRegistry,
  now: () => Date = () => new Date(),
): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()

  r.get('/whoami', (c) => {
    const { id, name, scopes, ephemeral, kind, expiresAt } = c.get('auth')
    const device = registry.deviceOf(c.get('auth'))
    const cookie = c.get('via') === 'cookie' ? getCookie(c, DEVICE_COOKIE) : undefined
    if (cookie !== undefined && kind === 'device' && typeof device?.expiresAt === 'string') {
      c.header('set-cookie', deviceCookie(cookie, device.expiresAt, now()))
    }
    return c.json({
      id,
      name,
      scopes,
      ephemeral,
      kind,
      device: device === null ? null : { id: device.id, name: device.name },
      expiresAt: device?.expiresAt ?? expiresAt,
      apiVersion: API_VERSION,
    })
  })

  // Admin: every token. A device: its own children. Anyone else: 403.
  const who = (c: Ctx): 'admin' | TokenInfo | null => {
    const auth = c.get('auth')
    if (hasScope(auth.scopes, ADMIN)) return 'admin'
    return auth.kind === 'device' ? auth : null
  }
  const refuse = (c: Ctx) => c.json({ error: 'forbidden', scope: ADMIN }, 403)

  r.get('/tokens', (c) => {
    const caller = who(c)
    if (caller === null) return refuse(c)
    return c.json({ tokens: caller === 'admin' ? registry.list() : registry.childrenOf(caller.id) })
  })

  r.post('/tokens', async (c) => {
    const caller = who(c)
    if (caller === null) return refuse(c)
    const body: unknown = await c.req.json().catch(() => null)
    if (caller !== 'admin') {
      // A browser holds its device token only as an HttpOnly cookie: a script there must not turn
      // it into a token it can read and carry away (#75). Children are for the apps (#76).
      if (c.get('via') === 'cookie') {
        return c.json({ error: 'forbidden', message: 'A paired browser makes no tokens.' }, 403)
      }
      const parsed = CreateChild.safeParse(body)
      if (!parsed.success) {
        return c.json({ error: 'invalid_request', issues: parsed.error.issues }, 400)
      }
      const { name, scopes } = parsed.data
      const wider = scopes.filter((s) => !childMayHold(caller.scopes, s))
      if (wider.length > 0) return c.json({ error: 'forbidden', scopes: wider }, 403)
      try {
        // The token appears in this one response and nowhere else.
        return c.json(await registry.createChild(caller, name, scopes), 201)
      } catch (err) {
        if (err instanceof TokenError)
          return c.json({ error: 'too_many', message: err.message }, 409)
        throw err
      }
    }
    const parsed = CreateToken.safeParse(body)
    if (!parsed.success)
      return c.json({ error: 'invalid_request', issues: parsed.error.issues }, 400)
    // The token appears in this one response and nowhere else.
    const { name, scopes, ephemeral } = parsed.data
    const created = ephemeral
      ? registry.createEphemeral(name, scopes)
      : await registry.create(name, scopes)
    return c.json(created, 201)
  })

  // A screen ends its own token (#75): the Mac app's Unpair (no page offers it to a browser yet). A
  // device's takes its children and their sockets with it, as the hub's revoke does; an answer to
  // the cookie also clears it. Other kinds end theirs on the hub, by id.
  r.delete('/tokens/self', async (c) => {
    const auth = c.get('auth')
    if (auth.kind !== 'device' && auth.kind !== 'child') return refuse(c)
    await registry.revoke(auth.id)
    if (c.get('via') === 'cookie') c.header('set-cookie', CLEARED_DEVICE_COOKIE)
    return c.body(null, 204)
  })

  r.delete('/tokens/:id', async (c) => {
    const caller = who(c)
    if (caller === null) return refuse(c)
    const id = c.req.param('id')
    // A device revokes only its own children; any other id is "not found" to it.
    if (caller !== 'admin' && registry.byId(id)?.parentId !== caller.id) {
      return c.json({ error: 'not_found' }, 404)
    }
    return (await registry.revoke(id)) ? c.body(null, 204) : c.json({ error: 'not_found' }, 404)
  })

  return r
}
