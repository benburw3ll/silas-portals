// POST /v1/pair (#75): a screen trades a one-time code for its device token. On the screens
// listener only, with no token, behind the global throttle (auth/pairing.ts).
//   { "code": "ABCD-EFGH", "client": "browser" | "shell" }
// 200: { device: { id, name }, scopes, expiresAt } and, for a shell, `token` (it keeps it in the
// OS key store, #76); a browser gets the token as the device cookie instead, never in the body.
// 401 invalid_code for a code that is wrong, used or expired; 429 too_many_attempts.
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import type { PairingCodes, Throttle } from '../../auth/pairing.ts'
import type { TokenRegistry } from '../../auth/tokens.ts'
import type { Logger } from '../../log.ts'
import { deviceCookie } from '../middleware/screens.ts'

/** A code and a word: a kilobyte is plenty, for a caller with no token. */
export const MAX_PAIR_BODY = 1024

const PairBody = z.object({
  code: z.string().min(1).max(32),
  client: z.enum(['browser', 'shell']),
})

export function pairRoutes(deps: {
  pairing: PairingCodes
  tokens: TokenRegistry
  throttle: Throttle
  log: Logger
  now: () => Date
}): Hono {
  const r = new Hono()
  r.post(
    '/',
    bodyLimit({ maxSize: MAX_PAIR_BODY, onError: (c) => c.json({ error: 'too_large' }, 413) }),
    async (c) => {
      if (!deps.throttle.hit()) {
        return c.json(
          { error: 'too_many_attempts', message: 'Too many tries. Wait a minute, then try again.' },
          429,
        )
      }
      const parsed = PairBody.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) return c.json({ error: 'invalid_request' }, 400)
      const device = deps.pairing.redeem(parsed.data.code, deps.tokens)
      if (device === null) {
        return c.json(
          {
            error: 'invalid_code',
            message: 'That code is wrong, used or expired. Make a new one on the hub.',
          },
          401,
        )
      }
      // Its id and name only: never the code or the token.
      deps.log.info({ device: device.id, client: parsed.data.client }, 'device paired')
      const answer = {
        device: { id: device.id, name: device.name },
        scopes: device.scopes,
        expiresAt: device.expiresAt,
      }
      if (parsed.data.client === 'shell') return c.json({ ...answer, token: device.token })
      c.header('set-cookie', deviceCookie(device.token, device.expiresAt ?? '', deps.now()))
      return c.json(answer)
    },
  )
  return r
}
