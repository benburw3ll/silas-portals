import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { ADMIN } from '../../auth/scopes.ts'
import {
  CONSENT_CLASSES,
  CONSENT_DESTINATIONS,
  copyGrid,
  DEFAULT_GRID,
  type ConsentGrid,
} from '../../consent/grid.ts'
import {
  checkChange,
  ConsentError,
  type ConsentChange,
  type ConsentStore,
} from '../../consent/store.ts'
import type { Logger } from '../../log.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

/** One cell's change; `confirm` is the owner's yes to letting more go (#112). */
const Patch = z.strictObject({
  class: z.string(),
  destination: z.string(),
  allowed: z.boolean(),
  confirm: z.boolean().optional(),
})

/** What GET answers, and PATCH after a change: the hub draws its grid from it. */
const view = (grid: ConsentGrid) => ({
  classes: [...CONSENT_CLASSES],
  destinations: [...CONSENT_DESTINATIONS],
  grid: copyGrid(grid),
  defaults: copyGrid(DEFAULT_GRID),
})

const refused = (c: Context, err: ConsentError) =>
  c.json({ error: err.code, message: err.message }, 400)

/**
 * /v1/consent (admin only, #112): which class of data may go where. GET answers the classes, the
 * destinations, the grid and its defaults. PATCH changes one cell: turning one on needs
 * `confirm: true` (409 `confirm_needed` otherwise, and nothing changes); `secret` and a class or
 * destination that isn't one answer 400. Only the owner holds the admin scope, so no plugin,
 * widget or assistant token can loosen it.
 */
export function consentRoutes(
  store: ConsentStore,
  log: Logger,
): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ADMIN))

  r.get('/', (c) => c.json(view(store.grid())))

  r.patch('/', async (c) => {
    const body: unknown = await c.req.json().catch(() => null)
    const parsed = Patch.safeParse(body)
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_consent', message: 'Send class, destination and allowed.' },
        400,
      )
    }
    const { class: cls, destination, allowed, confirm } = parsed.data
    let change: ConsentChange
    try {
      change = checkChange(cls, destination, allowed)
    } catch (err) {
      if (err instanceof ConsentError) return refused(c, err)
      throw err
    }
    const was = store.grid()[change.class][change.destination]
    if (change.allowed && !was && confirm !== true) {
      return c.json(
        {
          error: 'confirm_needed',
          message: `Letting ${change.class} data go to ${change.destination} needs the owner's confirm.`,
        },
        409,
      )
    }
    const { grid } = await store.set(change.class, change.destination, change.allowed)
    log.info(
      { class: change.class, destination: change.destination, allowed: change.allowed },
      'consent changed',
    )
    return c.json(view(grid))
  })

  return r
}
