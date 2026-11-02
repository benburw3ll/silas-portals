import { OwnerProfilePatch } from '@widgetbutler/sdk'
import { Hono } from 'hono'
import { ADMIN, hasScope } from '../../auth/scopes.ts'
import type { ProfileStore } from '../../profile/store.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

/**
 * /v1/profile: any token reads the owner's name, time zone and units; only admins see the
 * "about me" text and change the profile.
 */
export function profileRoutes(store: ProfileStore): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()

  r.get('/', (c) => {
    const { aboutMe, ...rest } = store.get()
    const profile = hasScope(c.get('auth').scopes, ADMIN) ? { ...rest, aboutMe } : rest
    return c.json({ profile, updatedAt: store.updatedAt })
  })

  r.patch('/', requireScope(ADMIN), async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'invalid_json' }, 400)
    }
    const patch = OwnerProfilePatch.safeParse(body)
    if (!patch.success) return c.json({ error: 'invalid_input', issues: patch.error.issues }, 400)
    const profile = await store.update(patch.data)
    return c.json({ profile, updatedAt: store.updatedAt })
  })

  return r
}
