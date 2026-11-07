import { OwnerProfilePatch } from '@silas/sdk'
import { Hono } from 'hono'
import { ADMIN, hasScope } from '../../auth/scopes.ts'
import type { ProfileStore } from '../../profile/store.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

/**
 * /v1/profile: any token reads the owner's name, time zone and units; only admins see the
 * "about me" text, the export folders (with the ones in use) and the location (#109), and
 * change the profile.
 */
export function profileRoutes(store: ProfileStore): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()

  const answer = (admin: boolean) => {
    const { aboutMe, exportFolders, location, ...rest } = store.get()
    return admin
      ? {
          profile: { ...rest, aboutMe, exportFolders, location },
          exportFoldersInUse: store.exportFolders(),
          updatedAt: store.updatedAt,
        }
      : { profile: rest, updatedAt: store.updatedAt }
  }

  r.get('/', (c) => c.json(answer(hasScope(c.get('auth').scopes, ADMIN))))

  r.patch('/', requireScope(ADMIN), async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'invalid_json' }, 400)
    }
    const patch = OwnerProfilePatch.safeParse(body)
    if (!patch.success) return c.json({ error: 'invalid_input', issues: patch.error.issues }, 400)
    await store.update(patch.data)
    return c.json(answer(true))
  })

  return r
}
