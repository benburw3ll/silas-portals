// /v1/devices (#75): the hub's Settings → Devices, admin only, so never from a screen (the screens
// listener refuses every admin token). GET lists the paired devices and the screens setting;
// POST /pair makes a one-time code; DELETE /:id revokes a device, its children with it.
// GET /setup says what the private network still misses, and POST /setup takes core's own step
// (#1515, ops/private-network.ts); neither takes anything from the request.
// The code is in this one answer and nowhere else; the link puts it in the fragment, never a query.
import { Hono } from 'hono'
import { z } from 'zod'
import { PairingError, type PairingCodes } from '../../auth/pairing.ts'
import { ADMIN, Scope } from '../../auth/scopes.ts'
import type { TokenRegistry } from '../../auth/tokens.ts'
import { SetupError, type PrivateNetwork } from '../../ops/private-network.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'
import { screensOrigin } from '../middleware/screens.ts'

/** The open screens listener's name and port, null while it is off. */
export type ScreensSetting = { host: string; port: number } | null

const PairRequest = z.object({
  name: z.string().min(1).max(64),
  scopes: z.array(Scope).min(1).max(32).optional(),
})

/** Where a code is traded: the pair page, with the code in the fragment. */
export const pairLink = (screens: ScreensSetting, code: string): string | null =>
  screens === null ? null : `${screensOrigin(screens.host)}/pair#${code}`

export function deviceRoutes(deps: {
  tokens: TokenRegistry
  pairing: PairingCodes
  /** Read at each request: the set-up opens the listener on a running core. */
  screens: () => ScreensSetting
  setup: Pick<PrivateNetwork, 'view' | 'setUp'>
}): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ADMIN))

  r.get('/', (c) => c.json({ devices: deps.tokens.devices(), screens: deps.screens() }))

  r.get('/setup', async (c) => c.json(await deps.setup.view()))

  r.post('/setup', async (c) => {
    try {
      return c.json(await deps.setup.setUp())
    } catch (err) {
      if (err instanceof SetupError) return c.json({ error: err.code, message: err.message }, 409)
      throw err
    }
  })

  r.post('/pair', async (c) => {
    const parsed = PairRequest.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json({ error: 'invalid_request', issues: parsed.error.issues }, 400)
    }
    try {
      const made = await deps.pairing.create(parsed.data.name, parsed.data.scopes)
      return c.json({ ...made, link: pairLink(deps.screens(), made.code) }, 201)
    } catch (err) {
      if (err instanceof PairingError) {
        return c.json({ error: 'invalid_request', message: err.message }, 400)
      }
      throw err
    }
  })

  r.delete('/:id', async (c) => {
    const device = deps.tokens.byId(c.req.param('id'))
    if (device?.kind !== 'device') return c.json({ error: 'not_found' }, 404)
    await deps.tokens.revoke(device.id)
    return c.body(null, 204)
  })

  return r
}
